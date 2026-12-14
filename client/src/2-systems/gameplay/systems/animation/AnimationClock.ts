/**
 * THE CLOCK AN ANIMATION CLIP IS DRIVEN BY.
 *
 * ── WHY THIS IS A PORT AND NOT A CALL ─────────────────────────────────────────
 *
 * A clip's time is a SIMULATION quantity. It has to be the same number for two
 * clients that have simulated the same input, and it has to stop when the
 * simulation is paused. Neither property is available from a wall clock:
 *
 *   - `performance.now()` is a WALL CLOCK. It keeps running while the
 *     simulation is paused, and it cannot see time that was dropped, so a clip
 *     driven by it shows a different frame on two clients that are on the same
 *     simulation tick. It is banned in this file, not merely discouraged.
 *
 *   - `Engine.time.now()` is a wall clock TOO, and worse: the determinism shim
 *     (`injectDeterminismShim`) installs `DeterministicTimeImpl` with no
 *     gameLoop and no anchor, so `now()` reads `0` FOREVER in the live client.
 *     A clip driven by it never animates at all — a stopped clock and an
 *     unwired feature are indistinguishable from the outside.
 *
 *   - `TickManager.getSimulationTime()` (client/src/1-kernel/core/kernel/
 *     TickManager.ts:178) is the SIMULATION clock: it advances only when a
 *     fixed step runs, it is frame-rate independent, and it is identical for
 *     two runs of the same input. This is the clock a clip reads.
 *
 * ── WHY THE PORT HAS NO WALL-CLOCK METHOD ─────────────────────────────────────
 *
 * The interface below has exactly two members and NEITHER of them can be
 * satisfied by a wall clock. That is the point: a system that took a
 * `now: () => number` could be handed `performance.now()` by a well-meaning
 * caller, and nothing would complain until two clients disagreed. The port
 * makes the wrong clock inexpressible at the type level, and
 * `createTickManagerClock` is the one way to build one from a `TickManager`.
 *
 * ── WHO OWNS THE CLOCK INSTANCE ───────────────────────────────────────────────
 *
 * ⚠️ THE CLIENT HAS MORE THAN ONE `TickManager` INSTANCE, AND ONLY ONE OF THEM
 * IS ALIVE:
 *
 *   - `GameLoop.ts:118` — `const fixedStepClock = new TickManager(60, …)`.
 *     THIS is the live one: the game loop calls `advance()` on it every frame,
 *     and it is what `getSimulationTime()` / `getInterpolatedSimulationTime()` /
 *     `getRenderAlpha()` in `GameLoop.ts:196-225` read. It is PRIVATE to that
 *     module.
 *   - The exported module singleton `tickManager` (formerly
 *    `TickManager.ts:314`) was DELETED 2026-12-14: nothing advanced it and
 *    nothing read it — a frozen clock wearing a singleton's authority.
 *    `recordTick()` (the SimulationKernel path) now advances the simulation
 *    clock too, so kernel-owned instances report real simulated time.
 *   - `SimulationKernel.ts:204` — a third instance. `recordTick()` advances its
 *     `currentTick`, NOT its `simulationTick`, so its simulation time is also
 *     permanently zero.
 *
 * So this module does NOT default to the exported singleton: a system built on
 * it would animate nothing and look perfectly healthy. The clock is INJECTED,
 * and the live wiring injects the accessors of the loop's own instance.
 */

/**
 * The clock a clip is driven by.
 *
 * `now()` is seconds of SIMULATED time. `alpha()` is the accumulator's
 * interpolation alpha — how far into the NEXT fixed step the renderer is.
 * Neither is a wall clock, and there is deliberately no method that could be.
 */
export interface SimulationClock {
  /** Seconds of SIMULATED time since the simulation clock was created. */
  now(): number;
  /** The interpolation alpha, in [0, 1]. */
  alpha(): number;
}

/**
 * The `TickManager` surface the clock needs.
 *
 * Declared structurally rather than imported as the class, so a test can hand
 * the clock a stub and a caller can hand it the live loop's instance without
 * this module depending on which one it is.
 */
export interface SimulationClockSource {
  /** Seconds of simulated time since the clock was created. */
  getSimulationTime(): number;
  /** How far into the next fixed step the renderer is, in [0, 1]. */
  calculateRenderAlpha(): number;
  /** The fixed step, in seconds. */
  getFixedDeltaSeconds(): number;
}

/**
 * Builds a clock from a `TickManager` instance.
 *
 * `now()` is the RAW simulation clock — `getSimulationTime()` — quantised to
 * whole fixed steps. `alpha()` is the accumulator's alpha, from
 * `calculateRenderAlpha()` and NOT from `estimateWallClockAlpha()`: the
 * wall-clock estimate cannot see dropped time, so an alpha derived from it
 * interpolates towards a simulation state that never happened.
 *
 * The fixed step is exposed so a caller that wants a SMOOTHED clock can build
 * one: `getSimulationTime() + alpha * fixedDelta` is the time the next step
 * would complete at, and it is smooth in time instead of stepping 60 times a
 * second. The live client injects the loop's own `getInterpolatedSimulationTime()`
 * instead, so there is exactly ONE smoothed-clock formula in production.
 */
export function createTickManagerClock(source: SimulationClockSource): SimulationClock {
  return {
    now: () => source.getSimulationTime(),
    alpha: () => source.calculateRenderAlpha(),
  };
}

/**
 * A clock a test drives by hand.
 *
 * `advance()` moves the SIMULATED time forward, and `setAlpha()` moves the
 * interpolation alpha. There is no way to make this clock jump forward by
 * wall-clock time, which is the point: a test that wants "half a second
 * passed" says so in simulation seconds, and the assertion is about the
 * simulation.
 */
export interface ManualSimulationClock extends SimulationClock {
  /** Move the simulated time forward by `seconds`. */
  advance(seconds: number): void;
  /** Set the interpolation alpha, in [0, 1]. */
  setAlpha(alpha: number): void;
}

export function createManualSimulationClock(startTime = 0, startAlpha = 0): ManualSimulationClock {
  let time = Number.isFinite(startTime) ? startTime : 0;
  let alpha = Number.isFinite(startAlpha) ? startAlpha : 0;
  return {
    now: () => time,
    alpha: () => alpha,
    advance: (seconds: number) => {
      if (Number.isFinite(seconds)) time += seconds;
    },
    setAlpha: (value: number) => {
      if (Number.isFinite(value)) alpha = Math.max(0, Math.min(1, value));
    },
  };
}
