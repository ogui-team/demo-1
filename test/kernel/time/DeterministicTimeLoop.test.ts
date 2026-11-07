import { describe, expect, it } from 'vitest';
import {
  DeterministicTimeLoop,
  defaultTimeLoop,
  type TimeLoopAdvance,
  DEFAULT_TICK_RATE_HZ,
  FIXED_DELTA_TIME_SECONDS,
  MAX_FRAME_SKIP,
} from '../../../client/src/1-kernel/time/DeterministicTimeLoop';

const FIXED_DT = FIXED_DELTA_TIME_SECONDS;

describe('DeterministicTimeLoop — constants', () => {
  it('DEFAULT_TICK_RATE_HZ is 60', () => {
    expect(DEFAULT_TICK_RATE_HZ).toBe(60);
  });
  it('FIXED_DELTA_TIME_SECONDS is 1/60', () => {
    expect(FIXED_DELTA_TIME_SECONDS).toBeCloseTo(1 / 60, 10);
  });
  it('MAX_FRAME_SKIP is 3', () => {
    expect(MAX_FRAME_SKIP).toBe(3);
  });
});

describe('DeterministicTimeLoop — construction', () => {
  it('defaults to 60 Hz and zero accumulator', () => {
    const loop = new DeterministicTimeLoop();
    expect(loop.tickRateHz).toBeCloseTo(60, 6);
    expect(loop.fixedDeltaTimeSeconds).toBeCloseTo(FIXED_DT, 10);
    expect(loop.accumulatorSeconds).toBe(0);
    expect(loop.simulationTickCount).toBe(0);
    expect(loop.simulationTimeSeconds).toBe(0);
    expect(loop.alpha).toBe(0);
  });

  it('rejects invalid tick rate', () => {
    expect(() => new DeterministicTimeLoop({ tickRateHz: 0 })).toThrow();
    expect(() => new DeterministicTimeLoop({ tickRateHz: -5 })).toThrow();
    expect(() => new DeterministicTimeLoop({ tickRateHz: NaN as unknown as number })).toThrow();
  });

  it('accepts a custom tick rate', () => {
    const loop = new DeterministicTimeLoop({ tickRateHz: 120 });
    expect(loop.tickRateHz).toBeCloseTo(120, 6);
    expect(loop.fixedDeltaTimeSeconds).toBeCloseTo(1 / 120, 10);
  });

  it('accepts a custom maxFrameSkip', () => {
    const loop = new DeterministicTimeLoop({ maxFrameSkip: 1 });
    expect(() => new DeterministicTimeLoop({ maxFrameSkip: 0 })).not.toThrow(); // clamped to 1
  });
});

describe('DeterministicTimeLoop — advance', () => {
  it('runs exactly one fixed step per fixedDeltaTime of real time', () => {
    const loop = new DeterministicTimeLoop();
    const report = loop.advance(FIXED_DT);
    expect(report.steps).toBe(1);
    expect(report.droppedSteps).toBe(0);
    expect(report.simulationTick).toBe(1);
    expect(report.simulationTime).toBeCloseTo(FIXED_DT, 8);
    expect(report.accumulator).toBeCloseTo(0, 8);
    expect(report.alpha).toBeCloseTo(0, 8);
  });

  it('alpha grows linearly within a tick', () => {
    const loop = new DeterministicTimeLoop();
    loop.advance(FIXED_DT); // step 1 done, accumulator 0
    const half = loop.advance(FIXED_DT * 0.5);
    expect(half.steps).toBe(0);
    expect(half.alpha).toBeCloseTo(0.5, 8);
  });

  it('alpha clamps to [0, 1]', () => {
    const loop = new DeterministicTimeLoop();
    loop.advance(FIXED_DT); // step 1 done, accumulator 0
    const almostFull = loop.advance(FIXED_DT * 0.99);
    expect(almostFull.steps).toBe(0);
    expect(almostFull.alpha).toBeCloseTo(0.99, 8);
    // One more fixedDt fills the accumulator and is consumed as a step → alpha back to 0.
    const exact = loop.advance(FIXED_DT * 0.01);
    expect(exact.steps).toBe(1);
    expect(exact.alpha).toBeCloseTo(0, 8);
  });

  it('accumulates partial deltas across frames', () => {
    const loop = new DeterministicTimeLoop();
    loop.advance(FIXED_DT * 0.3);
    loop.advance(FIXED_DT * 0.3);
    const report = loop.advance(FIXED_DT * 0.4); // total 1.0 → one step
    expect(report.steps).toBe(1);
    expect(report.accumulator).toBeCloseTo(0, 8);
  });

  it('runs multiple steps when enough delta accumulates', () => {
    const loop = new DeterministicTimeLoop();
    const report = loop.advance(FIXED_DT * 2.5);
    expect(report.steps).toBe(2);
    expect(report.accumulator).toBeCloseTo(FIXED_DT * 0.5, 8);
    expect(report.alpha).toBeCloseTo(0.5, 8);
  });

  it('drops excess steps beyond maxFrameSkip (spiral-of-death guard)', () => {
    const loop = new DeterministicTimeLoop({ maxFrameSkip: 1 });
    const report = loop.advance(FIXED_DT * 10); // owes 10 steps, can run 1
    expect(report.steps).toBe(1);
    expect(report.droppedSteps).toBe(9);
    // accumulator capped at fixedDt
    expect(report.accumulator).toBeCloseTo(FIXED_DT, 8);
  });

  it('is deterministic: same deltas → same result', () => {
    const deltas = [FIXED_DT * 0.7, FIXED_DT * 0.7, FIXED_DT * 0.7];
    const runA = () => {
      const l = new DeterministicTimeLoop();
      const reports: TimeLoopAdvance[] = [];
      for (const d of deltas) reports.push(l.advance(d));
      return reports;
    };
    const a = runA();
    const b = runA();
    expect(a).toEqual(b);
  });

  it('stepOnce advances exactly one tick regardless of accumulator', () => {
    const loop = new DeterministicTimeLoop();
    const before = loop.simulationTickCount;
    const report = loop.stepOnce();
    expect(report.steps).toBe(1);
    expect(report.droppedSteps).toBe(0);
    expect(report.accumulator).toBe(0);
    expect(report.alpha).toBe(0);
    expect(report.simulationTick).toBe(before + 1);
  });
});

describe('DeterministicTimeLoop — advanceNow with injected time source', () => {
  it('measures delta from the time source', () => {
    let now = 0;
    const loop = new DeterministicTimeLoop({ timeSource: () => now });
    now += FIXED_DT;
    const report = loop.advanceNow();
    expect(report.steps).toBe(1);
    expect(report.simulationTick).toBe(1);
  });

  it('handles a frozen time source (delta 0)', () => {
    let now = 0;
    const loop = new DeterministicTimeLoop({ timeSource: () => now });
    const report = loop.advanceNow();
    expect(report.steps).toBe(0);
    expect(report.simulationTick).toBe(0);
  });
});

describe('DeterministicTimeLoop — reset', () => {
  it('resetAccumulator discards accumulator without stepping', () => {
    const loop = new DeterministicTimeLoop();
    loop.advance(FIXED_DT * 0.5);
    loop.resetAccumulator();
    expect(loop.accumulatorSeconds).toBe(0);
    expect(loop.alpha).toBe(0);
    expect(loop.simulationTickCount).toBe(0);
  });

  it('reset clears clock and accumulator', () => {
    const loop = new DeterministicTimeLoop();
    loop.advance(FIXED_DT * 3);
    loop.reset();
    expect(loop.accumulatorSeconds).toBe(0);
    expect(loop.simulationTickCount).toBe(0);
    expect(loop.simulationTimeSeconds).toBe(0);
  });
});

describe('DeterministicTimeLoop — singleton', () => {
  it('defaultTimeLoop is a DeterministicTimeLoop', () => {
    expect(defaultTimeLoop).toBeInstanceOf(DeterministicTimeLoop);
  });
});
