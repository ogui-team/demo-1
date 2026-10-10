/**
 * BULLET TIME CLOCK — the visual time scale, which is NOT the simulation time scale.
 *
 * WHY TWO CLOCKS
 * --------------
 * `GameLoop.setEngineTimeScale` already exists and multiplies the delta handed to
 * the update callbacks. That is the wrong lever for a "the killing blow freezes
 * the world" moment, for three reasons:
 *
 *   1. It slows the simulation. Everything driven by the update delta slows with
 *      it: mob AI, projectiles, ability cooldowns, the feel coordinator's own
 *      fixed accumulator. The world would genuinely run at 3% speed, which is a
 *      gameplay change wearing a costume.
 *   2. It is unbounded in the wrong direction. It clamps at 0, and at 0 the
 *      update callbacks are skipped entirely — the exact value the spec asks for
 *      (0.05) is fine, but any consumer reading it as "frozen" would deadlock.
 *   3. It is shared with the admin panel's pause and slow-motion. A cosmetic
 *      crit reaction and a developer-facing debug control must not be the same
 *      variable, or pressing pause during a finisher would cancel the finisher.
 *
 * So this module owns a second, purely presentational scale. It is advanced with
 * UNSCALED real elapsed time, so a 1.2 second stall lasts 1.2 real seconds no
 * matter what the simulation is doing. Nothing authoritative reads it.
 *
 * WHAT IT IS ALLOWED TO MOVE
 * --------------------------
 * Only presentation: interpolation alpha, camera smoothing, animation playback
 * rates, particle integration. The authoritative position of anything is
 * untouched, which is what makes this safe in multiplayer — a remote peer never
 * learns the stall happened, because the stall never reached a value that is
 * replicated. When the ramp returns to 1 the visual layer simply catches up to
 * the authoritative state that was always correct.
 *
 * WHY A MODULE SINGLETON
 * ----------------------
 * Same reason `GameLoop` itself is module state: there is exactly one frame
 * clock in this engine, and handing that clock an instance would mean threading
 * a constructor parameter through the loop for a value with exactly one owner.
 * `FeelCoordinator` triggers it; the loop advances it; render code reads it.
 */

/**
 * The scale the world is dragged down to at the instant of the blow.
 *
 * 0.05 is the spec value: fast enough to read as time stopping, slow enough that
 * the world does not look like a slideshow.
 */
export const BULLET_TIME_HOLD_SCALE = 0.05;

/** How long the ramp back to full speed takes, in REAL seconds. */
export const BULLET_TIME_RAMP_SECONDS = 1.2;

/**
 * Floor on the hold scale.
 *
 * Below this the world stops being legible — a player cannot read a projectile
 * that is crawling, they just see it teleport between positions. Refusing
 * smaller values keeps the effect a dramatic slow motion rather than a freeze
 * frame that happens to still draw.
 */
export const BULLET_TIME_MIN_SCALE = 0.05;

/**
 * Minimum gap between two stalls, in real seconds.
 *
 * Without it a machine-gun crit chain re-triggers every frame and the game sits
 * in permanent 5% speed, which is worse than no effect at all: the player would
 * conclude the game is broken rather than dramatic.
 */
export const BULLET_TIME_COOLDOWN_SECONDS = 2.5;

export interface BulletTimeOptions {
  /** Instantaneous scale at the moment of the blow. Clamped to the floor. */
  holdScale?: number;
  /** Ramp duration back to 1.0, in real seconds. */
  durationSeconds?: number;
  /** Optional cooldown override, in real seconds. */
  cooldownSeconds?: number;
}

export interface BulletTimeState {
  /** The live visual scale, 1 when idle. */
  scale: number;
  /** True while the ramp back to 1 is running. */
  active: boolean;
  /** Real seconds left before another stall may be triggered. */
  cooldownRemaining: number;
  /** How many stalls have been triggered; useful for diagnostics. */
  triggerCount: number;
}

let scale = 1;
let active = false;
let elapsed = 0;
let duration = BULLET_TIME_RAMP_SECONDS;
let holdScale = BULLET_TIME_HOLD_SCALE;
let cooldownRemaining = 0;
let cooldownLength = BULLET_TIME_COOLDOWN_SECONDS;
let triggerCount = 0;

/**
 * Cubic ease-out on the way back to full speed.
 *
 * A linear ramp reads as a settings slider being dragged. Ease-out spends the
 * first third of the duration covering most of the distance, so the release
 * feels like the world snapping back rather than crawling back — which is the
 * entire point of the effect.
 */
function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

/** Local rather than imported: `feel/Deterministic` exports hashes and Perlin, not a clamp. */
function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Advance the clock. Called once per frame by `GameLoop` with UNSCALED elapsed
 * time.
 *
 * A non-finite or negative delta is ignored rather than clamped: it means the
 * caller is wired wrong, and silently treating it as zero would hide that for as
 * long as the effect was in use.
 */
export function advanceBulletTime(realDt: number): void {
  if (!Number.isFinite(realDt) || realDt < 0) return;

  if (cooldownRemaining > 0) {
    cooldownRemaining = Math.max(0, cooldownRemaining - realDt);
  }

  if (!active) return;

  elapsed += realDt;
  if (elapsed >= duration) {
    elapsed = duration;
    active = false;
  }

  const t = duration > 0 ? clamp01(elapsed / duration) : 1;
  scale = holdScale + (1 - holdScale) * easeOutCubic(t);
}

/**
 * Trigger a stall. Returns true if it was accepted.
 *
 * Ignored while a ramp is already running: re-triggering mid-ramp would restart
 * the hold and hold the world down indefinitely, which a chain of crits could
 * trivially do.
 */
export function triggerBulletTime(options: BulletTimeOptions = {}): boolean {
  if (active) return false;
  if (cooldownRemaining > 0) return false;

  const requestedHold = options.holdScale ?? BULLET_TIME_HOLD_SCALE;
  const requestedDuration = options.durationSeconds ?? BULLET_TIME_RAMP_SECONDS;

  holdScale = Math.min(1, Math.max(BULLET_TIME_MIN_SCALE, requestedHold));
  duration = Number.isFinite(requestedDuration) && requestedDuration > 0
    ? requestedDuration
    : BULLET_TIME_RAMP_SECONDS;
  cooldownLength = Number.isFinite(options.cooldownSeconds ?? NaN)
    ? Math.max(0, options.cooldownSeconds as number)
    : BULLET_TIME_COOLDOWN_SECONDS;

  scale = holdScale;
  elapsed = 0;
  active = true;
  cooldownRemaining = cooldownLength;
  triggerCount += 1;
  return true;
}

/** The live visual time scale. Multiply a real delta by this for presentation. */
export function getVisualTimeScale(): number {
  return scale;
}

export function isBulletTimeActive(): boolean {
  return active;
}

export function getBulletTimeState(): BulletTimeState {
  return { scale, active, cooldownRemaining, triggerCount };
}

/**
 * Cancel the effect and clear the cooldown.
 *
 * Needed on mode change and disconnect: a stall left running across a world
 * swap would hand the new world a 5% visual scale for the remainder of its
 * ramp, with nothing on screen to explain it.
 */
export function resetBulletTime(): void {
  scale = 1;
  active = false;
  elapsed = 0;
  cooldownRemaining = 0;
  triggerCount = 0;
}