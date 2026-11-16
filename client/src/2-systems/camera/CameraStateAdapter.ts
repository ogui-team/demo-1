import * as THREE from 'three';
import { getCameraAuthority as getKernelCameraAuthority, setCameraAuthority as setKernelCameraAuthority, type CameraAuthority } from '@engine/1-kernel/core/CameraState';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
export type { CameraAuthority };

/**
 * Minimal state-manager surface consumed by this adapter. Declared locally so
 * the 2-systems layer never imports from 4-runtime (unidirectional layering);
 * the concrete StateManager instance is injected from the bootstrap layer via
 * `setStateManagerProvider` before adapter construction.
 */
export interface CameraStateStore {
  subscribe(path: string, listener: (value: any) => void): () => void;
  update(values: Record<string, unknown>): void;
  get(path: string): any;
}

type StateManagerProvider = () => CameraStateStore | null;

let stateManagerProvider: StateManagerProvider = () => null;

/**
 * Unidirectional dependency injection: the bootstrap layer (4-runtime) supplies
 * the state-manager lookup. Import direction stays 4-runtime → 2-systems.
 */
export function setStateManagerProvider(provider: StateManagerProvider): void {
  stateManagerProvider = provider;
}

type CameraProvider = () => THREE.Camera | null;

let cameraProvider: CameraProvider = () => null;

export function setCameraProvider(provider: CameraProvider): void {
  cameraProvider = provider;
}

export interface CameraSnapshot {
  position?: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number };
  quaternion?: { x: number; y: number; z: number; w: number };
  fov?: number;
}

export interface CameraAuthorityController {
  canWriteCamera(source: CameraAuthority): boolean;
}

let cameraAuthorityController: CameraAuthorityController | null = null;

export function setCameraAuthority(authority: CameraAuthority): void {
  setKernelCameraAuthority(authority);
}

export function getCameraAuthority(): CameraAuthority {
  return getKernelCameraAuthority();
}

export function setCameraAuthorityController(controller: CameraAuthorityController | null): void {
  cameraAuthorityController = controller;
}

export function canWriteCamera(authority: CameraAuthority): boolean {
  if (cameraAuthorityController) {
    return cameraAuthorityController.canWriteCamera(authority);
  }
  return getCameraAuthority() === authority;
}

export class CameraStateAdapter {
  private camera: THREE.Camera | null;
  private stateManager: CameraStateStore | null;
  private unsubscribers: Array<() => void> = [];
  private syncing: boolean = false;
  private basePosition: THREE.Vector3 = new THREE.Vector3();
  private baseQuaternion: THREE.Quaternion = new THREE.Quaternion();
  private baseFov: number = 75;
  private positionOffsets: Map<string, THREE.Vector3> = new Map();
  private fovOffsets: Map<string, number> = new Map();
  /**
   * Additive LOCAL-SPACE rotation offsets, in radians. Kept separate from
   * position because screen shake that only translates reads as the camera being
   * shaky; shake that rolls reads as the impact having weight. Consumers should
   * put the majority of the energy into Z (roll).
   */
  private rotationOffsets: Map<string, THREE.Vector3> = new Map();
  // Scratch for the per-frame roll composition. Reused so the render path does
  // not allocate two objects per frame per camera.
  private readonly scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor() {
    this.camera = cameraProvider();
    this.stateManager = stateManagerProvider();

    if (!this.camera || !this.stateManager) {
      getEngineLogger().error('CameraStateAdapter', 'Camera or state manager not initialized');
      return;
    }

    this.captureCameraBase();
    this.setupStateSubscriptions();
  }

  /**
   * Re-read the camera as the new BASE, which is what `syncCameraToState` needs
   * after a controller has moved the look.
   *
   * The offsets are subtracted first, and that is not optional. The live camera
   * already has every channel summed into it, so copying it verbatim would bake
   * the current shake into the base — and since the base is then re-summed with
   * the offsets on the next `applyCamera`, the shake would accumulate frame over
   * frame instead of being re-applied. A position offset drifts quietly; a roll
   * offset accumulating without bound spins the world.
   */
  private captureCameraBase(): void {
    if (!this.camera) return;

    this.basePosition.copy(this.camera.position);
    for (const offset of this.positionOffsets.values()) {
      this.basePosition.sub(offset);
    }

    this.baseQuaternion.copy(this.camera.quaternion);
    if (this.rotationOffsets.size > 0) {
      this.scratchEuler.setFromQuaternion(this.baseQuaternion, 'YXZ');
      for (const offset of this.rotationOffsets.values()) {
        this.scratchEuler.x -= offset.x;
        this.scratchEuler.y -= offset.y;
        this.scratchEuler.z -= offset.z;
      }
      this.baseQuaternion.setFromEuler(this.scratchEuler);
    }

    const anyCamera = this.camera as unknown as { fov?: unknown };
    if (typeof anyCamera.fov === 'number') {
      this.baseFov = anyCamera.fov;
    }
    for (const offset of this.fovOffsets.values()) {
      this.baseFov -= offset;
    }
  }

  /**
   * Setup subscriptions to sync State → Camera
   */
  private setupStateSubscriptions(): void {
    if (!this.stateManager) return;

    // When FOV changes in state, update camera
    const unsubFOV = this.stateManager.subscribe('camera.fov', (value: any) => {
      if (this.syncing || !this.camera || typeof value !== 'number') return;
      this.applySnapshot({ fov: value }, getCameraAuthority());
    });

    this.unsubscribers.push(unsubFOV);
  }

  private writeBaseState(): void {
    if (!this.stateManager) return;

    const rotation = new THREE.Euler().setFromQuaternion(this.baseQuaternion, 'YXZ');
    this.stateManager.update({
      'camera.position.x': this.basePosition.x,
      'camera.position.y': this.basePosition.y,
      'camera.position.z': this.basePosition.z,
      'camera.rotation.x': rotation.x,
      'camera.rotation.y': rotation.y,
      'camera.rotation.z': rotation.z,
      'camera.fov': this.baseFov,
    });
  }

  private applyCamera(syncState: boolean): void {
    if (!this.camera || !this.stateManager) return;

    const resolvedPosition = this.basePosition.clone();
    for (const offset of this.positionOffsets.values()) {
      resolvedPosition.add(offset);
    }

    let resolvedFov = this.baseFov;
    for (const offset of this.fovOffsets.values()) {
      resolvedFov += offset;
    }
    resolvedFov = Math.max(1, resolvedFov);

    this.syncing = true;
    this.camera.position.copy(resolvedPosition);
    this.camera.rotation.order = 'YXZ';
    this.camera.quaternion.copy(this.baseQuaternion);
    if (this.rotationOffsets.size > 0) {
      this.scratchEuler.setFromQuaternion(this.baseQuaternion, 'YXZ');
      for (const offset of this.rotationOffsets.values()) {
        this.scratchEuler.x += offset.x;
        this.scratchEuler.y += offset.y;
        this.scratchEuler.z += offset.z;
      }
      this.camera.quaternion.setFromEuler(this.scratchEuler);
    }
    this.camera.rotation.setFromQuaternion(this.camera.quaternion, 'YXZ');
    // Structural camera capability checks (NOT instanceof): the client bundle
    // and test harness can resolve two distinct physical `three` copies, which
    // breaks cross-copy instanceof even for identical versions.
    const cameraWithFov = this.camera as THREE.PerspectiveCamera;
    const anyCamera = this.camera as unknown as {
      fov?: unknown;
      updateProjectionMatrix?: () => void;
    };
    if (typeof anyCamera.fov === 'number' && typeof anyCamera.updateProjectionMatrix === 'function') {
      cameraWithFov.fov = resolvedFov;
    }
    if (typeof anyCamera.updateProjectionMatrix === 'function') {
      anyCamera.updateProjectionMatrix();
    }
    if (syncState) {
      this.writeBaseState();
    }
    this.syncing = false;
  }

  private resolveWritePermission(source: CameraAuthority): boolean {
    if (cameraAuthorityController) {
      return cameraAuthorityController.canWriteCamera(source);
    }
    return getCameraAuthority() === source;
  }

  private createStateSnapshot(): CameraSnapshot | null {
    if (!this.stateManager) return null;

    const cameraState = this.stateManager.get('camera');
    if (!cameraState) return null;
    const state = { camera: cameraState } as {
      camera?: {
        position?: { x: number; y: number; z: number };
        rotation?: { x: number; y: number; z: number };
        fov?: number;
      };
    };
    if (!state.camera) return null;

    const snapshot: CameraSnapshot = {};
    if (state.camera.position) {
      snapshot.position = {
        x: state.camera.position.x,
        y: state.camera.position.y,
        z: state.camera.position.z,
      };
    }
    if (state.camera.rotation) {
      snapshot.rotation = {
        x: state.camera.rotation.x,
        y: state.camera.rotation.y,
        z: state.camera.rotation.z,
      };
    }
    if (typeof state.camera.fov === 'number') {
      snapshot.fov = state.camera.fov;
    }
    return snapshot;
  }

  applySnapshot(snapshot: CameraSnapshot, source: CameraAuthority): boolean {
    if (!this.camera || !this.stateManager || this.syncing) return false;
    if (!this.resolveWritePermission(source)) return false;

    if (snapshot.position) {
      this.basePosition.set(snapshot.position.x, snapshot.position.y, snapshot.position.z);
    }

    if (snapshot.quaternion) {
      this.baseQuaternion.set(
        snapshot.quaternion.x,
        snapshot.quaternion.y,
        snapshot.quaternion.z,
        snapshot.quaternion.w,
      );
    } else if (snapshot.rotation) {
      this.baseQuaternion.setFromEuler(
        new THREE.Euler(snapshot.rotation.x, snapshot.rotation.y, snapshot.rotation.z, 'YXZ'),
      );
    }

    if (typeof snapshot.fov === 'number') {
      this.baseFov = snapshot.fov;
    }

    this.applyCamera(true);
    return true;
  }

  setPositionOffset(channel: string, offset: { x: number; y: number; z: number }): void {
    this.positionOffsets.set(channel, new THREE.Vector3(offset.x, offset.y, offset.z));
    this.applyCamera(false);
  }

  clearPositionOffset(channel: string): void {
    if (!this.positionOffsets.delete(channel)) return;
    this.applyCamera(false);
  }

  setFovOffset(channel: string, offset: number): void {
    this.fovOffsets.set(channel, offset);
    this.applyCamera(false);
  }

  clearFovOffset(channel: string): void {
    if (!this.fovOffsets.delete(channel)) return;
    this.applyCamera(false);
  }

  /** Additive local-space rotation offset in RADIANS (x=pitch, y=yaw, z=roll). */
  setRotationOffset(channel: string, offset: { x: number; y: number; z: number }): void {
    this.rotationOffsets.set(channel, new THREE.Vector3(offset.x, offset.y, offset.z));
    this.applyCamera(false);
  }

  clearRotationOffset(channel: string): void {
    if (!this.rotationOffsets.delete(channel)) return;
    this.applyCamera(false);
  }

  hasRotationOffset(channel: string): boolean {
    return this.rotationOffsets.has(channel);
  }

  /**
   * Sync camera position to state
   * Called by controllers after they update the camera
   */
  syncCameraToState(): void {
    if (!this.camera || !this.stateManager || this.syncing) return;

    this.captureCameraBase();
    this.syncing = true;
    this.writeBaseState();
    this.syncing = false;
  }

  /**
   * Initialize camera from state
   */
  initializeFromState(): void {
    if (!this.camera || !this.stateManager) return;

    const snapshot = this.createStateSnapshot();
    if (snapshot) {
      this.applySnapshot(snapshot, getCameraAuthority());
    } else {
      this.captureCameraBase();
      this.applyCamera(true);
    }
  }

  destroy(): void {
    this.positionOffsets.clear();
    this.fovOffsets.clear();
    this.rotationOffsets.clear();
    this.unsubscribers.forEach((unsub) => {
      try {
        unsub();
      } catch (e) {
        getEngineLogger().warn('CameraStateAdapter', 'Error unsubscribing:', e);
      }
    });
    this.unsubscribers = [];
  }
}

let cameraAdapterInstance: CameraStateAdapter | null = null;

export function initCameraStateAdapter(): CameraStateAdapter {
  if (!cameraAdapterInstance) {
    cameraAdapterInstance = new CameraStateAdapter();
  }
  return cameraAdapterInstance;
}

export function getCameraStateAdapter(): CameraStateAdapter | null {
  return cameraAdapterInstance;
}
