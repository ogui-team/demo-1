/**
 * StarfieldStability.selftest â€” a TypeScript mirror of the starfield arithmetic in
 * `AtmosphericSkyShader.ts`, plus the cases that pin it.
 *
 * WHY A MIRROR
 * ------------
 * GLSL cannot be unit-tested without a GPU, and the bug this file exists to
 * prevent was invisible for exactly that reason: the old starfield hashed
 * `dir * cellSize` into cells with one jittered point per cell, and the jitter
 * range `[0.1, 0.9]` let a star sit 0.1 of a cell from a cell FACE. Sweeping the
 * camera crossed that face and the star â€” at roughly a third of full brightness,
 * in the middle of the field â€” simply stopped being drawn. Nothing errored,
 * nothing warned, and the sky read as "sparkly".
 *
 * The fix is containment (see the docblock in `AtmosphericSkyShader.ts`): each
 * star's falloff has a finite support radius R and its centre is hashed into
 * [R, 1-R] on every axis, so the whole disc is inside the cell and the profile is
 * exactly zero at every face. Crossing a face moves from "old cell contributes 0"
 * to "new cell contributes 0", which is continuous.
 *
 * This module mirrors that arithmetic in plain numbers so the invariant can be
 * asserted without a GPU, and it ALSO carries the legacy (buggy) variant so the
 * face case can compare the two. A test that only ever exercises the fixed code
 * passes just as happily on a reverted shader; the comparison is what makes it
 * discriminating.
 *
 * The mirror is intentionally line-for-line with the GLSL: same hash offsets,
 * same `mix` order, same clamps. If the shader is refactored, this file must move
 * with it â€” and `StarfieldStability.test.ts` reads the shader source to check the
 * tier constants and the containment expression still match, so a shader that
 * drifts from its mirror fails loudly rather than silently.
 */

/** GLSL `fract`. */
function fract(value: number): number {
  return value - Math.floor(value);
}

/**
 * GLSL `hash13`, line for line:
 *
 *   p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
 *   p *= 17.0;
 *   return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
 */
export function hash13(x: number, y: number, z: number): number {
  const px = fract(x * 0.3183099 + 0.1) * 17;
  const py = fract(y * 0.3183099 + 0.2) * 17;
  const pz = fract(z * 0.3183099 + 0.3) * 17;
  return fract(px * py * pz * (px + py + pz));
}

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/** GLSL `mix(a, b, t)`. */
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** RGB triple â€” the shader's `vec3` return, flattened. */
export type Rgb = readonly [number, number, number];

const BLACK: Rgb = [0, 0, 0];

export interface StarTierParams {
  readonly cellSize: number;
  /** Fraction of cells that hold a star at this tier. */
  readonly chance: number;
  readonly radiusMin: number;
  readonly radiusMax: number;
  readonly tierBrightness: number;
  readonly label: string;
}

/**
 * The four magnitude tiers, in the same order the shader draws them. The shader
 * calls `starTier` with these literals; the test scans the shader source for
 * them so a tier retuned on one side only is a failure, not a surprise.
 */
export const STAR_TIERS: readonly StarTierParams[] = [
  { label: 'bright', cellSize: 360, chance: 0.006, radiusMin: 0.12, radiusMax: 0.26, tierBrightness: 1.0 },
  { label: 'medium', cellSize: 280, chance: 0.02, radiusMin: 0.07, radiusMax: 0.16, tierBrightness: 0.62 },
  { label: 'fine', cellSize: 200, chance: 0.02, radiusMin: 0.05, radiusMax: 0.12, tierBrightness: 0.42 },
  { label: 'dust', cellSize: 140, chance: 0.018, radiusMin: 0.035, radiusMax: 0.09, tierBrightness: 0.3 },
];

/** Spectral star colour, mirroring the shader's `starColor`. */
export function starColor(t: number): Rgb {
  const seg = (a: readonly number[], b: readonly number[], k: number): Rgb => [
    mix(a[0], b[0], k),
    mix(a[1], b[1], k),
    mix(a[2], b[2], k),
  ];
  if (t < 0.33) return seg([0.62, 0.72, 1.0], [1.0, 0.98, 0.95], t / 0.33);
  if (t < 0.66) return seg([1.0, 0.98, 0.95], [1.0, 0.82, 0.58], (t - 0.33) / 0.33);
  return seg([1.0, 0.82, 0.58], [1.0, 0.62, 0.48], (t - 0.66) / 0.34);
}

/** Luminance-ish magnitude of a contribution, for the comparisons below. */
export function brightness(c: Rgb): number {
  return (c[0] + c[1] + c[2]) / 3;
}

/**
 * The star a cell holds at this tier, or null when the cell is empty.
 *
 * Exposed because the invariant is a statement about the STAR (its disc against
 * its cell), not about the view direction â€” so the cases below can place the
 * sample point wherever they like, including exactly on a cell face.
/** A star resolved from a cell: centre, support radius and sample-independent gain. */
interface StarLite {
  readonly cell: readonly [number, number, number];
  /**
   * Centre in CELL-GLOBAL coordinates — `cell + local`, matching the shader's
   * `cell + mix(radius, 1 - radius, jitter)`.
   */
  readonly center: readonly [number, number, number];
  /** Support radius of this star's falloff, in cell units. */
  readonly radius: number;
  /** Magnitude — the sample-independent, TIME-INDEPENDENT part of the gain. */
  readonly magnitude: number;
  /** Magnitude x twinkle — everything about the star that does not depend on the sample point. */
  readonly gain: number;
}

function distanceTo(g: readonly [number, number, number], center: readonly [number, number, number]): number {
  const dx = g[0] - center[0];
  const dy = g[1] - center[1];
  const dz = g[2] - center[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * The FIXED star this cell holds, or null when the cell is empty at this tier.
 *
 * CONTAINMENT: the centre is hashed into [radius, 1 - radius] on every axis, so
 * the disc of radius `radius` around it lies strictly inside the cell.
 */
export function containedCellStar(
  cell: readonly [number, number, number],
  tier: StarTierParams,
  timeSeconds: number,
  pixelArc: number,
  timePhase = 0,
): StarLite | null {
  const [cx, cy, cz] = cell;
  const cellHash = hash13(cx + 3.7, cy + 3.7, cz + 3.7);
  if (cellHash >= tier.chance) return null;

  const radiusBase = mix(tier.radiusMin, tier.radiusMax, hash13(cx + 29.7, cy + 29.7, cz + 29.7));
  const radius = clamp(Math.max(radiusBase, pixelArc * tier.cellSize), 0.02, 0.45);

  // `cell +` is load-bearing: the centre lives in cell-global space so it can be
  // subtracted from the global sample point. A local-only centre — the shader bug
  // this mirror exists to catch — puts every star beyond its own radius.
  const center: [number, number, number] = [
    cx + mix(radius, 1 - radius, hash13(cx + 11.3, cy + 11.3, cz + 11.3)),
    cy + mix(radius, 1 - radius, hash13(cx + 17.9, cy + 17.9, cz + 17.9)),
    cz + mix(radius, 1 - radius, hash13(cx + 23.1, cy + 23.1, cz + 23.1)),
  ];

  const phase = hash13(cx + 41.3, cy + 41.3, cz + 41.3) * Math.PI * 2;
  const rate = 0.6 + 1.6 * hash13(cx + 43.9, cy + 43.9, cz + 43.9);
  const twinkle = 0.86 + 0.14 * Math.sin((timeSeconds + timePhase) * rate + phase);
  const magnitude = mix(0.35, 1.0, hash13(cx + 37.1, cy + 37.1, cz + 37.1)) * tier.tierBrightness;
  return { cell, center, radius, magnitude, gain: magnitude * twinkle };
}

/**
 * The LEGACY star this cell holds — the bug. One jittered point per cell with the
 * centre anywhere in [0.1, 0.9] and a fixed 0.16 radius, so a star can sit 0.1 of
 * a cell from a face and still be lit there.
 */
export function legacyCellStar(cell: readonly [number, number, number], tier: StarTierParams): StarLite | null {
  const [cx, cy, cz] = cell;
  const cellHash = hash13(cx + 3.7, cy + 3.7, cz + 3.7);
  if (cellHash > tier.chance) return null;
  const center: [number, number, number] = [
    cx + 0.5 + (hash13(cx + 5.1, cy + 5.1, cz + 5.1) - 0.5) * 0.8,
    cy + 0.5 + (hash13(cx + 9.9, cy + 9.9, cz + 9.9) - 0.5) * 0.8,
    cz + 0.5 + (hash13(cx + 37.3, cy + 37.3, cz + 37.3) - 0.5) * 0.8,
  ];
  const magnitude = 0.25 + 0.75 * fract(cellHash * 91.7);
  return { cell, center, radius: 0.16, magnitude, gain: magnitude };
}

/** The fixed profile: quadratic core plus a softer skirt, both zero at `radius`. */
export function containedProfile(star: StarLite, g: readonly [number, number, number]): number {
  const d = distanceTo(g, star.center);
  const t = clamp(1 - d / star.radius, 0, 1);
  return t * t + t * t * t * 0.4;
}

/** The legacy profile: a hard `smoothstep` edge that stops at `radius`. */
export function legacyProfile(star: StarLite, g: readonly [number, number, number]): number {
  const d = distanceTo(g, star.center);
  if (d >= star.radius) return 0;
  const k = d / star.radius;
  return 1 - k * k * (3 - 2 * k);
}

/** Spectral colour of a star, from its cell (both variants share the hash). */
function cellColor(cell: readonly [number, number, number]): Rgb {
  return starColor(hash13(cell[0] + 47.1, cell[1] + 47.1, cell[2] + 47.1));
}

/**
 * The FIXED star tier, evaluated at an explicit point in CELL SPACE.
 *
 * This is the same arithmetic as the shader's `starTier`, with `dir * cellSize`
 * already applied — the split exists so a test can put the sample point exactly
 * on a cell face, which a normalised direction cannot do.
 */
export function starTierAtCellPoint(
  g: readonly [number, number, number],
  tier: StarTierParams,
  timeSeconds: number,
  pixelArc: number,
  timePhase = 0,
): { star: StarLite | null; value: Rgb } {
  const cell: [number, number, number] = [Math.floor(g[0]), Math.floor(g[1]), Math.floor(g[2])];
  const star = containedCellStar(cell, tier, timeSeconds, pixelArc, timePhase);
  if (star === null) return { star: null, value: BLACK };
  const color = cellColor(cell);
  const gain = containedProfile(star, g) * star.gain;
  return { star, value: [color[0] * gain, color[1] * gain, color[2] * gain] };
}

/**
 * The LEGACY star tier at an explicit point in cell space — the bug, kept so the
 * face case can compare against it.
 */
export function legacyStarTierAtCellPoint(
  g: readonly [number, number, number],
  tier: StarTierParams,
): { star: StarLite | null; value: Rgb } {
  const cell: [number, number, number] = [Math.floor(g[0]), Math.floor(g[1]), Math.floor(g[2])];
  const star = legacyCellStar(cell, tier);
  if (star === null) return { star: null, value: BLACK };
  const color = cellColor(cell);
  const gain = legacyProfile(star, g) * star.gain;
  return { star, value: [color[0] * gain, color[1] * gain, color[2] * gain] };
}
/**
 * The FIXED star tier from a view DIRECTION, exactly as the shader calls it.
 * `dir` is normalised first, because the shader's `vDir` is.
 */
export function starTier(
  dir: readonly [number, number, number],
  tier: StarTierParams,
  timeSeconds: number,
  pixelArc: number,
  timePhase = 0,
): { star: StarLite | null; value: Rgb } {
  const len = Math.sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]);
  const unit: [number, number, number] = len > 1e-12 ? [dir[0] / len, dir[1] / len, dir[2] / len] : [0, 1, 0];
  return starTierAtCellPoint(
    [unit[0] * tier.cellSize, unit[1] * tier.cellSize, unit[2] * tier.cellSize],
    tier,
    timeSeconds,
    pixelArc,
    timePhase,
  );
}

/** Sum of the four tiers — the shader's `renderStars`. */
export function renderStarsMirror(
  dir: readonly [number, number, number],
  timeSeconds: number,
  pixelArc: number,
): Rgb {
  let r = 0;
  let g = 0;
  let b = 0;
  for (const tier of STAR_TIERS) {
    const c = starTier(dir, tier, timeSeconds, pixelArc).value;
    r += c[0];
    g += c[1];
    b += c[2];
  }
  return [r, g, b];
}

export interface StarfieldSelfTestCase {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

/**
 * The self-test. Returns cases rather than throwing, so a failure is a named
 * failing case (and so a future boot-path hook can print it) instead of a stack
 * trace. Run under vitest by `test/client/engine/render/sky/StarfieldStability.test.ts`.
 */
export function runStarfieldSelfTest(): { cases: StarfieldSelfTestCase[] } {
  const cases: StarfieldSelfTestCase[] = [];
  const add = (name: string, passed: boolean, detail: string): void => {
    cases.push({ name, passed, detail });
  };

  // Deterministic pseudo-random walk. No Math.random: the selftest must not
  // depend on an unseeded source, and a flaky guard is a deleted guard.
  let seed = 0x2f6e2b1;
  const next = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  /** Collect `perTier` populated cells for every tier. */
  const sampleCells = (
    perTier: number,
  ): Array<{ tier: StarTierParams; cell: [number, number, number] }> => {
    const found: Array<{ tier: StarTierParams; cell: [number, number, number] }> = [];
    for (const tier of STAR_TIERS) {
      let taken = 0;
      let guard = 0;
      while (taken < perTier && guard < 200000) {
        guard += 1;
        const cell: [number, number, number] = [
          Math.floor(next() * 400) - 200,
          Math.floor(next() * 400) - 200,
          Math.floor(next() * 400) - 200,
        ];
        if (containedCellStar(cell, tier, 7.5, 0.001, 0) === null) continue;
        found.push({ tier, cell });
        taken += 1;
      }
    }
    return found;
  };

  /** The point on a cell face closest to `centre`: the worst case for a pop. */
  const facePoint = (
    cell: readonly [number, number, number],
    centre: readonly [number, number, number],
    axis: 0 | 1 | 2,
    side: 0 | 1,
  ): [number, number, number] => {
    const point: [number, number, number] = [centre[0], centre[1], centre[2]];
    point[axis] = cell[axis] + side;
    return point;
  };

  /**
   * A random unit direction from the seeded walk. Used by the cases below so
   * they cover the sphere instead of a handful of trig patterns that keep
   * resolving to the same cells (a sample of 22 stars cannot assert anything
   * about 43,000 of them).
   */
  const nextDirection = (): [number, number, number] => {
    const x = next() * 2 - 1;
    const y = next() * 2 - 1;
    const z = next() * 2 - 1;
    const len = Math.sqrt(x * x + y * y + z * z);
    return len > 1e-9 ? [x / len, y / len, z / len] : [0, 1, 0];
  };

  // -- 1. Containment: a star's whole disc is inside its own cell ------------
  {
    const cells = sampleCells(150);
    let violations = 0;
    let worstMargin = Number.POSITIVE_INFINITY;
    let counted = 0;
    for (const { tier, cell } of cells) {
      const star = containedCellStar(cell, tier, 7.5, 0.001, 0);
      if (star === null) continue;
      counted += 1;
      // The centre is cell-GLOBAL, so containment is a statement about the
      // LOCAL coordinates: centre - cell must sit in [radius, 1 - radius].
      const margin = Math.min(
        star.center[0] - cell[0] - star.radius,
        star.center[1] - cell[1] - star.radius,
        star.center[2] - cell[2] - star.radius,
        cell[0] + 1 - star.radius - star.center[0],
        cell[1] + 1 - star.radius - star.center[1],
        cell[2] + 1 - star.radius - star.center[2],
      );
      worstMargin = Math.min(worstMargin, margin);
      // Both failure modes: a centre outside [R, 1-R], and a radius so large the
      // containment range inverts.
      if (margin < -1e-9) violations += 1;
      if (star.radius > 0.45) violations += 1;
    }
    add(
      'containment: every star disc lies strictly inside its hash cell',
      counted > 400 && violations === 0,
      `${counted} stars sampled, ${violations} violations, worst margin ${worstMargin.toFixed(6)} (must be >= 0), no radius above 0.45`,
    );
  }

  // -- 2. THE POP: zero on every cell face, and the legacy scheme was not ----
  {
    const cells = sampleCells(120);
    let fixedWorst = 0;
    let legacyWorst = 0;
    let faces = 0;
    let litLegacyFaces = 0;
    for (const { tier, cell } of cells) {
      const fixed = containedCellStar(cell, tier, 7.5, 0.001, 0);
      const legacy = legacyCellStar(cell, tier);
      if (fixed === null) continue;
      for (const axis of [0, 1, 2] as const) {
        for (const side of [0, 1] as const) {
          faces += 1;
          const fixedPoint = facePoint(cell, fixed.center, axis, side);
          fixedWorst = Math.max(fixedWorst, containedProfile(fixed, fixedPoint));
          if (legacy !== null) {
            const legacyPoint = facePoint(cell, legacy.center, axis, side);
            const lit = legacyProfile(legacy, legacyPoint);
            legacyWorst = Math.max(legacyWorst, lit);
            if (lit > 0.1) litLegacyFaces += 1;
          }
        }
      }
    }
    add(
      'pop: a star contributes EXACTLY zero on its own cell faces (the fix)',
      faces > 200 && fixedWorst === 0,
      `worst fixed-scheme profile on a face ${fixedWorst.toFixed(12)} over ${faces} faces — must be exactly 0, because the disc is contained`,
    );
    add(
      'pop: the legacy jitter range lit a star on its own cell face (the bug)',
      legacyWorst > 0.1 && litLegacyFaces > 10,
      `worst legacy-scheme profile on a face ${legacyWorst.toFixed(6)}, ${litLegacyFaces} faces brighter than 0.1 — a visible star at the moment the camera swept the face away`,
    );
  }

  // -- 3. Continuity: one step inside a face is still effectively invisible --
  {
    const cells = sampleCells(80);
    let worst = 0;
    let samples = 0;
    for (const { tier, cell } of cells) {
      const star = containedCellStar(cell, tier, 7.5, 0.001, 0);
      if (star === null) continue;
      for (const axis of [0, 1, 2] as const) {
        for (const side of [0, 1] as const) {
          const point = facePoint(cell, star.center, axis, side);
          point[axis] += side === 0 ? 1e-6 : -1e-6;
          samples += 1;
          worst = Math.max(worst, containedProfile(star, point));
        }
      }
    }
    // The star is at least `radius` from the face, so one 1e-6 step inside it is
    // at least `radius - 1e-6` away from the centre: the profile is 1e-6/radius
    // at most. The sweep therefore passes through zero, so nothing can pop.
    add(
      'continuity: just inside a face the star is still effectively invisible',
      samples > 200 && worst < 1e-4,
      `worst fixed-scheme profile one step (1e-6 cell units) inside a face ${worst.toFixed(12)} over ${samples} faces`,
    );
  }

  // -- 4. The sweep: what the camera sees one step before a cell face -------
  //
  // The measurement that matters for the pop is the brightness IMMEDIATELY BEFORE
  // the sample point crosses a face: whatever is lit there is what vanishes. The
  // point is aligned with the STAR in the other two axes, because that is the
  // worst case — a sample that misses the star in y and z says nothing.
  {
    const STEP = 0.004;                    // cell units before the face
    const LINES = 90;                      // X-axis lines per tier
    const LENGTH = 4000;                   // cell units per line
    let fixedWorst = 0;
    let legacyWorst = 0;
    let checked = 0;
    let legacyChecked = 0;
    let legacyBright = 0;
    for (const tier of STAR_TIERS) {
      const minRadius = Math.max(tier.radiusMin, 0.001 * tier.cellSize);
      // Precondition: the step must stay below the support radius, or this could
      // "pop" by undersampling rather than by the containment bug.
      if (STEP >= minRadius) {
        add(`sweep(${tier.label}): step is finer than the support radius`, false, `step ${STEP} >= radius ${minRadius}`);
        continue;
      }
      for (let line = 0; line < LINES; line += 1) {
        const y = 0.07 + ((line * 37) % 89) / 100;
        const z = 0.05 + ((line * 53) % 97) / 100;
        const x0 = (line * 197) % 5000;
        for (let s = 0; s < LENGTH; s += 1) {
          const x = x0 + s;
          const cell: [number, number, number] = [Math.floor(x), Math.floor(y), Math.floor(z)];
          const fixedStar = containedCellStar(cell, tier, 7.5, 0.001, 0);
          if (fixedStar !== null) {
            const before: [number, number, number] = [cell[0] + 1 - STEP, fixedStar.center[1], fixedStar.center[2]];
            fixedWorst = Math.max(fixedWorst, containedProfile(fixedStar, before) * fixedStar.gain);
            checked += 1;
          }
          const legacyStar = legacyCellStar(cell, tier);
          if (legacyStar !== null) {
            const before: [number, number, number] = [cell[0] + 1 - STEP, legacyStar.center[1], legacyStar.center[2]];
            const lit = legacyProfile(legacyStar, before) * legacyStar.gain;
            legacyWorst = Math.max(legacyWorst, lit);
            legacyChecked += 1;
            if (lit > 0.1) legacyBright += 1;
          }
        }
      }
    }
    add(
      'sweep: one step before a cell face the star is gone (the fix)',
      checked > 1000 && fixedWorst < 0.01,
      `worst fixed-scheme brightness ${STEP} cell units before a face ${fixedWorst.toFixed(9)} over ${checked} crossings — the profile is 0 at the face, so the sweep cannot cross a lit star`,
    );
    add(
      'sweep: the legacy scheme still lit a star one step before the face (the bug)',
      legacyBright > 10,
      `worst legacy-scheme brightness before a face ${legacyWorst.toFixed(6)}, ${legacyBright} of ${legacyChecked} crossings brighter than 0.1 - that is the pop the camera saw`,
    );
  }

  // -- 5. Twinkle: bounded amplitude, and the only time-dependent term ------
  {
    let minTwinkle = Number.POSITIVE_INFINITY;
    let maxTwinkle = 0;
    let lit = 0;
    // Divide the twinkle OUT of the gain by comparing against the star's own
    // time-independent magnitude: gain / magnitude IS the twinkle factor, so this
    // measures the twinkle directly. A ratio of two twinkles would be bounded by
    // 1 / 0.72 = 1.39 and would have made this case meaningless.
    for (const tier of STAR_TIERS) {
      for (let i = 0; i < 2500; i += 1) {
        const dir = nextDirection();
        const cell: [number, number, number] = [
          Math.floor(dir[0] * tier.cellSize),
          Math.floor(dir[1] * tier.cellSize),
          Math.floor(dir[2] * tier.cellSize),
        ];
        const star = containedCellStar(cell, tier, 41.7, 0.001, 0);
        if (star === null || star.magnitude <= 0) continue;
        lit += 1;
        const twinkle = star.gain / star.magnitude;
        minTwinkle = Math.min(minTwinkle, twinkle);
        maxTwinkle = Math.max(maxTwinkle, twinkle);
      }
    }
    add(
      'twinkle: amplitude is bounded, so a star never blinks out',
      lit > 100 && minTwinkle >= 0.72 && maxTwinkle <= 1.0,
      `${lit} stars measured, twinkle factor within [${minTwinkle.toFixed(4)}, ${maxTwinkle.toFixed(4)}] (expected within [0.72, 1.0] - a twinkle that reaches zero is a pop with a period)`,
    );
  }

  // -- 6. World-fixed: magnitude, centre and radius do not depend on time ----
  {
    let worst = 0;
    let samples = 0;
    for (const tier of STAR_TIERS) {
      for (let i = 0; i < 2500; i += 1) {
        const dir = nextDirection();
        const cell: [number, number, number] = [
          Math.floor(dir[0] * tier.cellSize),
          Math.floor(dir[1] * tier.cellSize),
          Math.floor(dir[2] * tier.cellSize),
        ];
        const a = containedCellStar(cell, tier, 3.0, 0.001, 0);
        const b = containedCellStar(cell, tier, 999.0, 0.001, 0);
        if (a === null || b === null) continue;
        samples += 1;
        // Magnitude, centre and radius are all pure functions of the CELL: no time
        // term can reach a star's base direction or its size. Only the twinkle
        // above is allowed to depend on time.
        worst = Math.max(
          worst,
          Math.abs(a.magnitude - b.magnitude),
          Math.abs(a.center[0] - b.center[0]),
          Math.abs(a.center[1] - b.center[1]),
          Math.abs(a.center[2] - b.center[2]),
          Math.abs(a.radius - b.radius),
        );
      }
    }
    add(
      'world-fixed: magnitude, centre and radius do not depend on time',
      samples > 100 && worst === 0,
      `${samples} stars compared at two times, worst difference ${worst.toFixed(15)} - the base direction cannot jitter with time`,
    );
  }

  return { cases };
}
