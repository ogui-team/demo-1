import * as THREE from 'three';
import { getCamera } from '../../../../render/Camera';
import { getCameraAuthority, getCameraStateAdapter } from '../../../../camera/CameraStateAdapter';
import type { IDisposable, IRTSGamemodeConfig } from '../lifecycle';
import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import type { ICameraTransformProvider } from '../../../../../4-runtime/runtime/PlayerPossessionService';

export interface RTSCameraSettings {
  panSpeed: number;
  zoomSpeed: number;
  minZoom: number;
  maxZoom: number;
  cameraAngle: number;
  borderPanThreshold: number;
}

const DEFAULT_SETTINGS: RTSCameraSettings = {
  panSpeed: 18,
  zoomSpeed: 12,
  minZoom: 18,
  maxZoom: 120,
  cameraAngle: 1.56,
  borderPanThreshold: 10,
};

export class RTSCameraSystem implements IDisposable, RoutedInputHandler {
  private readonly bounds: IRTSGamemodeConfig['mapBounds'];
  private settings: RTSCameraSettings;
  private currentPan = { x: 0, z: 0 };
  private targetZoom = 30;
  private currentZoom = 30;
  private terrainHeightProvider: ((x: number, z: number) => number) | null = null;
  private activeKeys = new Set<string>();
  private mouseX = 0;
  private mouseY = 0;
  private pendingScroll = 0;
  private active = false;
  private warmupCompleted = false;

  constructor(config: { bounds: IRTSGamemodeConfig['mapBounds']; settings?: Partial<RTSCameraSettings> }) {
    this.bounds = config.bounds;
    this.currentPan = {
      x: (this.bounds.minX + this.bounds.maxX) / 2,
      z: (this.bounds.minZ + this.bounds.maxZ) / 2,
    };
    this.settings = { ...DEFAULT_SETTINGS, ...(config.settings ?? {}) };
  }

  handleKeyDown(event: KeyboardEvent): boolean {
    if (event.defaultPrevented) return false;

    const key = event.key;
    const validKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'A', 'd', 'D', 'w', 'W', 's', 'S'];
    if (!validKeys.includes(key)) return false;

    event.preventDefault();
    event.stopPropagation();

    if (key === 'ArrowLeft' || key.toLowerCase() === 'a') {
      this.activeKeys.add('ArrowLeft');
    }
    if (key === 'ArrowRight' || key.toLowerCase() === 'd') {
      this.activeKeys.add('ArrowRight');
    }
    if (key === 'ArrowUp' || key.toLowerCase() === 'w') {
      this.activeKeys.add('ArrowUp');
    }
    if (key === 'ArrowDown' || key.toLowerCase() === 's') {
      this.activeKeys.add('ArrowDown');
    }

    return true;
  }

  handleKeyUp(event: KeyboardEvent): boolean {
    if (event.defaultPrevented) return false;

    const key = event.key;
    let consumed = false;

    if (key === 'ArrowLeft' || key.toLowerCase() === 'a') {
      this.activeKeys.delete('ArrowLeft');
      consumed = true;
    }
    if (key === 'ArrowRight' || key.toLowerCase() === 'd') {
      this.activeKeys.delete('ArrowRight');
      consumed = true;
    }
    if (key === 'ArrowUp' || key.toLowerCase() === 'w') {
      this.activeKeys.delete('ArrowUp');
      consumed = true;
    }
    if (key === 'ArrowDown' || key.toLowerCase() === 's') {
      this.activeKeys.delete('ArrowDown');
      consumed = true;
    }

    return consumed;
  }

  handlePointerMove(event: MouseEvent): boolean {
    this.mouseX = event.clientX;
    this.mouseY = event.clientY;
    return false;
  }

  handleWheel(event: WheelEvent): boolean {
    if (event.defaultPrevented) return false;

    this.pendingScroll += -event.deltaY * 0.02;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  setTerrainHeightProvider(provider: (x: number, z: number) => number): void {
    this.terrainHeightProvider = provider;
  }

  setActive(isActive: boolean): void {
    this.active = isActive;
    if (isActive) {
      this.warmupCompleted = false;
    }
  }

  forceUpdateTick(): void {
    if (!this.terrainHeightProvider) return;
    if (!this.active) return;
    const dt = 0.016;
    this.warmupCompleted = this.update(dt);
  }

  isWarmupCompleted(): boolean {
    return this.warmupCompleted;
  }

  getCameraTransformProvider(): ICameraTransformProvider {
    const resolveWorldPosition = (): THREE.Vector3 => {
      const camera = getCamera();
      if (camera) {
        const position = new THREE.Vector3();
        camera.getWorldPosition(position);
        return position;
      }

      const groundHeight = this.terrainHeightProvider?.(this.currentPan.x, this.currentPan.z) ?? 0;
      const cameraY = groundHeight + this.currentZoom * Math.sin(this.settings.cameraAngle);
      const cameraZ = this.currentPan.z + this.currentZoom * Math.cos(this.settings.cameraAngle);
      return new THREE.Vector3(this.currentPan.x, cameraY, cameraZ);
    };

    return {
      getWorldPosition: (): THREE.Vector3 => resolveWorldPosition(),
      getWorldRotation: (): THREE.Quaternion => {
        const camera = getCamera();
        if (camera) {
          return camera.getWorldQuaternion(new THREE.Quaternion());
        }

        return new THREE.Quaternion().setFromEuler(new THREE.Euler(-this.settings.cameraAngle, 0, 0, 'YXZ'));
      },
      getRaycastOrigin: (): THREE.Vector3 => {
        return resolveWorldPosition();
      },
    };
  }

  update(dt: number): boolean {
    if (!this.active) return false;
    const camera = getCamera();
    if (!camera || !this.terrainHeightProvider) return false;

    const scroll = Math.max(-1, Math.min(1, this.pendingScroll));
    this.pendingScroll = 0;
    this.targetZoom = Math.max(this.settings.minZoom, Math.min(this.settings.maxZoom, this.targetZoom + scroll * this.settings.zoomSpeed * dt));
    this.currentZoom = this.lerp(this.currentZoom, this.targetZoom, 1 - Math.exp(-10 * dt));

    if (this.activeKeys.has('ArrowLeft') || this.mouseX < this.settings.borderPanThreshold) {
      this.currentPan.x -= this.settings.panSpeed * dt;
    }
    if (this.activeKeys.has('ArrowRight') || this.mouseX > window.innerWidth - this.settings.borderPanThreshold) {
      this.currentPan.x += this.settings.panSpeed * dt;
    }
    if (this.activeKeys.has('ArrowUp') || this.mouseY < this.settings.borderPanThreshold) {
      this.currentPan.z -= this.settings.panSpeed * dt;
    }
    if (this.activeKeys.has('ArrowDown') || this.mouseY > window.innerHeight - this.settings.borderPanThreshold) {
      this.currentPan.z += this.settings.panSpeed * dt;
    }

    this.currentPan.x = Math.max(this.bounds.minX, Math.min(this.bounds.maxX, this.currentPan.x));
    this.currentPan.z = Math.max(this.bounds.minZ, Math.min(this.bounds.maxZ, this.currentPan.z));

    const groundHeight = this.terrainHeightProvider(this.currentPan.x, this.currentPan.z);
    const cameraY = groundHeight + this.currentZoom * Math.sin(this.settings.cameraAngle);
    const cameraZ = this.currentPan.z + this.currentZoom * Math.cos(this.settings.cameraAngle);

    const cameraAdapter = getCameraStateAdapter();
    if (!cameraAdapter) {
      console.debug('[RTSCameraSystem] No camera adapter available; skipping camera update.');
      return false;
    }
    const authority = getCameraAuthority();
    if (authority !== 'game') {
      console.debug(`[RTSCameraSystem] Camera update skipped because authority is ${authority}, expected game.`);
      return false;
    }

    const applied = cameraAdapter.applySnapshot({
      position: { x: this.currentPan.x, y: cameraY, z: cameraZ },
      rotation: { x: -this.settings.cameraAngle, y: 0, z: 0 },
    }, 'game');
    return applied;
  }

  dispose(): void {
    this.terrainHeightProvider = null;
    this.activeKeys.clear();
  }

  private lerp(start: number, end: number, amt: number): number {
    return start + (end - start) * Math.max(0, Math.min(1, amt));
  }
}
