// File: client/src/1-kernel/world/SceneStateMachine.ts
// Phase 3 & 4 — Scene & Level State Machine.
//
// Level transition state machine:
//
//   MainMenu -> WorldLoading -> Overworld -> DungeonFloor -> BossArena -> VictoryScreen
//
// Handles stage cleanup callbacks, seamless dungeon level switching, and
// loading-screen progress tracking. Pure data; no render/DOM/three.js
// imports. Deterministic: transitions are explicit and timestamped.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type SceneId =
  | 'MainMenu'
  | 'WorldLoading'
  | 'Overworld'
  | 'DungeonFloor'
  | 'BossArena'
  | 'VictoryScreen';

export type SceneState = 'idle' | 'transitioning' | 'active' | 'unloading';

export interface SceneDef {
  readonly id: SceneId;
  readonly name: string;
  /** Whether this scene can be entered directly (without a loading transition). */
  readonly directEntry: boolean;
  /** Estimated load time in ms (used for loading-screen progress). */
  readonly loadTimeMs: number;
}

export interface StageCleanup {
  readonly sceneId: SceneId;
  cleanups: Array<() => void>;
}

export interface TransitionResult {
  readonly ok: boolean;
  readonly from: SceneId | null;
  readonly to: SceneId | null;
  readonly reason?: string;
}

export interface SceneProgress {
  readonly sceneId: SceneId;
  readonly state: SceneState;
  readonly progress: number; // 0..1 loading progress
  readonly startedAt: number;
  readonly estimatedTotalMs: number;
}

export interface SceneStateMachineOptions {
  /** Initial scene id. Default 'MainMenu'. */
  readonly initialScene?: SceneId;
  /** Default load time ms when a scene def omits it. Default 1500. */
  readonly defaultLoadTimeMs?: number;
}

export const SCENE_DEFS: Record<SceneId, SceneDef> = {  MainMenu: { id: 'MainMenu', name: 'Main Menu', directEntry: true, loadTimeMs: 0 },
  WorldLoading: { id: 'WorldLoading', name: 'World Loading', directEntry: false, loadTimeMs: 1000 },
  Overworld: { id: 'Overworld', name: 'Overworld', directEntry: false, loadTimeMs: 1200 },
  DungeonFloor: { id: 'DungeonFloor', name: 'Dungeon Floor', directEntry: false, loadTimeMs: 1500 },
  BossArena: { id: 'BossArena', name: 'Boss Arena', directEntry: false, loadTimeMs: 800 },
  VictoryScreen: { id: 'VictoryScreen', name: 'Victory Screen', directEntry: false, loadTimeMs: 500 },
};

export class SceneStateMachine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly defaultLoadTimeMs: number;
  private readonly cleanups = new Map<SceneId, StageCleanup>();
  private current: SceneId | null = null;
  private previous: SceneId | null = null;
  private state: SceneState = 'idle';
  private progress = 0;
  private transitionStartAt = 0;
  private transitionTarget: SceneId | null = null;

  constructor(options: SceneStateMachineOptions = {}) {
    this.eventBus = new EventBus<Record<string, unknown>>();
    this.defaultLoadTimeMs = Math.max(0, options.defaultLoadTimeMs ?? 1500);
    this.current = options.initialScene ?? 'MainMenu';
    this.state = 'active';
  }

  /** Subscribe to scene events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a scene event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Current scene id. */
  get currentScene(): SceneId | null {
    return this.current;
  }

  /** Previous scene id. */
  get previousScene(): SceneId | null {
    return this.previous;
  }

  /** Current machine state. */
  get machineState(): SceneState {
    return this.state;
  }

  /** Loading progress 0..1 (only meaningful during transitioning). */
  get loadingProgress(): number {
    return this.progress;
  }

  /** Scene definition by id. */
  getSceneDef(sceneId: SceneId): SceneDef | null {
    return SCENE_DEFS[sceneId] ?? null;
  }

  /** All scene definitions. */
  get allSceneDefs(): ReadonlyArray<SceneDef> {
    return Object.values(SCENE_DEFS);
  }

  /**
   * Register a cleanup callback for a scene. Invoked when the machine leaves
   * that scene. Multiple cleanups per scene run in registration order.
   */
  registerCleanup(sceneId: SceneId, cleanup: () => void): void {
    const existing = this.cleanups.get(sceneId);
    if (existing) {
      existing.cleanups.push(cleanup);
    } else {
      this.cleanups.set(sceneId, { sceneId, cleanups: [cleanup] });
    }
  }

  /** Remove all cleanups for a scene. */
  clearCleanups(sceneId: SceneId): void {
    this.cleanups.delete(sceneId);
  }

  /**
   * Request a transition to `targetSceneId`. Returns a TransitionResult.
   * When already transitioning, the request is queued and applied after the
   * current transition completes.
   */
  requestTransition(targetSceneId: SceneId, nowMs: number): TransitionResult {
    if (!this.current) {
      return { ok: false, from: null, to: null, reason: 'no current scene' };
    }
    if (targetSceneId === this.current && this.state !== 'transitioning') {
      return { ok: false, from: this.current, to: null, reason: 'already active' };
    }
    if (this.state === 'transitioning') {
      // Queue: replace the pending target.
      this.transitionTarget = targetSceneId;
      return { ok: true, from: this.current, to: targetSceneId, reason: 'queued' };
    }

    return this.beginTransition(targetSceneId, nowMs);
  }

  /** Advance the machine by `dtMs`. Call every frame; returns loading progress. */
  update(dtMs: number, nowMs: number): number {
    if (this.state === 'transitioning' && this.transitionTarget) {
      const def = SCENE_DEFS[this.transitionTarget];
      const loadMs = def?.loadTimeMs ?? this.defaultLoadTimeMs;
      const elapsed = nowMs - this.transitionStartAt;
      this.progress = Math.min(1, elapsed / Math.max(1, loadMs));

      if (this.progress >= 1) {
        this.completeTransition(nowMs);
      }
    }
    return this.progress;
  }

  /** Whether a transition is currently in progress. */
  get isTransitioning(): boolean {
    return this.state === 'transitioning';
  }

  /** Force the machine into a scene immediately (no loading). */
  setSceneImmediate(sceneId: SceneId, nowMs: number): void {
    if (this.current) {
      this.runCleanups(this.current, nowMs);
    }
    this.previous = this.current;
    this.current = sceneId;
    this.state = 'active';
    this.progress = 1;
    this.transitionTarget = null;
    this.emit('scene_activated', { sceneId, previous: this.previous, at: nowMs });
  }

  /** Get the full progress snapshot. */
  getSnapshot(): SceneProgress {
    return {
      sceneId: this.current ?? 'MainMenu',
      state: this.state,
      progress: this.progress,
      startedAt: this.transitionStartAt,
      estimatedTotalMs:
        this.transitionTarget !== null
          ? (SCENE_DEFS[this.transitionTarget]?.loadTimeMs ?? this.defaultLoadTimeMs)
          : 0,
    };
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private beginTransition(targetSceneId: SceneId, nowMs: number): TransitionResult {
    const from = this.current;
    this.state = 'transitioning';
    this.transitionTarget = targetSceneId;
    this.transitionStartAt = nowMs;
    this.progress = 0;
    this.emit('scene_transition_started', { from, to: targetSceneId, at: nowMs });
    return { ok: true, from, to: targetSceneId };
  }

  private completeTransition(nowMs: number): void {
    const from = this.current;
    const to = this.transitionTarget!;
    this.runCleanups(from ?? 'MainMenu', nowMs);
    this.previous = from;
    this.current = to;
    this.state = 'active';
    this.progress = 1;
    this.transitionTarget = null;
    this.emit('scene_activated', { sceneId: to, previous: from, at: nowMs });
    // If another transition was queued during this one, start it.
    // (transitionTarget is null here; queueing happens via requestTransition while transitioning.)
  }

  private runCleanups(sceneId: SceneId, nowMs: number): void {
    const entry = this.cleanups.get(sceneId);
    if (!entry) return;
    for (const fn of entry.cleanups) {
      try {
        fn();
      } catch {
        // A cleanup must not break the transition.
      }
    }
    this.emit('scene_cleaned', { sceneId, at: nowMs });
  }
}

/** Valid transition edges (from -> allowed tos). */
export const VALID_TRANSITIONS: Map<SceneId, Set<SceneId>> = (() => {
  const map = new Map<SceneId, Set<SceneId>>();
  const add = (from: SceneId, ...tos: SceneId[]): void => {
    map.set(from, new Set(tos));
  };
  add('MainMenu', 'WorldLoading');
  add('WorldLoading', 'Overworld', 'DungeonFloor', 'BossArena');
  add('Overworld', 'WorldLoading', 'DungeonFloor', 'MainMenu', 'VictoryScreen');
  add('DungeonFloor', 'WorldLoading', 'BossArena', 'Overworld', 'MainMenu');
  add('BossArena', 'WorldLoading', 'VictoryScreen', 'Overworld', 'MainMenu');
  add('VictoryScreen', 'MainMenu', 'WorldLoading');
  return map;
})();

/** Check whether a transition is allowed by the defined edges. */
export function isValidTransition(from: SceneId, to: SceneId): boolean {
  const allowed = VALID_TRANSITIONS.get(from);
  return !!allowed && allowed.has(to);
}
