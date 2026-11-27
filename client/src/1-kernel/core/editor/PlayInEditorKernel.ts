// File: client/src/1-kernel/core/editor/PlayInEditorKernel.ts
//
// Milestone 12 — Play-In-Editor state machine (IPlayInEditorKernel). Pure state
// transitions with injectable hooks so the runtime can bind real start/stop; the
// kernel itself only enforces the legal state graph (stopped/playing/paused/
// stepping) and possess/eject bookkeeping.

import type { EntityId, IPlayInEditorKernel, PIEState } from '../contracts/EditorContracts';

export interface PlayInEditorHooks {
  onStart?: (mode: 'play' | 'simulate') => void | Promise<void>;
  onStop?: () => void | Promise<void>;
  onStep?: (frames: number) => void;
  onPossess?: (entityId: EntityId) => void;
  onEject?: () => void;
}

export class PlayInEditorKernel implements IPlayInEditorKernel {
  private _state: PIEState = 'stopped';
  private possessed: EntityId | null = null;

  constructor(private readonly hooks: PlayInEditorHooks = {}) {}

  get state(): PIEState { return this._state; }
  get possessedEntity(): EntityId | null { return this.possessed; }

  async startSimulation(mode: 'play' | 'simulate'): Promise<void> {
    if (this._state === 'playing') return;
    await this.hooks.onStart?.(mode);
    this._state = 'playing';
  }

  pauseSimulation(): void {
    if (this._state === 'playing') this._state = 'paused';
  }

  resumeSimulation(): void {
    if (this._state === 'paused') this._state = 'playing';
  }

  stepFrame(frames = 1): void {
    if (this._state !== 'paused' && this._state !== 'stopped') return;
    this._state = 'stepping';
    this.hooks.onStep?.(Math.max(1, frames));
    this._state = 'paused';
  }

  async stopSimulation(): Promise<void> {
    if (this._state === 'stopped') return;
    await this.hooks.onStop?.();
    this._state = 'stopped';
    this.possessed = null;
  }

  possessEntity(entityId: EntityId): void {
    if (this._state !== 'playing' && this._state !== 'paused') return;
    this.possessed = entityId;
    this.hooks.onPossess?.(entityId);
  }

  eject(): void {
    this.possessed = null;
    this.hooks.onEject?.();
  }
}