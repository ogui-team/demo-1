/**
 * 2-systems/minigames/MinigameHarness.ts
 * Minigame Harness — hot-swappable isolated micro-games with full disposal.
 *
 * The harness owns a single THREE.Group container that lives across swaps. Each
 * game adds its meshes to that container and is torn down completely when
 * swapped out: meshes removed from the scene graph, geometries/materials/maps
 * disposed, and input listeners stripped (Doctrine #10).
 *
 * Only the active instance is ticked; inactive games are never ticked
 * (Doctrine #2). Unknown game ids fail fast (Doctrine #4).
 *
 * UI binds through `on()` (event/method interface); no UI module is imported
 * here (UICompositionCoordinator / phase5-ui are lead-only).
 */

import * as THREE from 'three';
import { EventBus, TeardownRegistry } from '@engine/0-foundation/public-api';
import type {
  HarnessEventMap,
  Minigame,
  MinigameContext,
  MinigameId,
  MinigameInput,
  TeardownTarget,
} from './types';
import { MinigameRegistry } from './MinigameRegistry';
import { MinigameHighScoreStore } from './MinigameHighScoreStore';

/**
 * Every spelling of one physical key that a minigame may test for.
 *
 * `KeyboardEvent.code` is the physical key (`KeyA`, `Space`, `ArrowLeft`) and
 * `KeyboardEvent.key` is the produced character (`a`, `' '`, `ArrowLeft`).
 * The 52 games use both conventions in the same file — `keys.has('Space')` next
 * to `keys.has('ArrowLeft')` — so the harness records both rather than picking
 * a winner and leaving half the catalogue unable to read its own controls.
 * Lower case is recorded too because `key` is `'A'` while shift is held.
 */
function keySpellings(event: KeyboardEvent): string[] {
  const spellings: string[] = [];
  if (event.code) spellings.push(event.code);
  if (event.key) {
    spellings.push(event.key);
    if (event.key.length === 1) spellings.push(event.key.toLowerCase());
  }
  return spellings;
}

export class MinigameHarness {
  private readonly scene: THREE.Group;
  /**
   * The stage's live camera, handed into every game context.
   *
   * Optional so a headless harness (QA scorer, unit tests) can be built without
   * one; the production call site passes the engine camera, because a null
   * there would silently disable every view-dependent feature rather than
   * fail. The reference is shared, not copied — `MinigameStage` re-poses this
   * same camera per game, so games always read the pose the player sees.
   */
  private readonly camera: THREE.PerspectiveCamera | null;
  private readonly registry: MinigameRegistry;
  private readonly events = new EventBus<HarnessEventMap>();
  /** Disposables owned by the currently active game. Disposed on every swap. */
  private readonly gameTeardowns = new TeardownRegistry();
  /** Persisted high scores across sessions and game swaps. */
  private readonly highScores = new MinigameHighScoreStore();
  private active: Minigame | null = null;
  private activeId: MinigameId | null = null;
  private disposed = false;

  /**
   * Live input snapshot handed to the active game every frame.
   *
   * ONE OBJECT, MUTATED IN PLACE. The tick path runs at 60 Hz and the frame
   * loop must not allocate, so the games get a stable view whose `keys` set and
   * `pointerDown` flag are updated by the listeners below rather than rebuilt.
   * `MinigameInput` is the read-only face of it.
   */
  private readonly inputState: { keys: Set<string>; pointerDown: boolean } = {
    keys: new Set<string>(),
    pointerDown: false,
  };
  private inputAttached = false;

  constructor(
    registry: MinigameRegistry = new MinigameRegistry(),
    scene: THREE.Group = new THREE.Group(),
    camera: THREE.PerspectiveCamera | null = null,
  ) {
    this.registry = registry;
    this.scene = scene;
    this.scene.name = 'minigame_harness_scene';
    this.camera = camera;
  }

  /** Id of the active game, or null when none is loaded. */
  getActiveId(): MinigameId | null {
    return this.activeId;
  }

  /** The active minigame instance (read-only diagnostic access). */
  getActiveGame(): Minigame | null {
    return this.active;
  }

  /** The shared scene container games add their meshes to. */
  getScene(): THREE.Group {
    return this.scene;
  }

  isActive(id: MinigameId): boolean {
    return this.activeId === id;
  }

  hasGame(id: MinigameId): boolean {
    return this.registry.has(id);
  }

  listGames(): MinigameId[] {
    return this.registry.list();
  }

  /**
   * Load/switch to a game. Tears down the previously active game first (full
   * disposal), then creates and sets up the fresh instance. Throws on an
   * unknown id — the active game is left untouched and no silent fallback is
   * applied.
   */
  switchTo(id: MinigameId): void {
    if (this.disposed) {
      throw new Error('[MinigameHarness] Cannot switchTo: harness is disposed.');
    }
    const from = this.activeId;
    if (from === id) return; // already active — no-op, no teardown/re-setup churn

    // Create the new game BEFORE tearing down the current one so that a
    // failure (e.g. unknown id) leaves the active game untouched — there is no
    // silent fallback to another game (Doctrine #4).
    let game: Minigame;
    try {
      game = this.registry.create(id);
    } catch (error) {
      this.events.emit('game_error', { id, error: error as Error });
      throw error;
    }

    this.teardownActive();

    this.active = game;
    this.activeId = id;

    const ctx = this.buildContext(id);
    try {
      game.setup(ctx);
    } catch (error) {
      this.active = null;
      this.activeId = null;
      this.gameTeardowns.dispose();
      this.events.emit('game_error', { id, error: error as Error });
      throw error;
    }

    this.events.emit('game_started', { id });
    if (from !== null) {
      this.events.emit('game_switched', { from, to: id });
    }

    // Input is bound AFTER a successful setup so a game that throws never
    // leaves the harness listening on a window nobody is watching.
    this.attachInput();
  }

  /**
   * Frame tick. Only the active instance is ticked; inactive games are paused
   * (they have no live instance at all).
   *
   * The input snapshot is live: it is not a copy, so a game holding onto it
   * between frames sees the current state rather than the frame it was handed.
   * Games read it inside `tick` (Doctrine: one frame, one snapshot).
   */
  tick(dt: number): void {
    if (this.disposed || !this.active) return;
    const ctx = this.buildContext(this.activeId!);
    this.active.tick(ctx, dt, this.inputState);
  }

  /**
   * Full teardown: tears down the active game and clears the event surface.
   * Call before dropping the harness.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownActive();
    // `teardownActive` already unbinds when a game was live; this is the
    // belt-and-braces half of "the harness never outlives its listeners".
    this.detachInput();
    while (this.scene.children.length > 0) {
      this.scene.remove(this.scene.children[0]);
    }
    this.events.clear();
  }

  /**
   * Subscribe to harness events. This is the event/method interface UI layers
   * bind to later — no direct UI import here.
   */
  on<K extends keyof HarnessEventMap>(
    event: K,
    listener: (payload: HarnessEventMap[K]) => void,
  ): () => void {
    return this.events.on(event, listener);
  }

  /** Diagnostics surface (disposal ownership visibility). */
  getDiagnostics(): {
    activeId: MinigameId | null;
    registeredGames: number;
    sceneChildCount: number;
    pendingGameTeardowns: number;
    disposed: boolean;
    inputAttached: boolean;
    heldKeyCount: number;
    pointerDown: boolean;
  } {
    return {
      activeId: this.activeId,
      registeredGames: this.registry.size,
      sceneChildCount: this.scene.children.length,
      pendingGameTeardowns: this.gameTeardowns.size,
      disposed: this.disposed,
      inputAttached: this.inputAttached,
      heldKeyCount: this.inputState.keys.size,
      pointerDown: this.inputState.pointerDown,
    };
  }

  // ---- internals ----

  /**
   * Bind the window listeners that produce {@link inputState}.
   *
   * Bound for exactly as long as a game is active: `teardownActive()` unbinds
   * them on every swap and on dispose, so a paused menu is not listening for
   * keys and a stale key cannot survive into the next game.
   */
  private attachInput(): void {
    if (this.inputAttached) return;
    if (typeof window === 'undefined') return;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    // A window that loses focus never delivers the keyup for a key the player
    // was holding, which would leave that key stuck down for the next game.
    window.addEventListener('blur', this.onBlur);
    this.inputAttached = true;
  }

  private detachInput(): void {
    this.clearInput();
    if (!this.inputAttached) return;
    this.inputAttached = false;
    if (typeof window === 'undefined') return;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    window.removeEventListener('blur', this.onBlur);
  }

  private clearInput(): void {
    this.inputState.keys.clear();
    this.inputState.pointerDown = false;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    for (const spelling of keySpellings(event)) this.inputState.keys.add(spelling);
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    for (const spelling of keySpellings(event)) this.inputState.keys.delete(spelling);
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button === 0) this.inputState.pointerDown = true;
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.button === 0) this.inputState.pointerDown = false;
  };

  private readonly onBlur = (): void => {
    this.clearInput();
  };

  /**
   * Tear down the active game. `game.teardown(ctx)` is the call that removes
   * the game's meshes from the scene graph and strips its input listeners; the
   * per-game teardown registry then disposes geometries, materials and their
   * maps. Both run on every swap so nothing leaks across 52+ swaps.
   */
  private teardownActive(): void {
    if (!this.active) return;
    const id = this.activeId!;
    const game = this.active;
    this.active = null;
    this.activeId = null;
    this.detachInput();

    const ctx = this.buildContext(id);
    try {
      game.teardown(ctx); // <-- scene graph removal + listener strip for the outgoing game
    } catch (error) {
      console.error(`[MinigameHarness] Teardown error for game "${id}":`, error);
    } finally {
      this.gameTeardowns.dispose(); // geometries, materials, maps, registered listeners
      // Persist the session score as a candidate high score.
      const score = typeof game.getScore === 'function' ? game.getScore() : 0;
      const newBest = this.highScores.setHighScore(id, score);
      this.events.emit('game_stopped', { id, score, newBest });
    }
  }

  private buildContext(id: MinigameId): MinigameContext {
    const self = this;
    return {
      id,
      scene: self.scene,
      camera: self.camera,
      registerTeardown(target: TeardownTarget): () => void {
        return self.gameTeardowns.register(target);
      },
      addEventListener<K extends keyof WindowEventMap>(
        type: K,
        listener: (this: Window, ev: WindowEventMap[K]) => unknown,
        options?: boolean | AddEventListenerOptions,
      ): () => void {
        const target = typeof window !== 'undefined' ? window : globalThis;
        target.addEventListener(type, listener as EventListener, options);
        return self.gameTeardowns.register(() => {
          target.removeEventListener(type, listener as EventListener, options);
        });
      },
      emit: (event, payload) => self.events.emit(event, payload),
    };
  }
}
