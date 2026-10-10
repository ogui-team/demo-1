// File: client/src/2-systems/render/cinematic/ShowcaseNoise.ts
//
// WHY THIS FILE EXISTS
// --------------------
// The cinematic fly-through generates its own landscape so the tech demo looks
// identical on every machine, every boot, and in every screenshot — the whole
// point of a GPU demo reel is that it is reproducible. That rules out
// `Math.random()`, and it also rules out anything that depends on frame rate,
// wall-clock time, or object iteration order.
//
// So: no imports at all. Not three.js, not the engine globals, not the DOM.
// Every function here is a pure function of its arguments, which is also why
// this is the one file in the cinematic package that can be unit-tested without
// a WebGL context.
//
// DETERMINISM CONTRACT
// -------------------
// Same (x, y, seed) in, same bits out — in this process, in the next one, and in
// a headless test run. The integer hash below uses only `Math.imul` and bitwise
// operators, both of which are exact integer operations in JS (unlike `*` on
// large numbers, which silently loses precision above 2^53). Nothing here reads
// `performance.now()`, `Date.now()`, or any engine time shim.
//
// NOISE SHAPE
// -----------
// Value noise, not Perlin. Perlin's gradient permutation table is a lookup into
// a shuffled array, and "shuffled" is exactly the kind of state that has to be
// deterministic too. A hash of the integer lattice is the same amount of code
// and has no table to get out of sync — and for a landscape seen from 300 m up,
// the slightly blockier character of value noise is invisible under vertex
// colouring while the cost per sample is lower.

/** Clamp helper. Named so the intent reads at the call site. */
export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Linear interpolation. `t` is NOT clamped — callers that need it use `smoothstep`. */
export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/**
 * Quintic smoothstep (Perlin's `6t^5 - 15t^4 + 10t^3`).
 *
 * Quintic rather than cubic because the second derivative is continuous at the
 * edges: a cubic smoothstep has a curvature discontinuity at `t = 0` and
 * `t = 1`, and on a heightfield that shows up as a faint grid of shading
 * discontinuities running along the lattice — visible as crosshatch banding
 * once the terrain is vertex-coloured and lit from a low sun.
 */
export function smoothQuintic(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** Smoothstep between two edges. Returns 0 below `edge0`, 1 above `edge1`. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  return smoothQuintic((x - edge0) / (edge1 - edge0));
}

/**
 * Integer lattice hash → `[0, 1)`.
 *
 * Two decorrelated rounds of a bit-mixing integer hash. The first round alone
 * (`h ^ (h >>> 13)`) is enough to look random to the eye but has visible axis
 * alignment in the output; the `Math.imul` multiply-and-shift round is what
 * breaks the correlation between neighbouring lattice cells, which is the one
 * artefact that actually reads as "computer-generated" on a landscape.
 *
 * Coordinates are floored to integers INSIDE this function so callers can pass
 * continuous domain coordinates directly.
 */
export function hash2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const is = Math.floor(seed);
  // Three large odd-ish primes multiplied into one int32. `|0` keeps the result
  // inside int32 range; the subsequent `>>>` makes it an unsigned 32-bit value.
  let h = (ix * 374761393 + iy * 668265263 + is * 1442695041) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177) | 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/**
 * Value noise in `[0, 1]`.
 *
 * Bilinear interpolation of four lattice hashes with a quintic fade on both
 * axes. `fade` on the diagonal is unnecessary here (unlike Perlin's gradient
 * noise, where the fade function must be applied along the gradient too) — the
 * interpolation weights only depend on the fractional part of each axis.
 */
export function valueNoise2D(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smoothQuintic(x - x0);
  const ty = smoothQuintic(y - y0);

  const v00 = hash2D(x0, y0, seed);
  const v10 = hash2D(x0 + 1, y0, seed);
  const v01 = hash2D(x0, y0 + 1, seed);
  const v11 = hash2D(x0 + 1, y0 + 1, seed);

  const top = lerp(v00, v10, tx);
  const bottom = lerp(v01, v11, tx);
  return lerp(top, bottom, ty);
}

/**
 * Fractal Brownian motion in `[0, 1]`.
 *
 * Each octave is normalised by the sum of its amplitude, so the result stays in
 * `[0, 1]` regardless of how many octaves are requested — which matters because
 * the landscape builder rescales the field against a measured min/max and must
 * not have that range move when the octave count is tuned.
 */
export function fbm2D(
  x: number,
  y: number,
  seed: number,
  octaves = 4,
  lacunarity = 2.0,
  gain = 0.5,
): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let normaliser = 0;

  for (let octave = 0; octave < octaves; octave += 1) {
    sum += valueNoise2D(x * frequency, y * frequency, seed + octave * 1013) * amplitude;
    normaliser += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  return normaliser > 0 ? sum / normaliser : 0;
}

/**
 * Ridged fractal noise in `[0, 1]`.
 *
 * The mountain-maker: each octave is folded (`1 - |2n - 1|`) so the ridges land
 * on the ZERO crossings of the noise rather than its peaks, and weighted by the
 * previous octave so detail only accumulates near an existing ridge instead of
 * speckling the valleys. Without that weighting the result is a uniform
 * crumple; with it, it reads as a drainage network.
 *
 * The final `1 - n` inverts the fold so the returned value is high ON the ridge
 * crests, which is what the landscape's snow-line and rock colouring expect.
 */
export function ridgedFbm2D(
  x: number,
  y: number,
  seed: number,
  octaves = 5,
  lacunarity = 2.0,
  gain = 0.5,
): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let normaliser = 0;
  let previous = 1;

  for (let octave = 0; octave < octaves; octave += 1) {
    const raw = valueNoise2D(x * frequency, y * frequency, seed + octave * 1619);
    const folded = 1 - Math.abs(raw * 2 - 1);
    const weighted = folded * folded * previous;
    previous = clamp(weighted, 0, 1);
    sum += weighted * amplitude;
    normaliser += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  if (normaliser <= 0) return 0;
  return clamp(1 - sum / normaliser, 0, 1);
}

/**
 * A seeded `() => number` in `[0, 1)`.
 *
 * A 32-bit LCG (the "Numerical Recipes" constants). Deliberately not
 * `Math.random`: instance and rock placement must be reproducible, or the same
 * seed would produce a different landscape on every boot and every screenshot
 * would be its own tech demo.
 *
 * Uses the top 24 bits only. The low bits of an LCG have very short periods —
 * taking `h & 0xffffff` instead of the full 32 bits is what stops visibly
 * repeating diagonal patterns in anything placed on a jittered grid.
 */
export function createSeededRandom(seed: number): () => number {
  let state = (Math.floor(seed) | 0) || 0x2f6e2b1;
  return function next(): number {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return ((state >>> 8) & 0xffffff) / 0x1000000;
  };
}