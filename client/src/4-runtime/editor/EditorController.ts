import { editorError, editorInfo, editorLog, editorWarn } from './EditorLogger';
import * as THREE from 'three';
import { getCamera } from '../../2-systems/render/Camera';
import { canWriteCamera, getCameraStateAdapter } from '../../2-systems/camera/CameraStateAdapter';
import { isConsoleOpen } from './Console';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { Entity } from '@engine/1-kernel/core/public-api';
import { AURELIA_PLAYABLE_HALF } from '@shared/contracts';

/**
 * Editor Controller
 * Manages free-fly camera movement for editor mode
 */

/**
 * Lowest the editor flycam may descend, in metres.
 *
 * Slightly below zero on purpose: the default test map's ground sits at `y = 0`,
 * so a clamp at exactly `0` puts the near plane inside the terrain and the first
 * frame you arrive at the floor is a view of dirt. The small negative margin
 * lets the camera sit just under the surface while still being unmistakably
 * "at ground level" rather than "lost underground".
 */
const EDITOR_MIN_FLYCAM_Y = -2;
/** Editor flycam may not leave the shared world barrier. Kept slightly inside
 * `AURELIA_PLAYABLE_HALF` so the near plane never clips the edge geometry. */
const EDITOR_MAX_FLYCAM_XZ = AURELIA_PLAYABLE_HALF - 8;

interface SelectionFacade {
  getSelectedIds(): string[];
  setSelectedIds(ids: string[]): void;
}

interface EntityRendererFacade {
  getMeshForEntity(entityId: string): THREE.Object3D | undefined;
}

interface GizmoControllerFacade {
  setMode(mode: 'select' | 'translate' | 'rotate' | 'scale'): void;
  toggleOrientationMode(): void;
}

interface EditorControllerConfig {
  moveSpeed?: number;       // units per second (default 8)
  rotationSpeed?: number;
  boostMultiplier?: number;
  forceSessionReset?: (reason: string) => void;
  minMoveSpeed?: number;
  maxMoveSpeed?: number;
  getSelectionSystem?: () => SelectionFacade | null;
  getEntityRenderer?: () => EntityRendererFacade | null;
  getGizmoSystem?: () => GizmoControllerFacade | null;
}

export class EditorController {
  private camera: THREE.Camera | null;
  private keys: Set<string> = new Set();
  private moveSpeed: number;
  private rotationSpeed: number;
  private boostMultiplier: number;
  private readonly minMoveSpeed: number;
  private readonly maxMoveSpeed: number;
  private readonly getSelectionSystem: () => SelectionFacade | null;
  private readonly getEntityRenderer: () => EntityRendererFacade | null;
  private readonly getGizmoSystem: () => GizmoControllerFacade | null;
  private enabled: boolean = false;
  private _updateLogCount = 0;

  // Mouse tracking
  private mouseDown: boolean = false;
  private rightMouseDown = false;
  private lastMouseX: number = 0;
  private lastMouseY: number = 0;
  private speedOsdHideTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly speedOsd: HTMLDivElement;
  private readonly hintOsd: HTMLDivElement;
  private readonly onWindowBlur: () => void;
  private readonly onVisibilityChange: () => void;
  private readonly forceSessionResetCallback: ((reason: string) => void) | null;

  constructor(config: EditorControllerConfig = {}) {
    this.camera = getCamera();
    this.moveSpeed = config.moveSpeed ?? 8;          // 8 units/second
    this.rotationSpeed = config.rotationSpeed ?? 0.005;
    this.boostMultiplier = config.boostMultiplier ?? 2.5;
    this.minMoveSpeed = config.minMoveSpeed ?? 0.5;
    this.maxMoveSpeed = config.maxMoveSpeed ?? 60;
    this.getSelectionSystem = config.getSelectionSystem ?? (() => null);
    this.getEntityRenderer = config.getEntityRenderer ?? (() => null);
    this.getGizmoSystem = config.getGizmoSystem ?? (() => null);
    this.forceSessionResetCallback = config.forceSessionReset ?? null;

    this.speedOsd = document.createElement('div');
    this.speedOsd.dataset.editorSpeedOsd = 'true';
    this.speedOsd.textContent = 'Speed: 8.0 m/s';
    this.speedOsd.style.cssText = [
      'position:fixed',
      'left:50%',
      'bottom:20px',
      'transform:translateX(-50%)',
      'padding:5px 9px',
      'border:1px solid rgba(255,255,255,0.55)',
      'background:rgba(18,20,24,0.82)',
      'color:white',
      'font:600 11px/1.2 monospace',
      'pointer-events:none',
      'z-index:1300',
      'display:none',
    ].join(';');
    document.body.appendChild(this.speedOsd);

    // Discoverability: the flycam is RMB-only, and WASD alone are transform
    // shortcuts. Without this the editor reads as "WASD does nothing".
    this.hintOsd = document.createElement('div');
    this.hintOsd.dataset.editorFlycamHint = 'true';
    this.hintOsd.textContent = 'Hold RIGHT MOUSE to fly · WASD move · Q/E down/up';
    this.hintOsd.style.cssText = [
      'position:fixed',
      'left:50%',
      'bottom:44px',
      'transform:translateX(-50%)',
      'padding:6px 12px',
      'border:1px solid rgba(255,255,255,0.35)',
      'background:rgba(18,20,24,0.78)',
      'color:#dfe6ee',
      'font:600 11px/1.3 monospace',
      'pointer-events:none',
      'z-index:1300',
      'display:none',
      'white-space:nowrap',
    ].join(';');
    document.body.appendChild(this.hintOsd);

    this.onWindowBlur = () => this.clearInputState('window_blur');
    this.onVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        this.clearInputState('visibility_hidden');
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('blur', this.onWindowBlur, true);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange, true);
    }

  }

  private getWriteSource(): 'editor' | 'menu' | null {
    if (canWriteCamera('editor')) return 'editor';
    if (canWriteCamera('menu')) return 'menu';
    return null;
  }

  /**
   * Enable editor camera and input handling
   */
  enable(): void {
    if (this.enabled) return;

this.enabled = true;
    this.hintOsd.style.display = 'block';
    gameBus.emit('stateMutation', {
      source: 'EditorController',
      path: 'editorController.enabled',
      changedCount: 1,
    });

    editorLog('[Editor] Camera enabled');
  }

  /**
   * Disable editor camera and input handling
   */
  disable(): void {
    if (!this.enabled) return;

this.enabled = false;
    this.hintOsd.style.display = 'none';
    // CRITICAL: Clear keys immediately to prevent stale key state in next context
    if (this.keys.size > 0) {
      editorWarn('[EditorController] Clearing stale keys on disable', {
        count: this.keys.size,
        keys: Array.from(this.keys),
      });
      this.keys.clear();
    }
    this.clearInputState('disable');
    gameBus.emit('stateMutation', {
      source: 'EditorController',
      path: 'editorController.enabled',
      changedCount: 1,
    });
    editorLog('[Editor] Camera disabled');
  }

  forceSessionReset(reason = 'exit_play_mode'): void {
    this.clearInputState(`force_session_reset:${reason}`);
    this.forceSessionResetCallback?.(reason);
    gameBus.emit('stateMutation', {
      source: 'EditorController',
      path: 'editorController.forceSessionReset',
      changedCount: 1,
    });
  }

  /**
   * Update camera position and rotation
   */
  update(deltaTime: number): void {
    if (!this.enabled) return;
    if (!this.camera) this.camera = getCamera();
    if (!this.camera) return;
    const writeSource = this.getWriteSource();
    const adapter = getCameraStateAdapter();
    if (!writeSource || !adapter) return;
    // WASDQE is reserved for flycam only while RMB is held. With a free cursor
    // those same keys are QWER transform shortcuts instead.
    if (!this.rightMouseDown) return;

    const dt = Math.min(deltaTime, 0.1); // cap at 100ms to avoid huge jumps

    // Calculate actual move speed with boost while keeping the user-facing
    // fly speed range bounded even when Shift is held.
    const isBoost = this.keys.has('shift');
    const effectiveSpeed = Math.min(
      this.maxMoveSpeed,
      this.moveSpeed * (isBoost ? this.boostMultiplier : 1),
    );
    const actualSpeed = effectiveSpeed * dt;

    // Get camera direction vectors
    const forward = new THREE.Vector3();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);

    // Free-flight follows camera pitch; Space/Control remain world-vertical.
    this.camera.getWorldDirection(forward);
    forward.normalize();

    right.crossVectors(forward, up).normalize();
    const nextPosition = this.camera.position.clone();

    // Handle movement input
    if (this.keys.has('w')) {
      nextPosition.addScaledVector(forward, actualSpeed);
    }
    if (this.keys.has('s')) {
      nextPosition.addScaledVector(forward, -actualSpeed);
    }
    if (this.keys.has('d')) {
      nextPosition.addScaledVector(right, actualSpeed);
    }
    if (this.keys.has('a')) {
      nextPosition.addScaledVector(right, -actualSpeed);
    }

    // Vertical movement
    if (this.keys.has('space') || this.keys.has('e')) {
      nextPosition.y += actualSpeed;
    }
    if (this.keys.has('q')) {
      nextPosition.y -= actualSpeed;
    }

    // FLOOR CLAMP.
    //
    // The flycam used to be unconstrained free-fly, so holding `Q` sank the
    // camera through the terrain and kept going — you ended up underneath the
    // world looking up at the underside of the ground plane with no way to tell
    // how far down you had gone, because everything below the surface is
    // unlit and identical. It read as "the editor is broken" rather than "you
    // are below the floor".
    //
    // A hard floor is the right shape for a level editor: you almost never want
    // to author geometry from underneath, and the clamp is recoverable (press
    // `E`/`Space`) whereas falling forever is not. `EDITOR_MIN_FLYCAM_Y` is a
    // small negative offset so the near plane still clears the surface at
    // ground level instead of clipping into it on the first frame.
    if (nextPosition.y < EDITOR_MIN_FLYCAM_Y) {
      nextPosition.y = EDITOR_MIN_FLYCAM_Y;
    }
    this.clampToWorldBarrier(nextPosition);

    adapter.applySnapshot({
      position: {
        x: nextPosition.x,
        y: nextPosition.y,
        z: nextPosition.z,
      },
    }, writeSource);
  }

  private clampToWorldBarrier(pos: { x: number; y: number; z: number }): void {
    if (pos.x < -EDITOR_MAX_FLYCAM_XZ) pos.x = -EDITOR_MAX_FLYCAM_XZ;
    if (pos.x > EDITOR_MAX_FLYCAM_XZ) pos.x = EDITOR_MAX_FLYCAM_XZ;
    if (pos.z < -EDITOR_MAX_FLYCAM_XZ) pos.z = -EDITOR_MAX_FLYCAM_XZ;
    if (pos.z > EDITOR_MAX_FLYCAM_XZ) pos.z = EDITOR_MAX_FLYCAM_XZ;
  }

  handleKeyDown(e: KeyboardEvent): boolean {
    if (!this.enabled) {
      editorLog('[EditorController.handleKeyDown] blocked: disabled');
      return false;
    }
    // Suppress all input when console is open
    if (isConsoleOpen()) return false;
    if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
      e.preventDefault();
      return this.focusSelection();
    }
    if (!this.rightMouseDown && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
      const gizmo = this.getGizmoSystem();
      const modeByKey: Partial<Record<string, 'select' | 'translate' | 'rotate' | 'scale'>> = {
        KeyQ: 'select',
        KeyW: 'translate',
        KeyE: 'rotate',
        KeyR: 'scale',
      };
      const nextMode = modeByKey[e.code];
      if (gizmo && nextMode) {
        e.preventDefault();
        gizmo.setMode(nextMode);
        return true;
      }
      if (gizmo && (e.code === 'KeyG' || e.code === 'Backquote')) {
        e.preventDefault();
        gizmo.toggleOrientationMode();
        return true;
      }
    }
    // Prevent browser scroll on Space/Arrow keys
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) {
      e.preventDefault();
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      return false;
    }
    this.keys.add(this.normalizeKey(e.key, e.code));
    return true;
  }

  handleKeyUp(e: KeyboardEvent): boolean {
    if (!this.enabled) return false;
    this.keys.delete(this.normalizeKey(e.key, e.code));
    return true;
  }

  private clearInputState(reason: string): void {
    this.keys.clear();
    this.mouseDown = false;
    this.rightMouseDown = false;
void reason;
    this.speedOsd.style.display = 'none';
    this.hintOsd.style.display = this.enabled ? 'block' : 'none';
    if (this.speedOsdHideTimer) {
      clearTimeout(this.speedOsdHideTimer);
      this.speedOsdHideTimer = null;
    }
  }

  private normalizeKey(key: string, code: string): string {
    const lowerKey = key.toLowerCase();

    if (code === 'Space' || key === ' ') {
      return 'space';
    }

    if (lowerKey.startsWith('control')) {
      return 'control';
    }

    if (lowerKey.startsWith('shift')) {
      return 'shift';
    }

    if (lowerKey.startsWith('alt')) {
      return 'alt';
    }

    if (key.length === 1) {
      return lowerKey;
    }

    return lowerKey;
  }

  handlePointerDown(e: MouseEvent): boolean {
    if (!this.enabled) return false;
    // Only right-click drives the flycam look; left-click must fall through to
    // the selection system so objects can be selected. Returning `true` for
    // left-click consumed the event before `editorSelection` could see it,
    // which made clicking in the viewport do nothing.
    if (e.button === 2) {
      e.preventDefault();
      this.mouseDown = true;
      this.rightMouseDown = true;
      this.hintOsd.style.display = 'none';
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      gameBus.emit('stateMutation', {
        source: 'EditorController',
        path: 'editorController.rotating',
        changedCount: 1,
      });
      return true;
    }
    return false;
  }

  handlePointerUp(e: MouseEvent): boolean {
    if (!this.enabled) return false;
    if (e.button === 2) {
      const wasRotating = this.mouseDown;
      this.mouseDown = false;
      this.rightMouseDown = false;
      if (this.enabled) this.hintOsd.style.display = 'block';
      for (const key of ['w', 'a', 's', 'd', 'q', 'e', 'shift', 'space']) this.keys.delete(key);
      if (wasRotating) {
        gameBus.emit('stateMutation', {
          source: 'EditorController',
          path: 'editorController.rotating',
          changedCount: 1,
        });
      }
      return wasRotating;
    }
    return false;
  }

  handlePointerMove(e: MouseEvent): boolean {
    if (!this.enabled || !this.mouseDown) return false;
    if (!this.camera) this.camera = getCamera();
    if (!this.camera) return false;
    const writeSource = this.getWriteSource();
    const adapter = getCameraStateAdapter();
    if (!writeSource || !adapter) return false;

    const deltaX = e.clientX - this.lastMouseX;
    const deltaY = e.clientY - this.lastMouseY;

    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;

    // Rotate camera
    const euler = new THREE.Euler(0, 0, 0, 'YXZ');
    euler.setFromQuaternion(this.camera.quaternion);

    euler.setFromVector3(new THREE.Vector3(
      euler.x - deltaY * this.rotationSpeed,
      euler.y - deltaX * this.rotationSpeed,
      euler.z
    ), 'YXZ');

    // Clamp pitch
    const maxPitch = Math.PI / 2.5;
    euler.x = Math.max(-maxPitch, Math.min(maxPitch, euler.x));

    adapter.applySnapshot({
      rotation: {
        x: euler.x,
        y: euler.y,
        z: euler.z,
      },
    }, writeSource);
    return true;
  }

  handleWheel(e: WheelEvent): boolean {
    if (!this.enabled) return false;
    e.preventDefault();
    if (this.rightMouseDown) {
      const unitScale = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1;
      const normalizedDelta = Math.max(-240, Math.min(240, e.deltaY * unitScale));
      if (Math.abs(normalizedDelta) < 0.01) return true;
      const speedScale = Math.exp(-normalizedDelta * 0.0025);
      this.setMoveSpeed(this.moveSpeed * speedScale);
      this.showSpeedOsd();
      return true;
    }

    if (!this.camera) this.camera = getCamera();
    if (!this.camera) return false;
    const writeSource = this.getWriteSource();
    const adapter = getCameraStateAdapter();
    if (!writeSource || !adapter) return false;

    // Scale by the actual scroll delta. A hardcoded 0.5m per notch meant a
    // fast trackpad flick and a single slow click moved the camera the exact
    // same distance, which reads as "the scroll wheel does not work". Normalise
    // the delta-mode first: Firefox reports lines, some setups report pages, and
    // a raw pixel delta is on a completely different scale from both.
    const unitScale = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1;
    const normalizedDelta = e.deltaY * unitScale;
    // Clamp so one violent flick cannot teleport the camera across the map.
    const clampedDelta = Math.max(-240, Math.min(240, normalizedDelta));
    if (Math.abs(clampedDelta) < 0.01) return true;

    // Move a distance proportional to the scroll, then accelerate with speed so
    // a fast camera can still cross the map in a few flicks.
    const dollyDistance = (clampedDelta / 240) * 6 * Math.max(0.25, this.moveSpeed / 5);
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    forward.normalize();

    const currentPos = this.camera.position;
    const targetPos = {
      x: currentPos.x + forward.x * dollyDistance,
      y: currentPos.y + forward.y * dollyDistance,
      z: currentPos.z + forward.z * dollyDistance,
    };
    this.clampToWorldBarrier(targetPos);

    adapter.applySnapshot({ position: targetPos }, writeSource);
    return true;
  }

  private showSpeedOsd(): void {
    this.speedOsd.textContent = `Speed: ${this.moveSpeed.toFixed(1)} m/s`;
    this.speedOsd.style.display = 'block';
    if (this.speedOsdHideTimer) clearTimeout(this.speedOsdHideTimer);
    this.speedOsdHideTimer = setTimeout(() => {
      this.speedOsd.style.display = 'none';
      this.speedOsdHideTimer = null;
    }, 800);
  }

  isRotating(): boolean {
    return this.mouseDown;
  }

  setMoveSpeed(speed: number): void {
    this.moveSpeed = Math.max(this.minMoveSpeed, Math.min(this.maxMoveSpeed, Number.isFinite(speed) ? speed : this.moveSpeed));
  }

  focusSelection(): boolean {
    if (!this.enabled || !this.camera) return false;
    const selection = this.getSelectionSystem();
    const ids = selection?.getSelectedIds() ?? [];
    if (ids.length === 0) return false;
    const bounds = new THREE.Box3();
    for (const id of ids) {
      const mesh = this.getEntityRenderer()?.getMeshForEntity(id);
      if (!mesh) continue;
      mesh.updateWorldMatrix(true, true);
      const local = new THREE.Box3();
      mesh.traverse((object) => {
        if (object.userData?.isEditorHelper || object.userData?.isGizmo) return;
        const child = object as THREE.Mesh;
        if (!child.isMesh || !child.geometry) return;
        if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
        if (child.geometry.boundingBox) local.union(child.geometry.boundingBox.clone().applyMatrix4(child.matrixWorld));
      });
      if (!local.isEmpty()) bounds.union(local);
    }
    if (bounds.isEmpty()) return false;
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(bounds.getBoundingSphere(new THREE.Sphere()).radius, 0.5);
    const forward = this.camera.getWorldDirection(new THREE.Vector3()).normalize();
    const position = center.clone().addScaledVector(forward, -Math.max(2, radius * 2));
    this.clampToWorldBarrier(position);
    const writeSource = this.getWriteSource();
    const adapter = getCameraStateAdapter();
    if (!writeSource || !adapter) return false;
    const rotationMatrix = new THREE.Matrix4().lookAt(position, center, new THREE.Vector3(0, 1, 0));
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(rotationMatrix);
    adapter.applySnapshot({
      position: { x: position.x, y: position.y, z: position.z },
      quaternion: { x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w },
    }, writeSource);
    return true;
  }

  setRotationSpeed(speed: number): void {
    this.rotationSpeed = speed;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      status: this.enabled ? 'active' : 'idle',
      active: this.enabled,
      metrics: {
        pressedKeyCount: this.keys.size,
        mouseDown: this.mouseDown,
        moveSpeed: this.moveSpeed,
        rotationSpeed: this.rotationSpeed,
        boostMultiplier: this.boostMultiplier,
      },
    };
  }

  destroy(): void {
    this.disable();
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', this.onWindowBlur, true);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange, true);
    }
if (this.speedOsdHideTimer) clearTimeout(this.speedOsdHideTimer);
    this.speedOsd.remove();
    this.hintOsd.remove();
  }
}

