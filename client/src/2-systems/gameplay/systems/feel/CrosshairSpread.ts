/**
 * CrosshairSpread — the reticle as an INSTRUMENT, not a fixed decal.
 *
 * The HUD drew four ticks at a constant 4 px gap. A constant gap says "this
 * weapon is exactly as accurate while sprinting through a doorway as it is
 * standing still", which is the one thing a spread reticle exists to deny.
 *
 * The gap is a function of three real quantities:
 *   - planar speed      (movement bloom — the dominant term)
 *   - weapon recoil     (the fire bloom; `WeaponPresentationSystem.recoil` is
 *                        already a normalised 0..1 impulse that decays per
 *                        weapon, so it is the honest signal and not a second
 *                        opinion about how hard the shot was)
 *   - ADS               (pulls the gap IN; aiming is the reward for standing
 *                        still)
 *
 * Bloom is STATE, not a pure function of this frame's inputs: a footstep-sized
 * movement input should not collapse the reticle the instant the key is
 * released. It decays exponentially (frame-rate independent) toward whatever the
 * current inputs justify.
 *
 * Pure data, no DOM. The HUD applies the resulting pixel gap to elements it
 * owns; nothing here knows what a tick is.
 */

export interface CrosshairSpreadInput {
  /** Planar speed as a 0..1 fraction of `PLAYER_MOVE_SPEED`. */
  readonly planarSpeed01: number;
  /** Weapon recoil impulse, 0..1 (from `WeaponPresentationSystem.getRecoil01`). */
  readonly firing: number;
  /** Aiming down sights. */
  readonly ads: boolean;
  /** Off the ground. */
  readonly airborne: boolean;
  /** Seconds since the previous advance. */
  readonly dt: number;
}

export interface CrosshairSpreadState {
  /** Current bloom in 0..1, carried between frames. */
  bloom: number;
}

export interface CrosshairSpreadConfig {
  /** Gap at rest, in px. 4 reproduces the original fixed reticle exactly. */
  readonly baseGap: number;
  /** Extra gap at full sprint, in px. */
  readonly speedGap: number;
  /** Extra gap at full recoil, in px. */
  readonly fireGap: number;
  /** Extra gap while airborne, in px. */
  readonly airGap: number;
  /** Gap removed while aiming, in px. */
  readonly adsGap: number;
  /** Hard floor and ceiling for the gap, in px. */
  readonly minGap: number;
  readonly maxGap: number;
  /** Bloom decay rate, per second (exponential). */
  readonly bloomDecay: number;
}

export const DEFAULT_CROSSHAIR_SPREAD: CrosshairSpreadConfig = {
  baseGap: 4,
  speedGap: 8,
  fireGap: 6,
  airGap: 3,
  adsGap: 2,
  minGap: 2,
  maxGap: 18,
  bloomDecay: 8,
};

export interface CrosshairSpreadResult {
  /** Distance from the centre to the inner end of a tick, in px. */
  readonly gapPx: number;
  /** Bloom carried into the next frame. */
  readonly bloom: number;
  /**
   * The dynamic cone this gap implies, in radians, to be ADDED to the weapon's
   * authored `spread`. One frame, two consumers, one number: the HUD draws it
   * and the weapon fires it.
   */
  readonly spreadRadians: number;
}

export function createCrosshairSpreadState(): CrosshairSpreadState {
  return { bloom: 0 };
}

/**
 * Pixels of reticle gap per radian of cone, and the conversion itself.
 *
 * THE RETICLE AND THE BULLET MUST AGREE. The gap is what the player sees; the
 * cone is what the weapon does. If the two are computed independently they will
 * drift the first time either is tuned — the player sees a tight reticle and
 * misses, which reads as a broken hitbox rather than a balance change. So the
 * gap is the single source and the cone is derived from it here, at the muzzle.
 *
 * 0.0012 rad/px is the scale that makes the gap mean something at the distances
 * a hitscan weapon is used at: a 4 px bloom is ~0.28°, which is under a metre
 * of deviation at 200 m, and a maxed 14 px bloom is ~1°.
 */
export const CROSSHAIR_GAP_TO_RADIANS = 0.0012;

/** Cone half-angle in radians for a reticle gap in px. */
export function spreadRadiansForGap(gapPx: number): number {
  return Number.isFinite(gapPx) ? Math.max(0, gapPx) * CROSSHAIR_GAP_TO_RADIANS : 0;
}

/**
 * The DYNAMIC part of a weapon's cone, in radians, for the gap a frame produced.
 *
 * `baseGap` is subtracted so the reticle's resting size contributes nothing: a
 * weapon's authored `spread` is its accuracy at rest, and adding the resting gap
 * on top would quietly make every weapon less accurate than its definition says.
 */
export function dynamicSpreadRadiansForGap(gapPx: number): number {
  return spreadRadiansForGap(Math.max(0, gapPx - DEFAULT_CROSSHAIR_SPREAD.baseGap));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function unit(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0;
}

/**
 * Advance the bloom and return this frame's gap.
 *
 * `dt` is clamped to 0.2 s: a tab that was backgrounded for a minute would
 * otherwise integrate a huge step and either flatten the reticle or (with a
 * negative input) drive the state somewhere the next real frame cannot recover
 * from in one tick.
 */
export function advanceCrosshairSpread(
  state: CrosshairSpreadState,
  input: CrosshairSpreadInput,
  config: CrosshairSpreadConfig = DEFAULT_CROSSHAIR_SPREAD,
): CrosshairSpreadResult {
  const dt = Number.isFinite(input.dt) ? clamp(input.dt, 0, 0.2) : 0;

  const firing = unit(input.firing);
  const speed = unit(input.planarSpeed01);

  // Decay toward zero, then take the max with the current impulse. The max, not
  // a sum, is deliberate: recoil is already an impulse that rises and falls, and
  // adding it to a decaying bloom would double-count the same shot.
  const decayed = state.bloom * Math.exp(-config.bloomDecay * dt);
  state.bloom = Math.max(decayed, firing);

  const gap =
    config.baseGap +
    speed * config.speedGap +
    state.bloom * config.fireGap +
    (input.airborne ? config.airGap : 0) -
    (input.ads ? config.adsGap : 0);

  return {
    gapPx: clamp(gap, config.minGap, config.maxGap),
    bloom: state.bloom,
    spreadRadians: dynamicSpreadRadiansForGap(clamp(gap, config.minGap, config.maxGap)),
  };
}