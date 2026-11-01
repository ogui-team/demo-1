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
  TeardownTarget,
} from './types';
import { MinigameRegistry } from './MinigameRegistry';

export class MinigameHarness {
  private readonly scene: THREE.Group;
  private readonly registry: MinigameRegistry;
  private readonly events = new EventBus<HarnessEventMap>();
  /** Disposables owned by the currently active game. Disposed on every swap. */
  private readonly gameTeardowns = new TeardownRegistry();
  private active: Minigame | null = null;
  private activeId: MinigameId | null = null;
  private disposed = false;

  constructor(registry: MinigameRegistry = new MinigameRegistry(), scene: THREE.Group = new THREE.Group()) {
    this.registry = registry;
    this.scene = scene;
    this.scene.name = 'minigame_harness_scene';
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
  }

  /**
   * Frame tick. Only the active instance is ticked; inactive games are paused
   * (they have no live instance at all).
   */
  tick(dt: number): void {
    if (this.disposed || !this.active) return;
    const ctx = this.buildContext(this.activeId!);
    this.active.tick(ctx, dt);
  }

  /**
   * Full teardown: tears down the active game and clears the event surface.
   * Call before dropping the harness.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownActive();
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
  } {
    return {
      activeId: this.activeId,
      registeredGames: this.registry.size,
      sceneChildCount: this.scene.children.length,
      pendingGameTeardowns: this.gameTeardowns.size,
      disposed: this.disposed,
    };
  }

  // ---- internals ----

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

    const ctx = this.buildContext(id);
    try {
      game.teardown(ctx); // <-- scene graph removal + listener strip for the outgoing game
    } catch (error) {
      console.error(`[MinigameHarness] Teardown error for game "${id}":`, error);
    } finally {
      this.gameTeardowns.dispose(); // geometries, materials, maps, registered listeners
      this.events.emit('game_stopped', { id });
    }
  }

  private buildContext(id: MinigameId): MinigameContext {
    const self = this;
    return {
      id,
      scene: self.scene,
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
