import * as THREE from 'three';
import { setContext } from '@engine/1-kernel/core/public-api';
import { logEvent } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { getCamera } from '../../render/Camera';
import { getCameraStateAdapter, setCameraAuthority, type CameraAuthority } from '../../camera/CameraStateAdapter';

/**
 * Mode Manager
 * Central system for managing editor vs play mode
 */

export type EngineMode = 'editor' | 'play';

interface ModeState {
  currentMode: EngineMode;
  previousMode: EngineMode | null;
  menuPreviewActive: boolean;
}

export interface ModeListener {
  onEnterEditor?(): void;
  onExitEditor?(): void;
  onEnterPlay?(): void;
  onExitPlay?(): void;
  onMenuPreviewChange?(active: boolean): void;
}

export interface ModeSwitchOptions {
  cameraAuthority?: CameraAuthority;
}

export class ModeManager {
  private state: ModeState;
  private listeners: Set<ModeListener> = new Set();
  private savedCameraPosition: { x: number; y: number; z: number } | null = null;
  private savedCameraRotation: { x: number; y: number; z: number } | null = null;
  /** True once the default editor camera pose has been placed (first open only). */
  private editorCameraDefaultApplied = false;
  private systemContext: SystemContext | null = null;

  constructor() {
    this.state = {
      currentMode: 'editor',
      previousMode: null,
      menuPreviewActive: false,
    };
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        currentMode: this.state.currentMode,
        previousMode: this.state.previousMode,
        menuPreviewActive: this.state.menuPreviewActive,
        listenerCount: this.listeners.size,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  /**
   * Register a system to listen for mode changes
   */
  registerListener(listener: ModeListener): () => void {
    this.listeners.add(listener);

    // Return unsubscribe function
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async applyMode(mode: EngineMode, options: ModeSwitchOptions = {}): Promise<void> {
    if (mode === this.state.currentMode) {
      if (options.cameraAuthority) {
        setCameraAuthority(options.cameraAuthority);
      }
      // The runtime mode defaults to 'editor', so the first openEditor() lands
      // here and never reaches the restore below. Place the default editor
      // camera once (guarded so a later mode sync does not yank it back).
      if (mode === 'editor' && !this.savedCameraPosition) {
        this.restoreEditorCameraState();
      }
      return;
    }

    const previousMode = this.state.currentMode;
    this.state.previousMode = previousMode;
    this.state.currentMode = mode;

    logEvent('engine', `Mode ${previousMode} → ${mode}`);
    gameBus.emit('stateChanged', { from: previousMode, to: mode });

    // Exit previous mode
    if (previousMode === 'editor') {
      this.notifyExitEditor();
      this.saveEditorCameraState();
    } else if (previousMode === 'play') {
      this.notifyExitPlay();
    }

    // Enter new mode
    if (mode === 'editor') {
      setCameraAuthority(options.cameraAuthority ?? 'editor');
      setContext('editor');
      this.notifyEnterEditor();
      this.restoreEditorCameraState();
    } else if (mode === 'play') {
      setCameraAuthority(options.cameraAuthority ?? 'game');
      setContext('game');
      this.notifyEnterPlay();
    }
  }

  /**
   * Switch to a new mode.
   * Direct mode switching is forbidden; EngineController owns runtime mode.
   */
  async setMode(_mode: EngineMode, _options: ModeSwitchOptions = {}): Promise<void> {
    throw new Error('[ModeManager] Direct mode switching is forbidden. Use EngineController.setRuntimeMode().');
  }

  async syncFromController(mode: EngineMode, options: ModeSwitchOptions = {}): Promise<void> {
    await this.applyMode(mode, options);
  }

  /**
   * Get current mode
   */
  getMode(): EngineMode {
    return this.state.currentMode;
  }

  /**
   * Check if in editor mode
   */
  isEditorMode(): boolean {
    return this.state.currentMode === 'editor';
  }

  /**
   * Check if in play mode
   */
  isPlayMode(): boolean {
    return this.state.currentMode === 'play';
  }

  setMenuPreviewActive(active: boolean): void {
    if (this.state.menuPreviewActive === active) return;
    this.state.menuPreviewActive = active;
    gameBus.emit('menuPreviewChanged', { active });
    this.notifyMenuPreviewChange(active);
  }

  isMenuPreviewActive(): boolean {
    return this.state.menuPreviewActive;
  }

  /**
   * Persisted state contract (editor ↔ play switching):
   *
   * What IS persisted across a mode switch:
   * - Editor camera transform (position + rotation). Saved on editor exit,
   *   restored on editor re-entry via CameraStateAdapter.applySnapshot
   *   under 'editor' authority.
   * - Active editor selection (owned by the SelectionSystem; survives via
   *   its own lifecycle, not through this manager).
   * - The active-world baseline captured before entering play. Normal PIE
   *   exit discards runtime mutations and restores that baseline. Runtime-only
   *   actors, projectiles, scores, health, and physics velocity never persist.
   * - Play-session object commits are only allowed through the explicit
   *   'Keep Simulation Changes' policy.
   */
  private saveEditorCameraState(): void {
    const camera = getCamera();
    if (camera) {
      this.savedCameraPosition = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
      const euler = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
      this.savedCameraRotation = { x: euler.x, y: euler.y, z: euler.z };
    }
  }

  /** Restore the editor camera transform captured on editor exit (see contract above). */
  private restoreEditorCameraState(): void {
    const adapter = getCameraStateAdapter();
    if (!adapter) return;

    if (this.savedCameraPosition && this.savedCameraRotation) {
      adapter.applySnapshot({
        position: this.savedCameraPosition,
        rotation: this.savedCameraRotation,
      }, 'editor');
      return;
    }

    // No saved pose: place the default ONCE, so a later mode sync while already
    // in the editor does not yank the camera back to the spawn pose.
    if (this.editorCameraDefaultApplied) return;
    this.editorCameraDefaultApplied = true;
    adapter.applySnapshot(
      { position: { x: 0, y: 40, z: 60 }, rotation: { x: -0.55, y: 0, z: 0 } },
      'editor',
    );
  }

  /**
   * Notify listeners of mode changes
   */
  private notifyEnterEditor(): void {
    this.listeners.forEach((listener) => {
      if (listener.onEnterEditor) {
        listener.onEnterEditor();
      }
    });
  }

  private notifyExitEditor(): void {
    this.listeners.forEach((listener) => {
      if (listener.onExitEditor) {
        listener.onExitEditor();
      }
    });
  }

  private notifyEnterPlay(): void {
    this.listeners.forEach((listener) => {
      if (listener.onEnterPlay) {
        listener.onEnterPlay();
      }
    });
  }

  private notifyExitPlay(): void {
    this.listeners.forEach((listener) => {
      if (listener.onExitPlay) {
        listener.onExitPlay();
      }
    });
  }

  private notifyMenuPreviewChange(active: boolean): void {
    this.listeners.forEach((listener) => {
      listener.onMenuPreviewChange?.(active);
    });
  }

  /**
   * Get state snapshot for debugging
   */
  getState(): ModeState {
    return {
      ...this.state,
    };
  }

  /** Whether an editor camera transform is captured and restorable (see persistence contract). */
  hasEditorCameraSnapshot(): boolean {
    return this.savedCameraPosition !== null && this.savedCameraRotation !== null;
  }

  destroy(): void {
    this.listeners.clear();
    this.savedCameraPosition = null;
    this.savedCameraRotation = null;
  }
}

let modeManagerInstance: ModeManager | null = null;

export function initModeManager(): ModeManager {
  if (modeManagerInstance) {
    return modeManagerInstance;
  }

  modeManagerInstance = new ModeManager();
  return modeManagerInstance;
}

export function getModeManager(): ModeManager | null {
  return modeManagerInstance;
}

export function destroyModeManager(): void {
  if (modeManagerInstance) {
    modeManagerInstance.destroy();
    modeManagerInstance = null;
  }
}
