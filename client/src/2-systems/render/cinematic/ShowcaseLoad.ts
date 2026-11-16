// File: client/src/2-systems/render/cinematic/ShowcaseLoad.ts
//
// THE SHOWCASE'S LOAD KNOBS — as data, with no engine and no three.js.
//
// WHY THIS IS A SEPARATE FILE
// ---------------------------
// Two modules need it: `ShowcaseLandscape`, which builds the geometry, and
// `FlythroughSweep`, which decides how much of it to build and reports what that
// cost. The builder needs three.js; the sweep needs to stay free of it, because a
// benchmark ladder is arithmetic and has no business dragging a WebGL context
// into a test.
//
// Putting the shared shapes here is what lets the sweep be exercised headlessly
// and the estimate below be asserted against arithmetic rather than against a
// rendered frame.

/**
 * The knobs a benchmark turns.
 *
 * `sizeMetres` and `segments` are deliberately SEPARATE, because that pairing is
 * the whole story of why one mesh cannot be a large world: the triangle count is
 * `segments² × 2`, so growing the field tenfold while holding the same
 * metres-per-vertex needs a tenfold `segments` — 100× the triangles and 100× the
 * vertex buffer, still in exactly one draw call.
 *
 * `peakMetres` is here for the same reason. A taller field with the same absolute
 * peak height is a plain, not a mountain range: at 12 km across, 340 m of relief
 * reads as a single gentle swell, and the horizon still looks like a cut-off
 * diorama. Relief has to scale with the field or the proportions lie.
 */
export interface ShowcaseLoadConfig {
  readonly sizeMetres: number;
  readonly segments: number;
  readonly rockCount: number;
  readonly treeCount: number;
  /** Highest ridge above sea level, metres. */
  readonly peakMetres: number;
}

/**
 * The field this configuration is measured against: 4608 m across with 340 m of
 * relief, and the scale the shot list was authored at.
 */
export const SHOWCASE_REFERENCE_METRES = 4608;

/** Relief of the reference field, above sea level. */
export const SHOWCASE_REFERENCE_PEAK_METRES = 340;

/**
 * Proportional world scale.
 *
 * The invariant that makes a knob usable: growing the field grows the mountains
 * and the shot distances by the same factor, so the camera keeps exactly the same
 * relationship to the landscape it had at the reference size. Without it, a 10x
 * field puts every shot in the middle of an empty plain and the fly-through stops
 * being the same thing at two different scales.
 */
export function showcaseWorldScale(config: ShowcaseLoadConfig): number {
  return Math.max(0.1, config.sizeMetres / SHOWCASE_REFERENCE_METRES);
}

/** Relief that keeps the reference field's proportions at this size. */
export function scaledPeakMetres(sizeMetres: number): number {
  return Math.round(SHOWCASE_REFERENCE_PEAK_METRES * Math.max(0.1, sizeMetres / SHOWCASE_REFERENCE_METRES));
}

/** Triangles the terrain mesh alone contributes at a given subdivision count. */
export function terrainTriangleCount(segments: number): number {
  const grid = Math.max(8, Math.floor(segments));
  return grid * grid * 2;
}

/** Metres between terrain vertices — the number that decides whether it is affordable. */
export function metresPerVertex(sizeMetres: number, segments: number): number {
  return sizeMetres / Math.max(1, Math.floor(segments));
}

/**
 * Bytes of GPU-side geometry a configuration will allocate.
 *
 * Counted against `PlaneGeometry`'s real layout: position(3) + normal(3) +
 * uv(2), plus the colour attribute the landscape adds, plus indices that go
 * 32-bit once the grid passes 65 535 vertices. Instance matrices are included
 * because they are per-instance GPU buffers, not free.
 */
export function estimateVertexBytes(config: ShowcaseLoadConfig): number {
  const segments = Math.max(8, Math.floor(config.segments));
  const vertices = (segments + 1) * (segments + 1);
  // position 3 + normal 3 + uv 2 + color 3, float32
  const vertexBytes = vertices * 11 * 4;
  const indexCount = segments * segments * 6;
  const indexBytes = indexCount * (vertices > 65535 ? 4 : 2);
  // One matrix per rock, two per tree (trunk and canopy share a placement but are
  // separate buffers).
  const instanceBytes = (config.rockCount + config.treeCount * 2) * 16 * 4;
  return vertexBytes + indexBytes + instanceBytes;
}

/** Triangle budget: terrain grid, plus 20 per rock and 32 per tree. */
export function estimateTriangleCount(config: ShowcaseLoadConfig): number {
  return terrainTriangleCount(config.segments) + config.rockCount * 20 + config.treeCount * 32;
}

/**
 * Budget for a single configuration.
 *
 * Not a quality setting — a survivability guard. The 49 km rung at the default
 * detail level needs roughly 500 MB of vertex and index data in ONE mesh, which
 * does not politely slow down: it takes the GPU out with it, and the tab goes
 * with it, taking every other rung's results to the grave.
 *
 * So it is checked BEFORE the configuration is applied and the rung is recorded
 * as skipped, with the estimate in the reason. That turns "the sweep crashed"
 * into the finding it actually is — a world that size cannot be one draw call,
 * which is what the terrain chunk pipeline exists to solve.
 */
// 256 MB, not 1 GiB: a 49 km rung estimates ~400 MB, and catching it is the
// whole point (see above). It was bumped to 1 GiB in an unrelated commit and
// reverted — that value let the exact rung this guards against through.
export const MAX_VERTEX_BYTES = 256 * 1024 * 1024;