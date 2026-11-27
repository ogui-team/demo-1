/**
 * Play/Edit State Machine
 *
 * Single owner of the Editor ↔ Play mode cycle inside the kernel domain.
 *
 * Responsibilities:
 *  1. Transition lock — a synchronous reentrancy guard around the whole
 *     enter/exit cycle so a double-triggered "P" cannot nest two transitions
 *     and leave the authoring snapshot half-applied.
 *  2. Authoring transform snapshot — every entity present when play mode
 *     starts is snapshotted (position, rotation, scale) so the original
 *     authoring placement can be restored verbatim on exit.
 *  3. Runtime entity cleanup — any entity spawned while in play mode
 *     (mobs, projectiles, temporary drops, …) is destroyed on exit so the
 *     editor world is left exactly as it was authored.
 *  4. GPU instanzpuffer dirty hook — `onBuffersDirty` is invoked after the
 *     restore so the render layer (2-systems, above the kernel) can mark its
 *     instance buffers dirty and re-upload on the next frame.
 *
 * Layer rule: this module lives in 1-kernel and only touches 1-kernel/0-foundation
 * APIs. It deliberately does NOT import anything from 2-systems/render; the
 * render layer wires `onBuffersDirty` itself.
 */

import { EngineController, type AppState } from './EngineController';
import { EntityManager } from './EntityManager';
import { TransformSystem } from './Transform';
import type { Transform } from './Entity';
import { setRenderBudgetOverride, EDITOR_RENDER_BUDGET_OVERRIDE } from './PerformanceBudgets';

export interface PlayEditStateMachineConfig {
  engineController: EngineController;
  entityManager: EntityManager;
  transformSystem?: TransformSystem;
  /** Invoked after authoring transforms are restored, before returning. */
  onBuffersDirty?: () => void;
  /** AppState entered when play starts. Default 'in_game'. */
  playState?: AppState;
  /** AppState returned to when play ends. Default 'menu'. */
  editorState?: AppState;
}

const DEFAULT_PLAY_STATE: AppState = 'in_game';
const DEFAULT_EDITOR_STATE: AppState = 'menu';

export interface PlayEditSnapshot {
  entityId: string;
  transform: Transform;
}

export class PlayEditStateMachine {
  private readonly engineController: EngineController;
  private readonly entityManager: EntityManager;
  private readonly transformSystem: TransformSystem | undefined;
  private readonly onBuffersDirty: (() => void) | undefined;
  private readonly playState: AppState;
  private readonly editorState: AppState;

  private _transitioning = false;
  private _inPlayMode = false;
  private _authoringSnapshots = new Map<string, Transform>();
  private _authoringIds = new Set<string>();

  constructor(config: PlayEditStateMachineConfig) {
    this.engineController = config.engineController;
    this.entityManager = config.entityManager;
    this.transformSystem = config.transformSystem;
    this.onBuffersDirty = config.onBuffersDirty;
    this.playState = config.playState ?? DEFAULT_PLAY_STATE;
    this.editorState = config.editorState ?? DEFAULT_EDITOR_STATE;
  }

  /** True while a play/edit transition is in progress. */
  get isTransitioning(): boolean {
    return this._transitioning;
  }

  /** True when the machine is currently in play mode. */
  get isInPlayMode(): boolean {
    return this._inPlayMode;
  }

  /**
   * Enter play mode.
   *
   * Snapshots every authoring entity's transform, records the authoring
   * entity set, then switches the controller to play mode. Returns false
   * when already in play mode or a transition is already in progress.
   */
  enterPlayMode(): boolean {
    if (this._transitioning || this._inPlayMode) return false;

    this._transitioning = true;
    try {
      // Capture the authoring state BEFORE any transition side-effects run.
      this._captureAuthoringSnapshot();

      const engine = this.engineController;
      const wasInGame = engine.state === 'in_game';
      if (!wasInGame) {
        const ok = engine.transition(this.playState);
        if (!ok) return false;
      }
      engine.setRuntimeMode('play', 'play-edit-state-machine:enter');
      this._inPlayMode = true;
      // Leaving the editor: restore the gameplay render budget (the editor
      // raises the shadow-caster ceiling; gameplay must not inherit it).
      setRenderBudgetOverride(null);
      return true;
    } finally {
      this._transitioning = false;
    }
  }

  /**
   * Exit play mode.
   *
   * Destroys every entity spawned during play (not in the authoring set),
   * restores every surviving authoring entity's transform to its authored
   * value, invokes `onBuffersDirty` so the render layer re-uploads instance
   * buffers, and switches the controller back to editor mode. Returns false
   * when already in editor mode or a transition is in progress.
   */
  exitPlayMode(): boolean {
    if (this._transitioning || !this._inPlayMode) return false;

    this._transitioning = true;
    try {
      this._destroyRuntimeEntities();
      this._restoreAuthoringTransforms();

      if (this.onBuffersDirty) {
        this.onBuffersDirty();
      }

      this._authoringSnapshots.clear();
      this._authoringIds.clear();

      const engine = this.engineController;
      if (engine.state !== this.editorState) {
        const ok = engine.transition(this.editorState);
        if (!ok) return false;
      }
      engine.setRuntimeMode('editor', 'play-edit-state-machine:exit');
      this._inPlayMode = false;
      // Back in the editor: re-raise the shadow-caster ceiling.
      setRenderBudgetOverride(EDITOR_RENDER_BUDGET_OVERRIDE);
      return true;
    } finally {
      this._transitioning = false;
    }
  }

  /**
   * Register an entity that was spawned during play mode.
   *
   * The machine also detects runtime entities by diffing the live entity set
   * against the authoring set, so this is optional — it exists for systems
   * that want to be explicit about ownership (e.g. mobs, projectiles, drops).
   */
  registerRuntimeEntity(entityId: string): void {
    this._authoringIds.delete(entityId);
  }

  /** Whether the given entity was authored before play mode began. */
  isAuthoringEntity(entityId: string): boolean {
    return this._authoringIds.has(entityId);
  }

  /** The captured authoring snapshots (read-only view). */
  getAuthoringSnapshots(): ReadonlyMap<string, Transform> {
    return new Map(this._authoringSnapshots);
  }

  // ─── internals ───────────────────────────────────────────────────────────

  private _captureAuthoringSnapshot(): void {
    this._authoringSnapshots.clear();
    this._authoringIds.clear();

    for (const entity of this.entityManager.getEntities()) {
      const transform = this.transformSystem
        ? this.transformSystem.getTransform(entity)
        : entity.getTransform();
      this._authoringSnapshots.set(entity.id, transform);
      this._authoringIds.add(entity.id);
    }
  }

  private _destroyRuntimeEntities(): void {
    const entities = this.entityManager.getEntities();
    // Collect first, then destroy — mutating the manager while iterating its
    // live map would corrupt the iteration.
    const runtimeIds: string[] = [];
    for (const entity of entities) {
      if (!this._authoringIds.has(entity.id)) {
        runtimeIds.push(entity.id);
      }
    }
    for (const id of runtimeIds) {
      this.entityManager.destroyEntity(id);
    }
  }

  private _restoreAuthoringTransforms(): void {
    for (const [entityId, transform] of this._authoringSnapshots) {
      const entity = this.entityManager.getEntity(entityId);
      if (!entity) continue; // intentionally removed during play — stays gone
      if (this.transformSystem) {
        this.transformSystem.setTransform(entity, transform);
      } else {
        entity.setTransform(transform);
      }
    }
  }
}
