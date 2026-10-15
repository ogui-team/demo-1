/**
 * TraumaShake — deterministic, trauma-based camera shake.
 *
 * WHY TRAUMA AND NOT RANDOM OFFSETS
 * ---------------------------------
 * The usual screen shake multiplies `Math.random()` into the camera rotation
 * every frame. Two things are wrong with that here: it is unseeded randomness
 * on a simulation path (the determinism rule), and white noise reads as
 * JITTER — a bruised, cheap camera — rather than as WEIGHT. The trauma model
 * fixes both:
 *
 *   - every impact ADDS trauma T in [0,1] (a graze adds a little, a cannon
 *     adds a lot) and trauma decays over time;
 *   - the offset is T² · noise(tick · ω).
 *
 * The square is the whole feel: a light hit (T ≈ 0.2) shakes at 4% strength
 * — a subtle tremble — while a heavy hit (T ≈ 1) lands with the full offset.
 * And because the offset is a deterministic function of (trauma, tick), the
 * same impact on the same frame produces the same shake on every client and
 * in every replay: no `Math.random`, no `Date.now`, nothing unseeded.
 *
 * The noise is a 1-D value hash, not Perlin: one axis of cheap deterministic
 * noise is all a camera needs, and it costs one `Math.imul` per axis per
 * frame — zero allocation, no noise-texture lookup.
 */

/** Trauma decays to ~37% after this many seconds (exponential, not linear:
 *  a linear falloff makes a heavy hit stop abruptly, which reads as a
 *  discontinuity rather than a settling). */
export const TRAUMA_DECAY_PER_SECOND = 1.4;

/** Angular speed of the shake oscillation, in radians per tick. */
export const TRAUMA_SHAKE_FREQUENCY = 26;

/**
 * Damage that saturates the trauma at 1 — a "full" camera knock.
 *
 * Lives with the maths rather than at the damage site because the damage
 * path's job is to say "the player was hit for N"; what N means to a CAMERA
 * is a feel decision, and feel decisions belong to the one module that owns
 * the feel. 50 is a heavy hit in the frontier's damage range: a rifle tap
 * (~12) is a visible tremble, a boss slam saturates.
 */
export const TRAUMA_FULL_HIT_DAMAGE = 50;

/** Maximum yaw offset at full trauma, in radians (~1.26°). */
export const TRAUMA_MAX_YAW_OFFSET = 0.022;

/** Maximum pitch offset at full trauma, in radians (~0.92° — less than yaw,
 *  because vertical camera violence is what induces discomfort). */
export const TRAUMA_MAX_PITCH_OFFSET = 0.016;

export interface TraumaShakeOffset {
  /** Radians to ADD to the camera yaw. */
  yaw: number;
  /** Radians to ADD to the camera pitch. */
  pitch: number;
}

/** Clamp trauma into [0,1]. A non-finite read is 0, never NaN-thrown onward. */
export function clampTrauma(trauma: number): number {
  if (!Number.isFinite(trauma) || trauma <= 0) return 0;
  return Math.min(1, trauma);
}

/**
 * Add trauma from an impact, saturating at 1.
 *
 * Saturating rather than summing past 1: two simultaneous explosions are one
 * maximally violent moment, not a camera that snaps the player's neck. The
 * `amount` is the impact's strength in [0,1] — the caller (the damage path)
 * owns the mapping from damage numbers to strength.
 */
export function addTrauma(current: number, amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return clampTrauma(current);
  return Math.min(1, clampTrauma(current) + amount);
}

/**
 * Decay trauma over `dt` seconds. Exponential, clamped at 0.
 *
 * A negative or non-finite dt decays nothing (a zero-dt frame must not
 * teleport the trauma curve), and the result never goes negative — a
 * negative trauma squared would be positive and the camera would shake
 * "in reverse", which the square in the offset makes indistinguishable from
 * a bug that happens to look plausible.
 */
export function decayTrauma(trauma: number, dt: number): number {
  const clamped = clampTrauma(trauma);
  if (!Number.isFinite(dt) || dt <= 0) return clamped;
  const decayed = clamped * Math.exp(-TRAUMA_DECAY_PER_SECOND * dt);
  // Snap to zero below one part in a million, so a "settled" camera is
  // exactly still instead of holding a denormal wiggle forever.
  return decayed < 1e-6 ? 0 : decayed;
}

/**
 * Deterministic 1-D value noise in [-1, 1] from an integer-ish input.
 *
 * `Math.imul` hashing — no lookup table, no seed, no state. The same input
 * always yields the same output on every machine, which is what lets the
 * shake be identical across clients and replays.
 */
export function hashNoise1D(value: number): number {
  if (!Number.isFinite(value)) return 0;
  let hash = Math.imul(value | 0, 0x27d4eb2d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0xffffffff * 2 - 1;
}

/**
 * The camera offset for a trauma level and a tick.
 *
 * T² · noise: the square is what makes light hits subtle and heavy hits
 * weighty (see the module docblock). Each axis samples the noise at its own
 * phase so yaw and pitch do not move in lockstep — lockstep reads as a single
 * diagonal judder rather than a camera being knocked around.
 */
export function computeTraumaShakeOffset(
  trauma: number,
  tick: number,
  omega: number = TRAUMA_SHAKE_FREQUENCY,
): TraumaShakeOffset {
  const clamped = clampTrauma(trauma);
  if (clamped === 0) return { yaw: 0, pitch: 0 };
  const strength = clamped * clamped;
  const phase = tick * (Number.isFinite(omega) ? omega : TRAUMA_SHAKE_FREQUENCY);
  return {
    yaw: strength * hashNoise1D(Math.round(phase * 1000)) * TRAUMA_MAX_YAW_OFFSET,
    pitch: strength * hashNoise1D(Math.round(phase * 1000) + 0x9e3779b9) * TRAUMA_MAX_PITCH_OFFSET,
  };
}
