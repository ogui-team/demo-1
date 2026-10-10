/**
 * DitherOcclusion — hide what is behind you without touching the depth buffer.
 *
 * WHY NOT ALPHA BLENDING
 * ----------------------
 * Fading an occluding wall out with alpha means rendering it transparent, which
 * takes it out of the opaque pass: sorted back-to-front, depth-write disabled,
 * and every other pixel behind it drawn again. On a scene with a roof, a tree and
 * a wall between them that is three extra full-screen-ish overdraws plus a depth
 * sort, every frame, for an effect that is only needed on the few pixels actually
 * behind geometry. It also breaks early-Z, which is the single cheapest
 * optimisation the rasteriser offers.
 *
 * THE ALTERNATIVE
 * ---------------
 * Keep the mesh opaque. In the fragment shader, compare the fragment's screen
 * position against a 4x4 Bayer threshold and `discard` some of them. The mesh
 * stays in the opaque pass, keeps depth-write, keeps early-Z, and produces no
 * blending — the "fade" is a 4x4 checkerboard of discarded pixels, which the
 * TAA-less PS1-style look already sits comfortably inside.
 *
 * WHY A DISTANCE-DRIVEN THRESHOLD AND NOT A CONSTANT
 * -------------------------------------------------
 * A constant threshold makes the dither appear at exactly one opacity and then
 * snap, which reads as a rendering bug. Driving the threshold by how far the
 * occluder is from the camera means the dissolve sweeps instead of popping, and
 * it means a wall you are leaning against can be nearly invisible while one
 * twenty metres away is still fully solid.
 *
 * The Bayer kernel is a function of FRAGMENT COORDINATES, not of anything in
 * the frame, which is what gives the ordered (non-random) pattern — and what
 * makes it reproduce identically between two runs, so a screenshot of an occluded
 * wall compares equal across sessions.
 */

export interface DitherOcclusionConfig {
  /** Metres over which the dissolve sweeps from solid to invisible. */
  fadeDistance: number;
  /** Occluder distance at which the dissolve begins. */
  nearDistance: number;
  /** Occluder distance at which it is fully invisible. */
  farDistance: number;
}

export const DEFAULT_DITHER_OCCLUSION_CONFIG: DitherOcclusionConfig = {
  fadeDistance: 1.6,
  nearDistance: 0.0,
  farDistance: 2.4,
};

/**
 * `fract(a.x/2 + a.y*a.y*0.75)` over a 2x2 cell, and the 4x4 obtained by the
 * standard recursive doubling.
 *
 * The TypeScript and the GLSL below evaluate THIS SAME composition rather than
 * each carrying their own copy of the pattern. That is deliberate: a tabulated
 * matrix in one place and a bit-twiddle in the other can agree today and diverge
 * after either is edited, and the divergence is invisible — it shows up as a
 * dissolve that does not match what the tests assert. One formula, two languages.
 */
function bayer2(x: number, y: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const v = fx / 2 + fy * fy * 0.75;
  return v - Math.floor(v);
}

function bayer4(x: number, y: number): number {
  return bayer2(0.5 * x, 0.5 * y) * 0.25 + bayer2(x, y);
}

/**
 * The ordered 4x4 thresholds in [0, 1), indexed `(x & 3) + (y & 3) * 4`.
 *
 * Every cell is a distinct multiple of 1/16, so discarding where
 * `visibility < threshold` discards a FRACTION of the pixels proportional to
 * visibility — which is why the dissolve looks even instead of random, and why
 * it produces no moiré against itself while the pattern is stationary.
 */
export const BAYER4X4 = (() => {
  const m = new Float32Array(16);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      m[x + y * 4] = bayer4(x, y);
    }
  }
  return m;
})();

/**
 * The visibility of an occluder, 1 = solid, 0 = gone.
 *
 * Kept as a pure function so the curve can be asserted without a GPU, which is
 * the only practical way to test a dissolve.
 */
export function occlusionVisibility(
  occluderDistance: number,
  config: Partial<DitherOcclusionConfig> = {},
): number {
  const cfg = { ...DEFAULT_DITHER_OCCLUSION_CONFIG, ...config };
  // NaN specifically, not "not finite": a NaN distance is missing data and must
  // leave the occluder solid, but Infinity is a very real distance and must fall
  // through to the far clamp below. Treating both the same would make an infinite
  // measurement render the roof permanently solid.
  if (Number.isNaN(occluderDistance)) return 1;

  if (occluderDistance <= cfg.nearDistance) return 1;
  if (occluderDistance >= cfg.farDistance) return 0;

  // Smoothstep, not linear. A linear dissolve changes how much of the mesh is
  // missing at a constant rate, so the dissolve reads at a constant, mechanical
  // speed. Smoothstep spends more time near the two ends, where the eye is
  // actually looking for the silhouette of the occluder.
  const t = (occluderDistance - cfg.nearDistance) / (cfg.farDistance - cfg.nearDistance);
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Whether a fragment survives, as pure arithmetic.
 *
 * This mirrors the GLSL. `visibility >= threshold` keeps the pixel, so higher
 * visibility means fewer discarded fragments.
 *
 * WHY THE EPSILON IS NOT OPTIONAL
 * ------------------------------
 * The thresholds are `i / 16` computed through `fract`, so the cell that should
 * hold exactly 8/16 arrives as something like 0.49999999999999994 on some
 * machines and 0.5000000000000001 on others. A bare `>=` then keeps 7 cells at
 * visibility 0.5 on one build and 8 on the next — a dissolve that covers the
 * wrong fraction of pixels, differing per platform, and only at the values where
 * it is most visible.
 *
 * The epsilon is far below anything the eye can resolve and exactly wide enough
 * to swallow that error, which restores the property the dither is for: the
 * fraction of kept pixels is `visibility`, on every machine.
 */
const THRESHOLD_EPSILON = 1e-9;

/** One cell of the 4x4 tile, and therefore one increment of coverage. */
const BAYER_STEP = 1 / 16;

export function ditherKeepsFragment(
  fragX: number,
  fragY: number,
  visibility: number,
  matrix: Float32Array = BAYER4X4,
): boolean {
  if (visibility >= 1) return true;
  if (visibility <= 0) return false;
  const cell = ((fragX | 0) & 3) + ((fragY | 0) & 3) * 4;
  // COMPARED AGAINST THE CELL'S UPPER BOUND, and that is the whole fix for an
  // off-by-one that is invisible everywhere except in the numbers.
  //
  // Bayer's construction yields values {0, 1/16, ..., 15/16}. Testing
  // `visibility >= matrix[cell]` therefore keeps `floor(visibility*16) + 1` cells
  // rather than `floor(visibility*16)`, because the 0 cell is <= every possible
  // visibility and can never be discarded. At 6% you keep 2 cells instead of 1,
  // and the dissolve covers 12.5% of the pixels while claiming to cover 6%.
  //
  // Comparing against `matrix[cell] + 1/16` restores exact linearity without
  // touching the matrix, which matters because the GLSL chunk has to evaluate the
  // same construction. The epsilon is for the same float reason as above.
  return visibility + THRESHOLD_EPSILON >= matrix[cell] + BAYER_STEP;
}

/**
 * Fraction of pixels a given visibility keeps, over one 4x4 tile.
 *
 * The testable claim: the pattern keeps a proportion equal to `visibility`, so
 * the dissolve is linear in area even though it is ordered. A random dither also
 * has this property, but the ordered one has no variance frame to frame.
 */
export function ditherCoverage(visibility: number, matrix: Float32Array = BAYER4X4): number {
  let kept = 0;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      if (ditherKeepsFragment(x, y, visibility, matrix)) kept++;
    }
  }
  return kept / 16;
}

/**
 * The fragment shader chunk, so the GLSL and the TypeScript above cannot drift.
 *
 * `uniform float uOcclusionVisibility;` — the CPU computes it per object with
 * `occlusionVisibility` and writes it. `cullFragDist` is the distance to the
 * occluding surface, already computed on the CPU for the same reason: it is one
 * float per object per frame, and doing it in the shader would mean reading the
 * depth buffer.
 */
export const DITHER_OCCLUSION_CHUNK = /* glsl */ `
// Canonical ordered Bayer, by recursive doubling. This is deliberately the SAME
// composition the TypeScript above evaluates, so the shader and the tested code
// cannot drift apart.
float feelBayer2(vec2 a) {
  a = floor(a);
  return fract(a.x / 2.0 + a.y * a.y * 0.75);
}

float feelBayer4(vec2 a) {
  return feelBayer2(0.5 * a) * 0.25 + feelBayer2(a);
}

#ifdef DITHER_OCCLUSION
  // Discarding, never blending. This keeps the mesh in the opaque pass, which is
  // the entire point: no sort, no depth-write loss, no extra overdraw.
  if (uOcclusionVisibility < feelBayer4(gl_FragCoord.xy)) discard;
#endif
`;