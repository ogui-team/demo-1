/**
 * 2-systems/gameplay/systems/timing/TimedTarget.ts
 * Timed target on a deterministic random stream — lit button at random intervals.
 *
 * Used by: Mash Man (q3_mash_man) — lit button is a timed target.
 *
 * Selects a random target from a set at random intervals, using a seeded RNG
 * so the sequence is deterministic for replays.
 */

export interface TimedTargetConfig {
  /** Number of possible targets. */
  targetCount: number;
  /** Min time between target changes, in seconds. */
  minInterval: number;
  /** Max time between target changes, in seconds. */
  maxInterval: number;
  /** Seed for the RNG. */
  seed: number;
}

export const DEFAULT_TIMED_TARGET_CONFIG: TimedTargetConfig = {
  targetCount: 9,
  minInterval: 0.8,
  maxInterval: 2.0,
  seed: 99,
};

export interface TimedTargetState {
  /** Currently active target index. */
  activeTarget: number;
  /** Time remaining until the next target change, in seconds. */
  timeRemaining: number;
}

export class TimedTarget {
  private readonly config: Required<TimedTargetConfig>;
  private seed: number;
  private activeTarget: number;
  private timeRemaining: number;

  constructor(config: TimedTargetConfig = DEFAULT_TIMED_TARGET_CONFIG) {
    this.config = { ...DEFAULT_TIMED_TARGET_CONFIG, ...config };
    this.seed = config.seed;
    this.activeTarget = 0;
    this.timeRemaining = this.nextInterval();
  }

  /** Seeded random [0,1). */
  private random(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return (this.seed >>> 0) / 0xffffffff;
  }

  private nextInterval(): number {
    return this.config.minInterval + this.random() * (this.config.maxInterval - this.config.minInterval);
  }

  private nextTarget(): number {
    return Math.floor(this.random() * this.config.targetCount);
  }

  /** Advance one fixed dt step. Returns true if the target changed. */
  step(dt: number): boolean {
    this.timeRemaining -= dt;
    if (this.timeRemaining <= 0) {
      this.activeTarget = this.nextTarget();
      this.timeRemaining = this.nextInterval();
      return true;
    }
    return false;
  }

  getState(): TimedTargetState {
    return { activeTarget: this.activeTarget, timeRemaining: this.timeRemaining };
  }

  getActiveTarget(): number {
    return this.activeTarget;
  }

  reset(): void {
    this.seed = this.config.seed;
    this.activeTarget = 0;
    this.timeRemaining = this.nextInterval();
  }
}
