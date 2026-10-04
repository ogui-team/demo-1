// File: client/src/2-systems/camera/shots/CinematicShot.ts
//
// GAMEPLAY CINEMATIC SHOTS — THE PART OF THE FLY-THROUGH THAT IS ACTUALLY REUSABLE
// =================================================================================
// The fly-through demo owns the frame: it drives the camera from `onRender()`, uses
// a WALL-CLOCK delta, freezes the simulation, and takes the camera exclusively. A
// gameplay camera wants the exact opposite of all four — the simulation keeps
// running, the player keeps control, and the shot must yield the instant anyone
// presses a key.
//
// So none of that is reused. What IS reusable is the shot MODEL underneath it:
// declarative keyframes, an explicit easing per segment, and deterministic
// sampling. That is this file, and it is deliberately the boring part.
//
// WHY PURE, WHY THREE-FREE, WHY DEPENDENCY-FREE
// --------------------------------------------
// Zero imports. Not "few" — zero. It costs three typed numbers instead of
// `THREE.Vector3`, which is the entire price, and it buys three things worth far
// more:
//
//   · It runs in vitest without a DOM, a camera or a GL context, so the sampling
//     maths — the part with the actual off-by-one risk — is covered by real tests
//     instead of by a console call.
//   · It cannot be tempted to touch the engine. Every temptation this codebase has
//     a name for is in the file that imports things: the floating origin, the
//     projection policy, the frame loop, the state store.
//   · Nothing here decides WHEN it is sampled. The caller owns time. That is the
//     determinism inversion this file exists to make unavoidable: the demo passes
//     wall-clock because it stops the simulation, a dialogue camera must pass game
//     time or it runs at the wrong speed under pause and under
//     `setEngineTimeScale`.
//
// THE ONE NON-TRIVIAL DECISION: PER-CHANNEL BRACKETING
// -----------------------------------------------------
// A keyframe names only the channels it changes. `{ at: 0, fovOffset: -8 }` does
// not say "position is zero" — it says "nothing about position". So sampling is
// done PER CHANNEL, bracketed by the last key at or before `t` that *specifies*
// that channel, and the first key after `t` that specifies it.
//
// The obvious implementation — find the bracketing pair of KEYFRAMES, then lerp
// every channel — produces a camera that SNAPS: a shot that changes only the FOV
// at t=2 resets the position to whatever the neighbouring keyframe happens to say.
// Worse, it snaps to a value nobody authored, which reads as a bug in the shot
// rather than as a bug in the sampler.
//
// Holding per channel also makes partial shots composable, which is what the
// director needs: a dialogue shot can own framing while a separate channel owns
// the roll of a shockwave, and neither has to know about the other.

/** A plain 3-vector. Mirrors `THREE.Vector3`'s shape so the adapter accepts it. */
export interface ShotVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export const ZERO_VEC3: ShotVec3 = { x: 0, y: 0, z: 0 };

/**
 * Easing per SEGMENT, not per shot.
 *
 * A camera move has different needs along its length: leave fast, arrive slow, and
 * never stop dead on a character's face. One curve for the whole shot cannot do
 * that, and a shot that overrides the curve per keyframe needs one curve per
 * keyframe pair, which is the same thing said worse.
 */
export type ShotEase =
  | 'linear'
  | 'easeIn'
  | 'easeOut'
  | 'easeInOut'
  | 'smoothstep';

export type ShotChannelName = 'positionOffset' | 'rotationOffset' | 'fovOffset';

export interface ShotKeyframe {
  /** Seconds from the start of the shot. Sorted ascending on construction. */
  readonly at: number;
  /** Metres, world-space, added to the camera base by `CameraStateAdapter`. */
  readonly positionOffset?: ShotVec3;
  /** Radians: x = pitch, y = yaw, z = roll. Additive in the adapter's YXZ order. */
  readonly rotationOffset?: ShotVec3;
  /** Degrees, added to the base FOV. */
  readonly fovOffset?: number;
  /** Curve from THIS keyframe to the next one that shares a channel. */
  readonly ease?: ShotEase;
}

export interface CinematicShot {
  readonly id: string;
  /** Seconds. A zero-length shot is legal and samples its first keyframe. */
  readonly durationSeconds: number;
  /** Restart at the end instead of finishing. */
  readonly loop: boolean;
  readonly keys: readonly ShotKeyframe[];
}

/** One frame's worth of a shot: every channel, always fully populated. */
export interface ShotSample {
  readonly positionOffset: ShotVec3;
  readonly rotationOffset: ShotVec3;
  readonly fovOffset: number;
}

export function easeFactor(ease: ShotEase | undefined, u: number): number {
  const t = u <= 0 ? 0 : u >= 1 ? 1 : u;
  switch (ease) {
    case 'linear':
    case undefined:
      return t;
    case 'easeIn':
      return t * t;
    case 'easeOut':
      return 1 - (1 - t) * (1 - t);
    case 'easeInOut':
      return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    case 'smoothstep':
      return t * t * (3 - 2 * t);
    default:
      return t;
  }
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function lerpVec3(a: ShotVec3, b: ShotVec3, u: number): ShotVec3 {
  return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), z: lerp(a.z, b.z, u) };
}

/**
 * Sample one channel at `t`, bracketed by the keys that SPECIFY it.
 *
 * `specified` extracts a channel's value or `undefined`, which is what makes
 * "this keyframe says nothing about that channel" representable at all.
 */
function sampleChannel<T>(
  keys: readonly ShotKeyframe[],
  t: number,
  specified: (key: ShotKeyframe) => T | undefined,
  blend: (a: T, b: T, u: number) => T,
  fallback: T,
): T {
  let before: ShotKeyframe | null = null;
  let beforeValue: T | undefined;
  let after: ShotKeyframe | null = null;
  let afterValue: T | undefined;

  for (const key of keys) {
    const value = specified(key);
    if (value === undefined) continue;
    if (key.at <= t) {
      // `<=` rather than `<`: at exactly a keyframe's time that keyframe IS the
      // value. The first version used `<` and made every keyframe land one frame
      // early, which reads as a shot that is slightly ahead of its own timings.
      before = key;
      beforeValue = value;
    } else if (after === null) {
      after = key;
      afterValue = value;
    }
  }

  if (before === null) {
    // Before the first key that mentions this channel. Holding the earliest value
    // is the only reading that does not invent motion nobody authored.
    return afterValue === undefined ? fallback : afterValue;
  }
  if (after === null || beforeValue === undefined || afterValue === undefined) {
    return beforeValue === undefined ? fallback : beforeValue;
  }
  const span = after.at - before.at;
  // Two keys at the same time cannot be interpolated between; taking the later
  // one is the deterministic answer, and it is the one a keyframe list sorted by
  // `at` already implies.
  if (span <= 0) return afterValue;
  const u = easeFactor(before.ease, (t - before.at) / span);
  return blend(beforeValue, afterValue, u);
}

/** The shot's value on every channel at time `t`, before any blending. */
export function sampleShot(shot: CinematicShot, t: number): ShotSample {
  const keys = shot.keys;
  if (keys.length === 0) {
    return { positionOffset: ZERO_VEC3, rotationOffset: ZERO_VEC3, fovOffset: 0 };
  }
  const time = shot.loop ? wrapTime(t, shot.durationSeconds) : t;
  return {
    positionOffset: sampleChannel<ShotVec3>(
      keys,
      time,
      (key) => key.positionOffset,
      lerpVec3,
      ZERO_VEC3,
    ),
    rotationOffset: sampleChannel<ShotVec3>(
      keys,
      time,
      (key) => key.rotationOffset,
      lerpVec3,
      ZERO_VEC3,
    ),
    // `?? 0` rather than a separate fallback: a shot that never mentions FOV
    // contributes nothing, and zero is the additive identity.
    fovOffset: sampleChannel<number>(keys, time, (key) => key.fovOffset, lerp, 0),
  };
}

/** Seconds → position inside a looping shot. Guards a zero or negative duration. */
export function wrapTime(t: number, durationSeconds: number): number {
  if (!(durationSeconds > 0)) return 0;
  const wrapped = t % durationSeconds;
  return wrapped < 0 ? wrapped + durationSeconds : wrapped;
}

/**
 * Cross-fade weight over a shot's own length.
 *
 * A shot that starts at full strength POPS: the camera jumps from wherever the
 * player left it to the shot's first keyframe in one frame, and pops are the
 * single thing that makes a cinematic camera feel cheap. So every shot ramps in,
 * holds, and ramps out — and the ramp is in SHOT time, which means it survives
 * pause and time scaling for free.
 *
 * `blendSeconds` is a total across both ends, so a caller asking for 1 s gets
 * 0.5 s in and 0.5 s out rather than 1 s in and 1 s out.
 */
export function shotWeight(
  t: number,
  durationSeconds: number,
  blendSeconds: number,
): number {
  if (!(blendSeconds > 0)) return 1;
  const edge = Math.min(blendSeconds / 2, durationSeconds / 2);
  if (!(edge > 0)) return 1;
  if (t <= 0) return 0;
  if (t >= durationSeconds) return 0;
  if (t < edge) return easeFactor('smoothstep', t / edge);
  if (t > durationSeconds - edge) {
    return easeFactor('smoothstep', (durationSeconds - t) / edge);
  }
  return 1;
}

/**
 * Multiply a sample by a weight. Used for cross-fading; 0 collapses to neutral.
 *
 * THE SIGNED ZERO IS NOT COSMETIC. `sample * 0` is `0` for positive components and
 * **`-0`** for negative ones (`-8 * 0 === -0`), which is the case that actually
 * occurs: an FOV offset and half a camera roll are negative in every shot anyone
 * writes. `-0` then travels into the adapter's Euler composition, where
 * `Math.atan2(-0, x)` is `-0`, and out into anything comparing with `Object.is` —
 * which is how a neutral sample ends up not equal to zero.
 *
 * So the zeros are normalised here, at the one place a weight is applied.
 */
export function scaleSample(sample: ShotSample, weight: number): ShotSample {
  if (weight === 1) return sample;
  return {
    positionOffset: scaleVec3(sample.positionOffset, weight),
    rotationOffset: scaleVec3(sample.rotationOffset, weight),
    fovOffset: neutraliseZero(sample.fovOffset * weight),
  };
}

function scaleVec3(value: ShotVec3, weight: number): ShotVec3 {
  return {
    x: neutraliseZero(value.x * weight),
    y: neutraliseZero(value.y * weight),
    z: neutraliseZero(value.z * weight),
  };
}

/** `-0` → `0`, everything else untouched. */
function neutraliseZero(value: number): number {
  return value === 0 ? 0 : value;
}