/**
 * FlythroughCameraSystemConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Module-level constants formerly defined inline in FlythroughCameraSystem.ts.
 * No behaviour changes — every value is identical.
 */

import type { ShowcaseLoadConfig } from './ShowcaseLoad';
import { scaledPeakMetres } from './ShowcaseLoad';

/** Seconds for the environment lerp to close ~63% of the gap. */
export const ENV_TAU_SECONDS = 1.1;

/** Bounds the `u` step so a 3-second stall cannot teleport the camera. */
export const MAX_FRAME_SECONDS = 0.05;

/**
 * Share of the frame period a resource must occupy to count as the bottleneck.
 * See `diagnose` for why this is a share rather than a frame-rate comparison.
 */
export const BUSY_SHARE = 0.6;

/** User speed multiplier steps. */
export const MIN_SPEED_MULTIPLIER = 0.25;
export const MAX_SPEED_MULTIPLIER = 4;

/**
 * The load the fly-through runs with unless a benchmark or a key changes it.
 *
 * 12 288 m across rather than the original 4 608 m, and deliberately so: the
 * engine's far plane is 5 000 m, so at 4 608 m the EDGE of the terrain was
 * inside the far plane and visible from a high orbit. The world ended, and a
 * viewer read that as "cut off" rather than as a bounded set.
 *
 * At 12 km the edge sits beyond the far plane and behind the fog, so the horizon
 * is ridge after ridge. `segments` rises to 600 to hold the same 20.5 m per
 * vertex, and the relief scales with the field — see `ShowcaseLoad.ts` for why a
 * 12 km plain with 340 m of relief would be a lie about scale.
 */
export const DEFAULT_SHOWCASE_LOAD: ShowcaseLoadConfig = {
  sizeMetres: 12288,
  segments: 600,
  rockCount: 24000,
  treeCount: 24000,
  peakMetres: scaledPeakMetres(12288),
};

/** Field sizes the `↑` / `↓` knob steps through, in metres. */
export const FIELD_SIZE_STEPS: readonly number[] = [
  4608, 8192, 12288, 18432, 24576, 36864, 49152, 102400,
];

/**
 * Normalisation window for the streamed stage's heightfield.
 *
 * Must exceed the streamed load horizon (12 288 m) or the terrain flattens to a
 * plateau at the window's extremes just beyond it.
 */
export const STREAMED_MEASUREMENT_WINDOW_METRES = 24576;

/**
 * Swarm sizes the `V` knob steps through.
 *
 * The first step after zero used to be 500, and 500 birds spread over a 8.4 km disc
 * is not a visual feature — it is a handful of specks, and the mode read as
 * broken rather than as small. The ladder now starts where a flock is legible.
 *
 * Spans two orders of magnitude above that. A static instanced flock would measure
 * nothing at all: one upload, then free, forever. Motion is the point.
 *
 * MOVED HERE. This ladder was previously declared twice in the file — once near
 * the top (as `[0, 500, 2000, 5000, 12000, 25000]`) and once here (as
 * `[0, 1000, 5000, 12000, 25000, 60000]`). Two `const` declarations of one name in
 * one module is a hard parse error, so webpack refused to build the file at all
 * ("Identifier 'SWARM_STEPS' has already been declared") and took the whole
 * client bundle down with it. Only ONE ladder may exist.
 *
 * This is the surviving definition: the six-rung version that reaches 60 000 and
 * is what `stepSwarmSize` and the diagnostics report. The upper declaration was
 * removed. Note that `get_errors` reported this file as CLEAN while webpack
 * rejected it — the TS server resolves the second declaration in a way the
 * bundler does not, so only `npm run build` or the dev server catches it.
 */
export const SWARM_STEPS: readonly number[] = [0, 1000, 5000, 12000, 25000, 60000];

/** Density ladder for the showcase's per-instance props, in instances. */
export const TREE_STEPS: readonly number[] = [0, 1000, 3000, 9000, 24000, 60000, 240000];
export const ROCK_STEPS: readonly number[] = [0, 3000, 9000, 24000, 60000, 120000, 240000];

/** Sky islands stay tiny: one to five, never a whole archipelago. */
export const ISLAND_STEPS: readonly number[] = [0, 1, 2, 3, 4, 5];
/** Index into {@link SWARM_STEPS} the demo starts at: 5 000 birds. */
export const SWARM_DEFAULT_STEP = 2;

/** Horizontal gap between the widest orbit and the inner edge of the scatter. */
export const ISLAND_CORRIDOR_METRES = 400;

/** How far above the lowest camera point the island band starts. */
export const ISLAND_ABOVE_FLOOR_METRES = 60;

/** Vertical thickness of the island band, metres. Absolute now, not a multiple. */
export const ISLAND_BAND_SPAN_METRES = 900;

/**
 * Near plane for the cinematic camera.
 *
 * A tenth of a metre is the engine default and is wrong for this camera: nothing
 * in a fly-through ever comes within nine metres of the lens, and the near plane
 * is the multiplier on the classic far-plane ceiling (see `applyProjectionForField`).
 * 0.5 m buys a 50 km ceiling and clips nothing that exists here.
 */
export const FLYTHROUGH_NEAR_METRES = 0.5;

/**
 * Draw distance as a multiple of the field size.
 *
 * 2.4 rather than 1.0 because the camera orbits outside the centre: at the widest
 * shot the rig sits most of a field-radius from the origin, so the far rim is
 * nearly two radii away from it, and a factor of 1 would put the horizon exactly
 * on the clip plane — which is the hard cut this whole change exists to remove.
 */
export const DRAW_DISTANCE_FACTOR = 2.4;

/**
 * The depth ratio `ProjectionPolicy` allows in classic mode, mirrored here only
 * to explain the number in a warning message.
 *
 * The policy owns the real value and this file does not compute a ceiling from
 * it — duplicating a clamp is how two opinions about one number get made. This
 * constant exists purely so the warning can say "your draw distance is capped at
 * N km" without importing a private.
 */
export const CLASSIC_DEPTH_RATIO = 100000;
