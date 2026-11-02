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
  /**
   * The camera the stage frames this game with — `null` only where a context
   * is built without one (the QA scorer, unit tests).
   *
   * This is the ONE source for view-dependent features: FOV punch, camera
   * trauma shake, raycast picking, aim-reticle decals and accent-light
   * distance sorting all read it from here. Nothing may reach for
   * `Engine.getEngineCamera()` instead — the stage owns the camera, moves it
   * per game, and a second reader would sort or raycast against a pose the
   * player is not looking through.
   */
  readonly camera: THREE.PerspectiveCamera | null;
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
 * One frame of player input, handed to {@link Minigame.tick}.
 *
 * THE HARNESS OWNS THIS; THE GAMES ONLY READ IT. All 52 games were authored
 * against a third `input` parameter that nothing ever supplied — the harness
 * called `tick(ctx, dt)` — so every one of them resolved `input?.keys ?? new
 * Set()` to a permanently empty set. That reads as "no key is held" on every
 * frame of a live session, which is why the 52 games were still pictures with a
 * working animation loop: they moved nothing the player could move.
 *
 * `keys` carries BOTH spellings of a held key, because the games are not
 * consistent about which one they test: `KeyA` and `Space` only exist as
 * `KeyboardEvent.code`, while `ArrowLeft` exists as both, and some files test
 * `'a'`/`'w'` as `event.key`. A single-convention set would leave half the
 * catalogue deaf, and the deafness would be invisible — a key that is never
 * matched looks exactly like a key the player is not pressing.
 */
export interface MinigameInput {
  /** Keys held right now, by `code` and by `key` (see the note above). */
  readonly keys: ReadonlySet<string>;
  /** Primary pointer button held. */
  readonly pointerDown: boolean;
}

/**
 * A single isolated micro-game. The harness creates a fresh instance per load
 * and tears it down completely on swap; nothing is shared between games.
 */
export interface Minigame {
  readonly id: MinigameId;
  setup(ctx: MinigameContext): void;
  /**
   * Advance one frame. `input` is REQUIRED of the harness — the harness always
   * supplies a live snapshot — but a game is free to declare it optional and
   * ignore it, which is what the demos do because they bind their listeners
   * directly. Declaring it optional here would have made "the harness forgot to
   * pass input" indistinguishable from "this game needs none".
   */
  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void;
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
/**
 * Branded identifier for one engine feature a minigame demonstrates.
 *
 * THE WHOLE POINT OF THE CATALOGUE. Each of the 52 games exists to prove one
 * engine module: when every game runs, every module is done. The brand keeps a
 * typo from silently creating a feature nothing owns — an unknown id must fail
 * in the registry, not render as an empty label (Doctrine: no black-hole
 * default). Declared here rather than in `ENGINE_FEATURES.ts` so the catalogue
 * entry type does not depend on the registry module it helps to validate.
 */
export type EngineFeatureId = string & { readonly [_minigameBrand]: void };

export function engineFeatureId(value: string): EngineFeatureId {
  return value as EngineFeatureId;
}

export interface MinigameCatalogueEntry {
  readonly id: MinigameId;
  /** Player-facing name. Owned here so the menu never keeps a second id→label map. */
  readonly label: string;
  /**
   * The ONE engine feature this game demonstrates. Exactly one per game, and
   * unique across the 52 — two games sharing a feature would mean two proving
   * grounds for one module, which is how a module ends up "finished" while
   * half of it was never exercised. Required, not optional: an absent feature
   * would leave a game proving nothing and no test noticing.
   *
   * REQUIRED AND NOW ACTUALLY POPULATED. This field was briefly made optional
   * by a concurrent commit (a4c9a2c5) because it was declared before any
   * manifest filled it, which blocked type-check. Making it optional fixed the
   * compile by removing the guarantee; all 52 entries now carry it, so the
   * guarantee is restored rather than the requirement. If type-check breaks
   * here again, the fix is to populate the missing manifest — not to weaken
   * the field.
   *
   * Validated by `test/client/minigames/EngineFeatureCoverage.test.ts`.
   */
  readonly feature: EngineFeatureId;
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
