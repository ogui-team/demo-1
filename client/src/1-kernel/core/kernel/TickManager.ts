/**
 * TICK MANAGER: Synchronize variable framerate rendering with fixed simulation ticks
 *
 * Problem: 60Hz kernel ticks but 144fps rendering = microsnapping
 * Solution: Calculate renderAlpha (0.0 to 1.0) representing progress within current tick
 *
 * Formula: alpha = accumulator / fixedDt
 * - alpha = 0.0 → just completed tick, at previous position
 * - alpha = 0.5 → halfway through tick interval (blend both)
 * - alpha = 1.0 → tick just occurred, at current position
 *
 * ── THE FIXED-STEP BACKBONE ───────────────────────────────────────────────────
 *
 * The original class answered "how far into the current tick are we?" against
 * the WALL CLOCK, which is only an approximation: it cannot see time that was
 * dropped, and it cannot tell a 60 Hz tick from a 144 Hz one.
 *
 * This file now owns the accumulator that turns real elapsed time into WHOLE
 * fixed steps, and the SIMULATION CLOCK that only advances when a step
 * actually runs. The game loop drives it; nothing else may keep a second
 * accumulator, because two accumulators are two answers to "how far has the
 * simulation got".
 *
 * ── WHY THE SIMULATION CLOCK IS NOT `Engine.time.now()` ──────────────────────
 *
 * `Engine.time.now()` is a wall clock, and in the live client it is FROZEN at
 * zero: `bootstrapClientRuntime` calls `injectDeterminismShim({ time, random,
 * timer })`, whose single-argument shape matches `isEngineProxy` and takes the
 * legacy path, installing `DeterministicTimeImpl` with no gameLoop and no
 * anchor — so `now()` is `anchorMs + tickIndex * 16` = 0 forever. Anything
 * that measures elapsed SIMULATION time against it measures a stopped clock.
 *
 * The clock below counts TICKS instead. It is frame-rate independent (the same
 * elapsed time produces the same number of steps at any frame rate), it stops
 * when the simulation is paused, and it is identical for the same input
 * sequence — which is what a replay needs and what a wall clock can never be.
 */
import { TripleBuffer } from '@engine/0-foundation/foundation/TripleBuffer';

/** The default simulation rate, in ticks per second. */
export const DEFAULT_TICK_RATE_HZ = 60;

/**
 * The fixed step, in seconds.
 *
 * ONE DEFINITION. The game loop, the physics kernel and the render
 * interpolation all read this value; a second copy of `1 / 60` is a second
 * answer to "how long is a tick".
 */
export const FIXED_TIMESTEP_SECONDS = 1 / DEFAULT_TICK_RATE_HZ;

/**
 * How many fixed steps one frame may run before the backlog is dropped.
 *
 * The spiral of death: a frame that took 200 ms owes six steps, each of which
 * costs time, so the next frame owes more. The cap breaks the cycle by
 * throwing the excess away — the simulation runs slow for one frame instead of
 * falling permanently behind. The dropped steps are COUNTED, never hidden.
 */
export const MAX_FIXED_STEPS_PER_FRAME = 3;

/**
 * What one `advance()` did.
 *
 * `steps` is the number of fixed steps that were RUN, so the simulation clock
 * and the step count can never disagree: the clock is advanced inside the same
 * loop that runs the steps.
 */
export interface FixedStepAdvance {
  /** Fixed steps executed this frame. */
  steps: number;
  /** Steps DISCARDED because the per-frame budget was exhausted. */
  droppedSteps: number;
  /** Progress into the NEXT fixed step, in [0, 1]. */
  alpha: number;
  /** Total simulated seconds since the clock was created. */
  simulationTime: number;
  /** Total fixed steps executed since the clock was created. */
  simulationTick: number;
  /** Seconds still in the accumulator. */
  accumulator: number;
}

/** The body of one fixed step. Receives the fixed step, in seconds. */
export type FixedStepRunner = (fixedDeltaSeconds: number) => void;

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
export class TickManager {
  private msPerTick: number;          // Milliseconds per tick (16.67)
  private lastTickTimestamp: number;  // performance.now() at last tick
  private currentTick: number;        // Tick counter
  private readonly highResTimer: () => number; // performance.now or compatible

  /** The fixed step, in seconds. */
  private readonly fixedDt: number;

  /** The most fixed steps one `advance()` may run. */
  private readonly maxStepsPerFrame: number;

  /** Seconds of real time carried into the next frame. */
  private accumulator = 0;

  /** Fixed steps executed by `advance()`. */
  private simulationTick = 0;

  /** The accumulator-derived interpolation alpha. */
  private renderAlpha = 0;

  constructor(tickRate: number = DEFAULT_TICK_RATE_HZ, maxStepsPerFrame: number = MAX_FIXED_STEPS_PER_FRAME) {
    this.msPerTick = 1000 / tickRate;
    this.currentTick = 0;
    this.fixedDt = 1 / tickRate;
    this.maxStepsPerFrame = Math.max(1, Math.floor(maxStepsPerFrame));
    this.highResTimer = typeof performance !== 'undefined' ? () => performance.now() : () => Engine.time.now();
    this.lastTickTimestamp = this.getHighResTime();
  }

  private getHighResTime(): number {
    return this.highResTimer();
  }

  /**
   * The fixed step, in seconds.
   */
  getFixedDeltaSeconds(): number {
    return this.fixedDt;
  }

  /**
   * Call this ONCE per simulation tick (in SimulationKernel.tickOnce).
   *
   * Advances BOTH counters: `currentTick` (the legacy counter) and
   * `simulationTick` (the simulation clock — `getSimulationTime()` derives
   * from it). Before 2026-12-14 this bumped only `currentTick`, so the
   * kernel's simulation clock read 0 forever while ticks ran — the same
   * frozen-clock shape as the determinism shim's loop-less impl. The
   * `advance()` path (GameLoop) never calls this, so the two advancement
   * routes cannot double-count.
   */
  recordTick(): void {
    this.currentTick += 1;
    this.simulationTick += 1;
    this.lastTickTimestamp = this.getHighResTime();
  }

  /**
   * THE interpolation alpha: how far into the NEXT fixed step the renderer is.
   *
   * This is the accumulator's alpha, not a wall-clock estimate. The difference
   * matters: the wall clock keeps running while the simulation is paused and
   * while steps are being dropped, so an alpha derived from it interpolates
   * towards a state the simulation never reached.
   *
   * A clock that has never been advanced reports 0 — there is no step to
   * interpolate into yet.
   */
  calculateRenderAlpha(): number {
    return this.renderAlpha;
  }

  /**
   * The wall-clock ESTIMATE of the alpha, kept for diagnostics only.
   *
   * This is the original implementation: `(now - lastTickTimestamp) / msPerTick`.
   * It cannot see dropped time, so it is NOT the alpha anything should render
   * with. `calculateRenderAlpha()` is.
   */
  estimateWallClockAlpha(): number {
    const now = this.getHighResTime();
    const timeSinceLastTick = now - this.lastTickTimestamp;
    const alpha = timeSinceLastTick / this.msPerTick;
    return Math.max(0.0, Math.min(1.0, alpha));
  }

  /**
   * THE SIMULATION CLOCK.
   *
   * Seconds of SIMULATED time since the clock was created. It advances only
   * when a fixed step runs, so it is frame-rate independent, it stops when the
   * simulation is paused, and two runs of the same input produce the same
   * value. This is the clock an animation clip, a replay or a
   * server-parity check must read — never `performance.now()`, and never
   * `Engine.time.now()` (which is frozen at zero in the live client).
   */
  getSimulationTime(): number {
    // Derived from the tick COUNT, not accumulated: a float accumulator would
    // drift, and a drifted clock is a clock two runs of the same input do not
    // agree on.
    return this.simulationTick * this.fixedDt;
  }

  /** The number of fixed steps executed since the clock was created. */
  getSimulationTick(): number {
    return this.simulationTick;
  }

  /** Seconds still in the accumulator. */
  getAccumulator(): number {
    return this.accumulator;
  }

  /**
   * Advance the clock by `realDeltaSeconds` and run `runStep` once per fixed
   * step.
   *
   * THE CLOCK AND THE STEPS ARE THE SAME LOOP. The simulation clock is
   * advanced inside the loop that runs the steps, so it cannot claim time the
   * simulation did not simulate — which is the whole point of a simulation
   * clock, and the reason a separate "elapsed" counter bolted onto the side
   * would be a second owner of the same number.
   */
  advance(realDeltaSeconds: number, runStep: FixedStepRunner): FixedStepAdvance {
    const delta = Number.isFinite(realDeltaSeconds) ? Math.max(0, realDeltaSeconds) : 0;
    this.accumulator += delta;

    let steps = Math.floor(this.accumulator / this.fixedDt);
    let droppedSteps = 0;
    if (steps > this.maxStepsPerFrame) {
      droppedSteps = steps - this.maxStepsPerFrame;
      steps = this.maxStepsPerFrame;
    }

    for (let i = 0; i < steps; i += 1) {
      this.accumulator -= this.fixedDt;
      this.simulationTick += 1;
      runStep(this.fixedDt);
    }

    if (droppedSteps > 0) {
      // Drop the backlog instead of carrying it. Carrying it means the next
      // frame is over budget too, and the frame after that: the spiral of
      // death, entered through a 200 ms hitch and never left.
      this.accumulator = Math.min(this.accumulator, this.fixedDt);
    }

    this.renderAlpha = TripleBuffer.alpha(this.accumulator, this.fixedDt);

    return {
      steps,
      droppedSteps,
      alpha: this.renderAlpha,
      simulationTime: this.getSimulationTime(),
      simulationTick: this.simulationTick,
      accumulator: this.accumulator,
    };
  }

  /**
   * Discard the accumulated real time WITHOUT running a step.
   *
   * Used by the deterministic frame-step: a manual step must advance the
   * simulation by exactly one fixed step regardless of how long the previous
   * frame took, so the leftover real time is dropped rather than carried into
   * the next frame and paid back as an extra step.
   */
  resetAccumulator(): void {
    this.accumulator = 0;
    this.renderAlpha = 0;
  }

  /**
   * Reset the simulation clock and the accumulator.
   *
   * For a mode transition: a fresh match starts at simulation time zero, not
   * at whatever the editor session had accumulated.
   */
  reset(): void {
    this.accumulator = 0;
    this.simulationTick = 0;
    this.renderAlpha = 0;
    this.currentTick = 0;
    this.lastTickTimestamp = this.getHighResTime();
  }

  /**
   * Get the current tick number
   */
  getTick(): number {
    return this.currentTick;
  }

  /**
   * Diagnostic: How far into the current tick are we? (in milliseconds)
   */
  getTimeSinceLastTick(): number {
    return this.getHighResTime() - this.lastTickTimestamp;
  }

  /**
   * Diagnostic: Are we overdue for a tick? (lag detection)
   * Returns true if we're more than 1.5× msPerTick behind
   */
  isTickLagging(): boolean {
    return this.getTimeSinceLastTick() > this.msPerTick * 1.5;
  }

  /**
   * Diagnostic: Expected time until next tick
   */
  msUntilNextTick(): number {
    return Math.max(0, this.msPerTick - this.getTimeSinceLastTick());
  }

  /**
   * Console diagnostic (call ~once per second)
   */
  logDiagnostics(): void {
    const alpha = this.calculateRenderAlpha();
    const lag = this.isTickLagging();
    getEngineLogger().debug(
      'TickManager', `Tick=${this.currentTick}, SimTick=${this.simulationTick}, SimTime=${this.getSimulationTime().toFixed(3)}s, `
      + `Alpha=${alpha.toFixed(3)}, Accum=${this.accumulator.toFixed(4)}s, ${this.getTimeSinceLastTick().toFixed(2)}ms/${this.msPerTick.toFixed(2)}ms${lag ? ' ⚠️ LAGGING' : ''}`,
    );
  }
}
