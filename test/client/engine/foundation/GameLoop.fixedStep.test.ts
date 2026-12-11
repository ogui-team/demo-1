// @vitest-environment happy-dom
//
// The game loop touches `requestAnimationFrame` and `performance.now()`, so
// this file needs a browser environment. The marker is empirical, not a scan:
// the file fails under `--environment node`.
//
// WHAT THIS GUARDS
// ----------------
// The loop is the client's fixed-step backbone. The properties that matter:
//
//   1. A frame of elapsed time produces WHOLE fixed steps, and the number of
//      steps is a property of the ELAPSED TIME, not of the frame rate. The
//      same second of simulation is one second of simulation whether the
//      frames are 16 ms or 33 ms long. This is the whole point of the
//      accumulator, and without it the simulation is frame-rate dependent.
//   2. The simulation clock advances ONLY when a step runs. It is the clock an
//      animation clip, a replay or a server-parity check must read — never
//      `performance.now()`, and never `Engine.time.now()` (frozen at zero in
//      the live client).
//   3. The per-frame channel keeps its old contract. The fixed-step backbone
//      is a NEW channel; converting the frame channel would change the
//      behaviour of every consumer in the client, and the local player's
//      rendered position has no interpolation behind it, so a 60 Hz frame
//      channel would read as 60 Hz judder at 144 fps.
//   4. A queued frame step advances the simulation by exactly one fixed step,
//      whatever the elapsed time was.

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

import {
  FIXED_TIMESTEP_SECONDS,
  MAX_FIXED_STEPS_PER_FRAME,
  MAX_FRAME_DELTA_SECONDS,
  getDeltaTime,
  getFixedStepState,
  getGameLoopStats,
  getInterpolatedSimulationTime,
  getRenderAlpha,
  getSimulationTick,
  getSimulationTime,
  onFixedUpdate,
  onRender,
  onUpdate,
  requestEngineFrameStep,
  resetSimulationClock,
  setEngineTimeScale,
  startGameLoop,
  stopGameLoop,
} from '@engine/4-runtime/runtime/foundation/GameLoop';

const FIXED_DT = FIXED_TIMESTEP_SECONDS;

/**
 * A frame-by-frame harness.
 *
 * `performance.now()` and `requestAnimationFrame` are both replaced, so the
 * test controls the clock exactly. The loop reads its delta from the
 * timestamp the rAF callback is invoked with, and `lastTime` from
 * `performance.now()` at start — so both have to be under the test's
 * control, and only stubbing one of them would make the delta depend on how
 * long the test body took to run.
 *
 * THE BASE TIMESTAMP IS ZERO ON PURPOSE. The delta is computed as
 * `(currentTime - lastTime) / 1000`, and a base of 1_000_000 costs five
 * significant digits to the subtraction: at that magnitude a double's spacing
 * is about 1.16e-10, so a 16.67 ms frame arrives as 16.666666666744 ms and
 * the "one frame, one step" arithmetic lands on the wrong side of the
 * boundary. A base of zero keeps the deltas exact.
 */
function createHarness() {
  let now = 0;
  const scheduled: FrameRequestCallback[] = [];

  const originalNow = performance.now.bind(performance);
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;

  (performance as unknown as { now: () => number }).now = () => now;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    scheduled.push(cb);
    return scheduled.length;
  }) as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => { /* noop */ }) as typeof globalThis.cancelAnimationFrame;

  return {
    /** Run one frame that ends at `timestamp` (ms on the same clock). */
    frame(timestamp: number) {
      now = timestamp;
      const cb = scheduled.pop();
      if (!cb) throw new Error('The loop scheduled no frame — the harness is out of sync.');
      cb(timestamp);
    },
    /**
     * Run `count` frames of `milliseconds` each.
     *
     * The timestamps are MULTIPLIED, not accumulated: `now += ms` drifts by
     * about a femtosecond per frame, and 10 frames of that drift is enough
     * to land the total elapsed time on the wrong side of a fixed step — the
     * loop would then run 9 steps for 10 frames of one step, which is the
     * float arithmetic being honest, not the loop being wrong. Multiplying
     * keeps every frame's delta exact.
     *
     * The STEPS may still be distributed unevenly across the frames (a frame
     * may run 0, 1 or 2 steps): the total is a property of the elapsed time,
     * and the per-frame split is not.
     */
    frames(count: number, milliseconds: number) {
      const base = now;
      for (let i = 1; i <= count; i += 1) {
        this.frame(base + i * milliseconds);
      }
    },
    /** Put the clock back to zero, so the next sequence starts from an exact base. */
    reset() {
      now = 0;
      scheduled.length = 0;
    },
    restore() {
      (performance as unknown as { now: () => number }).now = originalNow;
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancel;
    },
  };
}

describe('GameLoop — the fixed-step backbone', () => {
  let harness: ReturnType<typeof createHarness>;

  beforeEach(() => {
    stopGameLoop();
    resetSimulationClock();
    setEngineTimeScale(1);
    harness = createHarness();
  });

  afterEach(() => {
    stopGameLoop();
    harness.restore();
    resetSimulationClock();
    setEngineTimeScale(1);
  });

  it('runs whole fixed steps, and only whole fixed steps', () => {
    const fixed = vi.fn();
    const unsubscribe = onFixedUpdate(fixed);

    try {
      startGameLoop();

      // Half a step: no step runs.
      harness.frame(FIXED_DT * 1000 / 2);
      expect(fixed).toHaveBeenCalledTimes(0);

      // The other half completes exactly one step.
      harness.frame(FIXED_DT * 1000);
      expect(fixed).toHaveBeenCalledTimes(1);
      expect(fixed.mock.calls[0][0]).toBeCloseTo(FIXED_DT, 12);
    } finally {
      unsubscribe();
    }
  });

  it('produces the same simulated time whether the frames are 1 step or 2 steps long', () => {
    const fixed = vi.fn();
    const unsubscribe = onFixedUpdate(fixed);

    try {
      // The loop is a MODULE singleton: one loop, one clock. So the two frame
      // rates are measured one after the other, with the clock reset between
      // them — not two loops at once.
      startGameLoop();
      harness.frames(60, FIXED_DT * 1000);
      const oneStepPerFrame = { time: getSimulationTime(), steps: fixed.mock.calls.length };
      stopGameLoop();
      resetSimulationClock();
      fixed.mockClear();
      harness.reset();

      startGameLoop();
      harness.frames(30, FIXED_DT * 1000 * 2);
      const twoStepsPerFrame = { time: getSimulationTime(), steps: fixed.mock.calls.length };
      stopGameLoop();

      // One second of wall time is one second of simulation, at either rate.
      expect(oneStepPerFrame.steps).toBe(60);
      expect(twoStepsPerFrame.steps).toBe(60);
      expect(oneStepPerFrame.time).toBeCloseTo(1, 9);
      expect(twoStepsPerFrame.time).toBeCloseTo(1, 9);
    } finally {
      unsubscribe();
    }
  });

  it('advances the simulation clock ONLY when a step runs', () => {
    startGameLoop();
    expect(getSimulationTime()).toBe(0);
    expect(getSimulationTick()).toBe(0);

    harness.frames(10, FIXED_DT * 1000);

    expect(getSimulationTick()).toBe(10);
    expect(getSimulationTime()).toBeCloseTo(10 * FIXED_DT, 12);
  });

  it('freezes the simulation at time scale 0 while the frame still renders', () => {
    const render = vi.fn();
    const unsubscribe = onRender(render);

    try {
      setEngineTimeScale(0);
      startGameLoop();
      harness.frames(10, FIXED_DT * 1000);

      expect(getSimulationTick()).toBe(0);
      expect(getSimulationTime()).toBe(0);
      // The panel has to stay interactive while the simulation is paused.
      expect(render).toHaveBeenCalledTimes(10);
    } finally {
      unsubscribe();
    }
  });

  it('keeps the per-frame channel on its old contract: once per frame, real delta', () => {
    const frameUpdate = vi.fn();
    const unsubscribe = onUpdate(frameUpdate);

    try {
      startGameLoop();
      harness.frames(3, 20);

      // Once per frame — NOT once per fixed step. The frame channel is the
      // presentation channel; converting it is a different change.
      expect(frameUpdate).toHaveBeenCalledTimes(3);
      // The delta is the real elapsed time, scaled by the time scale.
      expect(frameUpdate.mock.calls[0][0]).toBeCloseTo(0.02, 6);
    } finally {
      unsubscribe();
    }
  });

  it('runs a queued frame step as exactly one fixed step, whatever the elapsed time', () => {
    const fixed = vi.fn();
    const unsubscribe = onFixedUpdate(fixed);

    try {
      startGameLoop();
      requestEngineFrameStep(1);

      // A huge frame: 500 ms. A stepped frame must NOT owe 30 steps.
      harness.frame(500);

      expect(fixed).toHaveBeenCalledTimes(1);
      expect(fixed.mock.calls[0][0]).toBeCloseTo(FIXED_DT, 12);
      expect(getSimulationTime()).toBeCloseTo(FIXED_DT, 12);
    } finally {
      unsubscribe();
    }
  });

  it('publishes an interpolation alpha inside [0, 1]', () => {
    startGameLoop();

    harness.frame(FIXED_DT * 1000 * 0.5);
    const alpha = getRenderAlpha();
    expect(alpha).toBeGreaterThanOrEqual(0);
    expect(alpha).toBeLessThanOrEqual(1);
    expect(alpha).toBeCloseTo(0.5, 6);
  });

  it('publishes a smoothed simulation time BETWEEN the last two steps', () => {
    startGameLoop();
    harness.frames(2, FIXED_DT * 1000);

    const exact = getSimulationTime();
    const smoothed = getInterpolatedSimulationTime();

    expect(smoothed).toBeGreaterThanOrEqual(exact - FIXED_DT - 1e-9);
    expect(smoothed).toBeLessThanOrEqual(exact + 1e-9);
  });

  it('bounds the backlog: an over-budget frame does not leave a queue behind', () => {
    startGameLoop();

    // 100 ms frames are TWICE the loop's 50 ms clamp, so every frame
    // arrives over-budget. Repeated, it must not accumulate.
    harness.frames(30, 100);

    const state = getFixedStepState();
    expect(state.accumulator).toBeLessThanOrEqual(FIXED_DT + 1e-9);
    expect(state.stepsLastFrame).toBeLessThanOrEqual(MAX_FIXED_STEPS_PER_FRAME);
  });

  it('reports the fixed-step state in the loop stats', () => {
    startGameLoop();
    harness.frames(4, FIXED_DT * 1000);

    const stats = getGameLoopStats();
    expect(stats.simulationTick).toBe(4);
    expect(stats.simulationTime).toBeCloseTo(4 * FIXED_DT, 6);
    expect(stats.fixedAlpha).toBeGreaterThanOrEqual(0);
    expect(stats.fixedAlpha).toBeLessThanOrEqual(1);
    // The steps of ONE frame are not a fixed number — a frame may run 0, 1
    // or 2 steps depending on where the float boundary falls. The TOTAL is
    // the property; the split is not.
    expect(stats.fixedStepsLastFrame).toBeGreaterThanOrEqual(0);
    expect(stats.fixedStepsLastFrame).toBeLessThanOrEqual(MAX_FIXED_STEPS_PER_FRAME);
  });

  it('clamps a debugger-pause-sized gap to MAX_FRAME_DELTA_SECONDS', () => {
    startGameLoop();

    // One frame stamped 15 s after the previous: the delta the loop accepts
    // is the clamp, never the gap.
    harness.frame(15_000);

    expect(getDeltaTime()).toBe(MAX_FRAME_DELTA_SECONDS);
    expect(getFixedStepState().stepsLastFrame).toBeLessThanOrEqual(MAX_FIXED_STEPS_PER_FRAME);
  });

  it('treats a backwards clock step as a zero frame, never a negative advance', () => {
    startGameLoop();
    harness.frames(2, FIXED_DT * 1000);

    harness.frame(0);

    expect(getDeltaTime()).toBe(0);
  });

  it('discards hidden-tab time on visibility restore', () => {
    startGameLoop();
    // One step plus an 8 ms leftover sitting in the accumulator.
    harness.frames(1, FIXED_DT * 1000 + 8);
    expect(getFixedStepState().accumulator).toBeGreaterThan(0.001);

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    try {
      document.dispatchEvent(new Event('visibilitychange'));

      // Leftover dropped, clock rebased: the next frame is an ordinary
      // 16.67 ms frame, not the hidden span.
      expect(getFixedStepState().accumulator).toBe(0);
      harness.frames(1, FIXED_DT * 1000);
      expect(getDeltaTime()).toBeGreaterThan(0.01);
      expect(getDeltaTime()).toBeLessThanOrEqual(MAX_FRAME_DELTA_SECONDS);
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
  });

  it('unsubscribes a fixed-step callback', () => {
    const fixed = vi.fn();
    const unsubscribe = onFixedUpdate(fixed);

    startGameLoop();
    harness.frames(2, FIXED_DT * 1000);
    expect(fixed).toHaveBeenCalledTimes(2);

    unsubscribe();
    harness.frames(2, FIXED_DT * 1000);
    expect(fixed).toHaveBeenCalledTimes(2);
  });
});
