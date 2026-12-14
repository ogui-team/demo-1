/**
 * The fixed-step clock.
 *
 * WHAT THIS GUARDS
 * ----------------
 * The clock is the client's only accumulator and the only simulation clock.
 * Three properties have to hold, and each of them failed at least once in a
 * different codebase:
 *
 *   1. WHOLE STEPS ONLY. A step runs when a whole fixed step of real time has
 *      accumulated — never a partial one. A partial step is a variable-dt
 *      simulation wearing a fixed-step hat.
 *   2. THE CLOCK AND THE STEPS AGREE. The simulation clock is advanced inside
 *      the loop that runs the steps, so it cannot claim time the simulation
 *      did not simulate. A clock bolted on beside the step loop is a second
 *      owner of the same number, and the two drift apart the moment a frame
 *      is dropped.
 *   3. THE BACKLOG IS BOUNDED. A frame that took 200 ms owes six steps; if the
 *      backlog is carried instead of dropped, the next frame owes more, and
 *      the simulation never catches up again — the spiral of death.
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TICK_RATE_HZ,
  FIXED_TIMESTEP_SECONDS,
  MAX_FIXED_STEPS_PER_FRAME,
  TickManager,
} from '@engine/1-kernel/core/kernel/TickManager';
import { TripleBuffer } from '@engine/0-foundation/foundation/TripleBuffer';

const FIXED_DT = 1 / DEFAULT_TICK_RATE_HZ;

describe('TickManager — the fixed-step clock', () => {
  it('exposes ONE definition of the fixed step', () => {
    expect(FIXED_TIMESTEP_SECONDS).toBe(1 / 60);
    expect(new TickManager(DEFAULT_TICK_RATE_HZ).getFixedDeltaSeconds()).toBe(FIXED_TIMESTEP_SECONDS);
  });

  it('runs a whole step only once a whole step of real time has accumulated', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ);
    const steps: number[] = [];

    // Half a step: nothing runs.
    let advance = clock.advance(FIXED_DT / 2, (dt) => steps.push(dt));
    expect(steps).toHaveLength(0);
    expect(advance.steps).toBe(0);
    expect(advance.simulationTime).toBe(0);

    // The other half completes the step.
    advance = clock.advance(FIXED_DT / 2, (dt) => steps.push(dt));
    expect(steps).toHaveLength(1);
    expect(steps[0]).toBeCloseTo(FIXED_DT, 12);
    expect(advance.steps).toBe(1);
  });

  it('runs one step per fixed step of elapsed time, whatever the frame size', () => {
    const slowClock = new TickManager(DEFAULT_TICK_RATE_HZ);
    const fastClock = new TickManager(DEFAULT_TICK_RATE_HZ);
    let slowSteps = 0;
    let fastSteps = 0;

    // One second of simulated time, delivered as 60 slow frames and as 240
    // fast ones. The number of steps is a property of the ELAPSED TIME, not
    // of the frame rate.
    for (let i = 0; i < 60; i += 1) {
      slowClock.advance(1 / 60, () => { slowSteps += 1; });
    }
    for (let i = 0; i < 240; i += 1) {
      fastClock.advance(1 / 240, () => { fastSteps += 1; });
    }

    expect(slowSteps).toBe(60);
    expect(fastSteps).toBe(60);
    expect(slowClock.getSimulationTime()).toBeCloseTo(1, 12);
    expect(fastClock.getSimulationTime()).toBeCloseTo(1, 12);
  });

  it('advances the simulation clock by exactly the steps it ran', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ);
    let ran = 0;
    const advance = clock.advance(FIXED_DT * 3, () => { ran += 1; });

    expect(ran).toBe(3);
    expect(advance.steps).toBe(3);
    expect(clock.getSimulationTick()).toBe(3);
    // Derived from the tick COUNT, not accumulated: an accumulated float
    // drifts, and a drifted clock is a clock two runs of the same input do
    // not agree on.
    expect(clock.getSimulationTime()).toBe(3 * FIXED_DT);
    expect(clock.getSimulationTime()).toBe(advance.simulationTime);
  });

  it('drops the backlog instead of carrying it, and COUNTS what it dropped', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ, MAX_FIXED_STEPS_PER_FRAME);
    let ran = 0;
    const advance = clock.advance(1, () => { ran += 1; });

    expect(ran).toBe(MAX_FIXED_STEPS_PER_FRAME);
    expect(advance.droppedSteps).toBe(60 - MAX_FIXED_STEPS_PER_FRAME);
    // The backlog is gone, not queued: an unbounded accumulator is the spiral
    // of death, entered through a one-second hitch and never left.
    expect(clock.getAccumulator()).toBeLessThanOrEqual(FIXED_DT);
  });

  it('keeps the backlog bounded across many over-budget frames', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ, MAX_FIXED_STEPS_PER_FRAME);
    for (let i = 0; i < 100; i += 1) {
      clock.advance(1, () => { /* noop */ });
    }
    expect(clock.getAccumulator()).toBeLessThanOrEqual(FIXED_DT);
  });

  it('reports the interpolation alpha through the ONE alpha definition', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ);
    clock.advance(FIXED_DT / 2, () => { /* noop */ });

    const alpha = clock.calculateRenderAlpha();
    expect(alpha).toBeCloseTo(0.5, 10);
    // The same number the buffer's own formula produces — one formula, not
    // two that agree today.
    expect(alpha).toBe(TripleBuffer.alpha(clock.getAccumulator(), FIXED_DT));
  });

  it('keeps the alpha inside [0, 1] even after an over-budget frame', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ, MAX_FIXED_STEPS_PER_FRAME);
    clock.advance(5, () => { /* noop */ });
    const alpha = clock.calculateRenderAlpha();
    expect(alpha).toBeGreaterThanOrEqual(0);
    expect(alpha).toBeLessThanOrEqual(1);
  });

  it('ignores a non-finite delta instead of poisoning the accumulator', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ);
    clock.advance(Number.NaN, () => { /* noop */ });
    clock.advance(Number.POSITIVE_INFINITY, () => { /* noop */ });
    expect(clock.getAccumulator()).toBe(0);
    expect(clock.getSimulationTime()).toBe(0);
  });

  it('resets the clock and the accumulator together', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ);
    clock.advance(FIXED_DT * 3, () => { /* noop */ });
    expect(clock.getSimulationTick()).toBe(3);

    clock.reset();

    expect(clock.getSimulationTick()).toBe(0);
    expect(clock.getSimulationTime()).toBe(0);
    expect(clock.getAccumulator()).toBe(0);
    expect(clock.calculateRenderAlpha()).toBe(0);
  });

  it('discards the leftover real time when the accumulator is reset, without running a step', () => {
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ);
    let ran = 0;
    clock.advance(FIXED_DT / 2, () => { ran += 1; });
    expect(clock.getAccumulator()).toBeGreaterThan(0);

    clock.resetAccumulator();

    expect(clock.getAccumulator()).toBe(0);
    expect(ran).toBe(0);
  });

  it('recordTick() advances the simulation clock (SimulationKernel path)', () => {
    // recordTick is the once-per-simulation-tick signal for the kernel path.
    // Before 2026-12-14 it bumped only the legacy counter, so the kernel's
    // simulation clock read 0 forever while ticks ran.
    const clock = new TickManager(DEFAULT_TICK_RATE_HZ);
    clock.recordTick();
    clock.recordTick();
    clock.recordTick();
    expect(clock.getSimulationTick()).toBe(3);
    expect(clock.getSimulationTime()).toBeCloseTo(3 * FIXED_DT, 9);
    expect(clock.getTick()).toBe(3);
  });
});
