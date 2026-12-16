/**
 * Paraglider / wind glider contracts + physics (E11).
 *
 * A glider is opt-in: the player presses jump in the air at/above the activation
 * height and opens the glider, which sinks at a controlled rate with forward
 * glide speed. It auto-closes on ground/water/hit and when stamina runs out.
 * The server accepts a glide corridor (horizontal sink speed) in the anti-cheat
 * so gliders are not rubber-banded.
 */

export type GliderMaterial = 'cloth' | 'brass';

export interface GliderConfig {
  readonly activationHeightAboveGroundM: number; // >= 2.5
  readonly sinkRateMsMin: number; // -2.8 .. -2.2 negative
  readonly sinkRateMsMax: number;
  readonly forwardSpeedMsMin: number;
  readonly forwardSpeedMsMax: number;
  readonly maxGlideSeconds: number;
  readonly staminaPerSecond: number;
}

export const DEFAULT_GLIDER_CONFIG: GliderConfig = {
  activationHeightAboveGroundM: 2.5,
  sinkRateMsMin: -2.8,
  sinkRateMsMax: -2.2,
  forwardSpeedMsMin: 16,
  forwardSpeedMsMax: 18,
  maxGlideSeconds: 120,
  staminaPerSecond: 2,
};

export const GLIDER_MATERIALS: readonly GliderMaterial[] = ['cloth', 'brass'];

/** Whether a glider may open at this altitude and state. */
export function canActivateGlider(opts: {
  heightAboveGroundM: number;
  isGliding: boolean;
  stamina: number;
  config: GliderConfig;
}): boolean {
  if (opts.isGliding) return false;
  if (opts.heightAboveGroundM < opts.config.activationHeightAboveGroundM) return false;
  if (opts.stamina <= 0) return false;
  return true;
}

export interface GlideState {
  readonly isGliding: boolean;
  /** Accumulated sink speed (m/s, negative while gliding). */
  readonly sinkRateMs: number;
  /** Forward glide speed (m/s, positive). */
  readonly forwardSpeedMs: number;
  readonly timeMs: number;
  readonly staminaRemaining: number;
}

export interface GlideTickInput {
  readonly heightAboveGroundM: number;
  readonly stamina: number;
  readonly pressed: boolean; // jump held
}

/**
 * Advance one glide tick. Deterministic given the same inputs. Closes on ground
 * (< 0.5 m), water (passed as a separate flag) or stamina 0.
 */
export function stepGlide(
  state: GlideState,
  input: GlideTickInput & { water: boolean },
  dtMs: number,
  config: GliderConfig = DEFAULT_GLIDER_CONFIG,
): GlideState {
  if (!state.isGliding) return state;
  const dtSeconds = dtMs / 1000;

  // Auto-close conditions first.
  if (input.water || input.heightAboveGroundM < 0.5 || input.stamina <= 0) {
    return { ...state, isGliding: false, sinkRateMs: 0, forwardSpeedMs: 0 };
  }
  const newStamina = Math.max(0, input.stamina - config.staminaPerSecond * dtSeconds);
  if (newStamina <= 0) {
    return { ...state, isGliding: false, sinkRateMs: 0, forwardSpeedMs: 0, staminaRemaining: 0 };
  }
  const sink = Math.max(config.sinkRateMsMin, Math.min(config.sinkRateMsMax, state.sinkRateMs || config.sinkRateMsMin));
  const forward = state.forwardSpeedMs || config.forwardSpeedMsMin;
  const newTime = state.timeMs + dtMs;
  if (newTime >= config.maxGlideSeconds * 1000) {
    return { ...state, isGliding: false, sinkRateMs: 0, forwardSpeedMs: 0, staminaRemaining: newStamina };
  }
  return {
    ...state,
    isGliding: true,
    sinkRateMs: sink,
    forwardSpeedMs: forward,
    timeMs: newTime,
    staminaRemaining: newStamina,
  };
}

/** Anti-cheat corridor: a gliding player's horizontal sink speed is bounded. */
export function isGlideCorridorPlausible(opts: {
  verticalDeltaM: number;
  horizontalDeltaM: number;
  dtMs: number;
}): boolean {
  const dtSeconds = opts.dtMs / 1000;
  if (dtSeconds <= 0) return true;
  const verticalSpeed = Math.abs(opts.verticalDeltaM) / dtSeconds;
  const horizontalSpeed = opts.horizontalDeltaM / dtSeconds;
  // Glide: sink between 2.2 and 2.8 m/s plus a generous forward allowance.
  const tooFast = verticalSpeed > 3.5 || horizontalSpeed > 30;
  return !tooFast;
}
