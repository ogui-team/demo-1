/**
 * LEAN BANK — rotational inertia, read as body roll.
 *
 * THE PROBLEM
 * -----------
 * A character that changes direction instantly reads as cardboard. Not because
 * the turn is wrong — the yaw is exactly right, and the footwork is exactly right
 * — but because nothing about the BODY participates in the turn. A real body
 * carrying momentum into a corner keeps going straight for a moment and has to be
 * held back, and that is a rotation about its own forward axis. Without it, a
 * character is a billboard on a stick that pivots at the ankle.
 *
 * WHY A SPRING AND NOT THE ANGULAR VELOCITY DIRECTLY
 * -------------------------------------------------
 * `roll = clamp(ω · gain, ±8°)` alone is a step response: the roll appears at full
 * value on the frame the turn starts and vanishes on the frame it stops, which is
 * a twitch, not inertia. A critically damped spring gives the roll a real time
 * constant, so the body eases into the lean and settles out of it.
 *
 * CRITICAL damping specifically, and the reason is in `SpringDamper`: underdamped
 * overshoots past the lean and rocks back, and a body that rocks after stopping is
 * worse than a body that never leaned. This file does not take a raw damping
 * coefficient and call it "critical" — see the correction note there.
 *
 * SIGN
 * ----
 * The roll is applied about the body's LOCAL forward axis, so which sign means
 * "leaning into the turn" depends on whether the mesh faces +Z or -Z — a property
 * of the model, not of this math. `invertSign` exists for exactly that, and
 * defaults to false. Getting it visibly wrong is a one-boolean fix, which is why
 * it is a setting rather than a convention buried in a minus sign.
 *
 * NOT AUTHORITATIVE
 * -----------------
 * This produces a PRESENTATION roll. It must never reach the entity's rotation:
 * the authoritative yaw is what interaction, combat and network prediction read,
 * and an actor whose gameplay rotation is tilted eight degrees aims its attacks
 * at a point it is not standing on.
 */

import { stepSpring1, CRITICAL } from './SpringDamper';

/**
 * Maximum roll, radians. The spec's eight degrees.
 *
 * Eight is not a decorative choice. At ten the feet visibly leave the ground on
 * a mesh with any width to it, and past twelve an actor reads as falling over
 * rather than leaning.
 */
export const MAX_LEAN_RADIANS = (8 * Math.PI) / 180;

/**
 * Seconds of bank per rad/s of yaw rate.
 *
 * Sized against a real turn: a mob covering 45° in 0.35 s is at 4.5 rad/s, which
 * lands at the ceiling. So is a hard sprint pivot, and is not — a slow walk around
 * a corner, which should barely lean at all. That is the intent: the effect is for
 * the direction CHANGES, and a constant lean would just be a permanent tilt.
 */
const DEFAULT_YAW_GAIN = (MAX_LEAN_RADIANS * 2) / 4.5;

/**
 * Spring frequency, rad/s.
 *
 * About 12 Hz of settling, which is fast enough that the lean reads as part of the
 * turn rather than as a delayed follow-up, and slow enough that it is visible as a
 * ramp. Faster than this and the roll arrives before the turn does.
 */
const DEFAULT_OMEGA = 12;

/** A yaw change larger than this is a teleport or a spawn, not a turn. */
const MAX_YAW_STEP = Math.PI / 2;

export interface LeanBankConfig {
  maxLeanRadians?: number;
  yawGain?: number;
  omega?: number;
  zeta?: number;
  /** Flip the roll sign for meshes that face -Z. */
  invertSign?: boolean;
}

interface LeanState {
  yaw: number;
  bank: number;
  bankVelocity: number;
}

export class LeanBank {
  private readonly states = new Map<string, LeanState>();
  private readonly maxLean: number;
  private readonly yawGain: number;
  private readonly omega: number;
  private readonly zeta: number;
  private readonly sign: number;
  private readonly scratch = { x: 0, v: 0 };

  constructor(config: LeanBankConfig = {}) {
    this.maxLean = config.maxLeanRadians ?? MAX_LEAN_RADIANS;
    this.yawGain = config.yawGain ?? DEFAULT_YAW_GAIN;
    this.omega = config.omega ?? DEFAULT_OMEGA;
    this.zeta = config.zeta ?? CRITICAL;
    this.sign = config.invertSign ? -1 : 1;
  }

  /**
   * Feed a body's yaw and get back the roll to present it with, in radians.
   *
   * `dt` is the frame delta. The yaw rate is a finite difference between the last
   * yaw this key reported and this one, wrapped to (-π, π] — unwrapped, a turn
   * past ±π would read as an enormous rate and slam the body to its ceiling.
   */
  update(key: string, yaw: number, dt: number): number {
    if (!Number.isFinite(yaw)) return 0;
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;

    let state = this.states.get(key);
    if (state === undefined) {
      // First sighting. No rate can be derived from one sample, so the body starts
      // level — and crucially it does NOT inherit a bank from whatever was in this
      // slot before it.
      state = { yaw, bank: 0, bankVelocity: 0 };
      this.states.set(key, state);
      return 0;
    }

    if (safeDt <= 0) return state.bank;

    const step = yaw - state.yaw;
    const yawRate = clamp(step, -MAX_YAW_STEP, MAX_YAW_STEP) / safeDt;
    state.yaw = yaw;

    const target = clamp(yawRate * this.yawGain, -this.maxLean, this.maxLean) * this.sign;

    stepSpring1(state.bank, state.bankVelocity, target, this.zeta, this.omega, safeDt, this.scratch);
    state.bank = this.scratch.x;
    state.bankVelocity = this.scratch.v;

    // Hard-clamped after the spring as well as before it: an implicit spring is
    // unconditionally stable, which means it can still overshoot the target it was
    // given, and the ceiling has to hold for the whole response, not just its target.
    if (state.bank > this.maxLean) {
      state.bank = this.maxLean;
      state.bankVelocity = 0;
    } else if (state.bank < -this.maxLean) {
      state.bank = -this.maxLean;
      state.bankVelocity = 0;
    }

    return state.bank;
  }

  /** The bank currently held for a key, without advancing anything. */
  bankOf(key: string): number {
    return this.states.get(key)?.bank ?? 0;
  }

  /**
   * The live keys.
   *
   * Exposed so a caller that only sees "which mobs are still around" can prune,
   * rather than having to mirror this map's lifetime itself. Iterating this and
   * calling `forget` is safe — the caller iterates a copy.
   */
  keys(): IterableIterator<string> {
    return this.states.keys();
  }

  /**
   * Drop one body.
   *
   * Not optional housekeeping: a map that only grows holds a spring state for
   * every actor this session has ever had, keyed by an entity id that the registry
   * will hand to the next mob. The leaked entry would then bank the NEW mob into
   * whatever the old one was doing when it died.
   */
  forget(key: string): void {
    this.states.delete(key);
  }

  clear(): void {
    this.states.clear();
  }

  get trackedCount(): number {
    return this.states.size;
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}