/**
 * 2-systems/minigames/types.ts
 * Minigame Harness — type contracts.
 *
 * Layer 2 (2-systems). Imports only from layer 0 (0-foundation) and the `three`
 * package. No imports from 3-network, 4-runtime, or any UI module:
 * UICompositionCoordinator and phase5-ui.ts are lead-only. UI binds to the
 * harness through the `HarnessEventMap` event surface exposed by
 * `MinigameHarness.on()`, not by importing UI code here.
 */

import * as THREE from 'three';
import type { TeardownTarget } from '@engine/0-foundation/public-api';

export type { TeardownTarget };

declare const _minigameBrand: unique symbol;

/**
 * Branded identifier for a registered minigame. Prevents arbitrary strings from
 * being passed where a game id is expected; unknown ids fail fast in the
 * registry (Doctrine #4 — no silent catch-all default to game 0).
 */
export type MinigameId = string & { readonly [_minigameBrand]: void };

export function minigameId(value: string): MinigameId {
  return value as MinigameId;
}

/**
 * Context handed to a minigame during setup/tick/teardown. One context per game
 * instance; all registrations made through it are owned by that game and are
 * disposed when the game is swapped out (Doctrine #10).
 */
export interface MinigameContext {
  readonly id: MinigameId;
  /** Container the minigame adds its meshes to. Lives across swaps; the minigame owns the children it adds. */
  readonly scene: THREE.Group;
  /** Register a disposable/teardown target owned by THIS game. Disposed when the game is torn down. */
  registerTeardown(target: TeardownTarget): () => void;
  /**
   * Add a window/DOM listener owned by THIS game; it is removed automatically
   * when the game is torn down (input listeners are stripped on swap).
   */
  addEventListener<K extends keyof WindowEventMap>(
    type: K,
    listener: (this: Window, ev: WindowEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): () => void;
  /** Emit a harness event that UI can bind to (event/method interface, no UI import). */
  emit<K extends keyof HarnessEventMap>(event: K, payload: HarnessEventMap[K]): void;
}

/**
 * A single isolated micro-game. The harness creates a fresh instance per load
 * and tears it down completely on swap; nothing is shared between games.
 */
export interface Minigame {
  readonly id: MinigameId;
  setup(ctx: MinigameContext): void;
  tick(ctx: MinigameContext, dt: number): void;
  teardown(ctx: MinigameContext): void;
}

export interface MinigameFactory {
  (): Minigame;
}

/**
 * One selectable entry in a quadrant manifest: the id the registry registers, the
 * label the menu shows, and the factory that builds a fresh instance.
 *
 * ONE RECORD PER GAME, NOT PARALLEL ARRAYS. The previous shape kept
 * `Q*_GAMES[i]` beside `Q*_GAME_IDS[i]` — two owners of one mapping that drift
 * silently the moment either list is edited alone. They did: every Q2 and Q3
 * game was authored with a `q1_` id, so 26 of the 52 entries could never resolve
 * through their own manifest. An entry cannot disagree with itself, and
 * {@link MinigameCatalogueEntry.id} is the same string the instance returns from
 * `id`, which is what the catalogue test pins.
 */
export interface MinigameCatalogueEntry {
  readonly id: MinigameId;
  /** Player-facing name. Owned here so the menu never keeps a second id→label map. */
  readonly label: string;
  readonly create: MinigameFactory;
}

/**
 * A named group of catalogue entries. The menu renders these as sections and the
 * flat 52-game list is derived from them — never maintained beside them.
 */
export interface MinigameQuadrant {
  readonly key: string;
  readonly title: string;
  readonly games: readonly MinigameCatalogueEntry[];
}

/**
 * Events the harness publishes. UI (and other layers) subscribe through
 * `MinigameHarness.on()` — there is no direct coupling to UI modules.
 */
export type HarnessEventMap = {
  game_started: { id: MinigameId };
  game_stopped: { id: MinigameId };
  game_switched: { from: MinigameId | null; to: MinigameId };
  game_error: { id: MinigameId; error: Error };
  harness_disposed: undefined;
};
