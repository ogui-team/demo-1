// File: client/src/1-kernel/time/DeterministicTimeLoop.ts
// Phase 4 — Deterministic Time & Task Scheduler Core.
//
// Deterministic fixed-step time loop (60 Hz). Turns variable wall-clock
// deltas into whole fixed simulation steps, caps the catch-up per frame to
// break the spiral of death, and exposes the sub-tick interpolation alpha
// (accumulator / fixedDeltaTime) for smooth render interpolation between two
// simulation ticks.
//
// Design rules:
//  - Data-driven only: pure number math, no DOM / UI imports.
//  - Deterministic: the same sequence of `advance(realDeltaSeconds)` calls
//    always produces the same step count and alpha — frame-rate independent.
//  - The clock advances ONLY when a fixed step runs, so it stops when paused
//    and never drifts. Never reads `performance.now()` itself; the caller
//    supplies the delta, keeping this testable without a clock.
//  - Single owner of fixedDeltaTime: one constant, shared with the render
//    interpolation layer (see TripleBuffer.alpha / TickManager).

export type TimeSource = () => number;

/** Default simulation rate, ticks per second. */
export const DEFAULT_TICK_RATE_HZ = 60;

/** The fixed step, in seconds (1/60 ≈ 0.01667). ONE definition. */
export const FIXED_DELTA_TIME_SECONDS = 1 / DEFAULT_TICK_RATE_HZ;

/** Max fixed steps one `advance` may run before the backlog is dropped. */
export const MAX_FRAME_SKIP = 3;

export interface TimeLoopAdvance {
  /** Fixed steps executed this frame. */
  readonly steps: number;
  /** Steps discarded because the per-frame budget was exhausted. */
  readonly droppedSteps: number;
  /** Sub-tick interpolation alpha in [0, 1]. */
  readonly alpha: number;
  /** Simulated seconds since creation. */
  readonly simulationTime: number;
  /** Fixed steps executed since creation. */
  readonly simulationTick: number;
  /** Seconds still in the accumulator. */
  readonly accumulator: number;
}

export interface TimeLoopOptions {
  tickRateHz?: number;
  maxFrameSkip?: number;
  /** Inject a time source (seconds). Defaults to performance.now/Engine.time. */
  timeSource?: TimeSource;
}

function defaultTimeSource(): number {
  // eslint-disable-next-line no-undef
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    // eslint-disable-next-line no-undef
    return performance.now() / 1000;
  }
  // eslint-disable-next-line no-undef
  return typeof Engine !== 'undefined' && typeof Engine.time !== 'undefined'
    ? Engine.time.now()
    : 0;
}

/**
 * Fixed-step time loop.
 *
 * `advance(realDeltaSeconds)` accumulates real time, runs up to
 * `maxFrameSkip` fixed steps, drops the rest (breaking the spiral of death),
 * and computes `alpha = accumulator / fixedDeltaTime` for render
 * interpolation.
 */
export class DeterministicTimeLoop {
  private readonly fixedDeltaTime: number;
  private readonly maxFrameSkip: number;
  private readonly timeSource: TimeSource;

  private accumulator = 0;
  private simulationTick = 0;
  private lastTime: number;

  constructor(options: TimeLoopOptions = {}) {
    const tickRateHz = options.tickRateHz ?? DEFAULT_TICK_RATE_HZ;
    if (!Number.isFinite(tickRateHz) || tickRateHz <= 0) {
      throw new RangeError('DeterministicTimeLoop: tickRateHz must be > 0');
    }
    this.fixedDeltaTime = 1 / tickRateHz;
    this.maxFrameSkip = Math.max(1, Math.floor(options.maxFrameSkip ?? MAX_FRAME_SKIP));
    this.timeSource = options.timeSource ?? defaultTimeSource;
    this.lastTime = this.timeSource();
  }

  /** The fixed step, in seconds. ONE definition shared across layers. */
  get fixedDeltaTimeSeconds(): number {
    return this.fixedDeltaTime;
  }

  /** Ticks per second. */
  get tickRateHz(): number {
    return 1 / this.fixedDeltaTime;
  }

  /** Seconds still in the accumulator. */
  get accumulatorSeconds(): number {
    return this.accumulator;
  }

  /** Sub-tick interpolation alpha in [0, 1]. */
  get alpha(): number {
    return this._alpha(this.accumulator);
  }

  /** Simulated seconds since creation (advances only when a step runs). */
  get simulationTimeSeconds(): number {
    return this.simulationTick * this.fixedDeltaTime;
  }

  /** Fixed steps executed since creation. */
  get simulationTickCount(): number {
    return this.simulationTick;
  }

  private _alpha(accumulator: number): number {
    const a = accumulator / this.fixedDeltaTime;
    return a < 0 ? 0 : a > 1 ? 1 : a;
  }

  /**
   * Advance the loop by `realDeltaSeconds` of wall-clock time.
   *
   * Runs up to `maxFrameSkip` fixed steps; excess is dropped to prevent the
   * spiral of death. Returns the advance report including alpha for render
   * interpolation.
   */
  advance(realDeltaSeconds?: number): TimeLoopAdvance {
    const value = realDeltaSeconds ?? 0;
    const delta = Number.isFinite(value) ? Math.max(0, value) : 0;
    this.accumulator += delta;

    let steps = Math.floor(this.accumulator / this.fixedDeltaTime);
    let droppedSteps = 0;
    if (steps > this.maxFrameSkip) {
      droppedSteps = steps - this.maxFrameSkip;
      steps = this.maxFrameSkip;
    }

    for (let i = 0; i < steps; i += 1) {
      this.accumulator -= this.fixedDeltaTime;
      this.simulationTick += 1;
    }

    if (droppedSteps > 0) {
      // Drop the backlog instead of carrying it — carrying re-enters the
      // spiral of death on the next frame.
      this.accumulator = Math.min(this.accumulator, this.fixedDeltaTime);
    }

    return {
      steps,
      droppedSteps,
      alpha: this._alpha(this.accumulator),
      simulationTime: this.simulationTimeSeconds,
      simulationTick: this.simulationTick,
      accumulator: this.accumulator,
    };
  }

  /** Advance by the delta measured from the injected time source. */
  advanceNow(): TimeLoopAdvance {
    const now = this.timeSource();
    const delta = now - this.lastTime;
    this.lastTime = now;
    return this.advance(delta);
  }

  /** Discard accumulated real time without running a step (frame-step mode). */
  resetAccumulator(): void {
    this.accumulator = 0;
  }

  /** Reset the clock and accumulator to zero. */
  reset(): void {
    this.accumulator = 0;
    this.simulationTick = 0;
    this.lastTime = this.timeSource();
  }

  /** Advance exactly one fixed step regardless of accumulated time. */
  stepOnce(): TimeLoopAdvance {
    this.accumulator = 0;
    this.simulationTick += 1;
    return {
      steps: 1,
      droppedSteps: 0,
      alpha: 0,
      simulationTime: this.simulationTimeSeconds,
      simulationTick: this.simulationTick,
      accumulator: 0,
    };
  }
}

export const defaultTimeLoop = new DeterministicTimeLoop();
