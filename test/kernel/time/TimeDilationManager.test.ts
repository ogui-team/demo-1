import { describe, expect, it } from 'vitest';
import { TimeDilationManager } from '../../../client/src/1-kernel/time/TimeDilationManager';
import { FIXED_DELTA_TIME_SECONDS } from '../../../client/src/1-kernel/time/DeterministicTimeLoop';

describe('TimeDilationManager — construction', () => {
  it('defaults to scale 1.0, not paused', () => {
    const m = new TimeDilationManager();
    expect(m.timeScale).toBe(1);
    expect(m.isPaused).toBe(false);
    expect(m.minTimeScaleValue).toBe(0);
    expect(m.maxTimeScaleValue).toBe(8);
  });

  it('accepts custom bounds', () => {
    const m = new TimeDilationManager({ minTimeScale: 0.1, maxTimeScale: 2 });
    expect(m.minTimeScaleValue).toBe(0.1);
    expect(m.maxTimeScaleValue).toBe(2);
  });

  it('rejects invalid bounds', () => {
    expect(() => new TimeDilationManager({ minTimeScale: -1 })).toThrow();
    expect(() => new TimeDilationManager({ maxTimeScale: 0 })).toThrow();
    expect(() => new TimeDilationManager({ minTimeScale: 2, maxTimeScale: 1 })).toThrow();
  });
});

describe('TimeDilationManager — setTimeScale', () => {
  it('clamps to bounds', () => {
    const m = new TimeDilationManager({ minTimeScale: 0.5, maxTimeScale: 2 });
    m.setTimeScale(10);
    expect(m.timeScale).toBe(2);
    expect(m.isPaused).toBe(false);

    m.setTimeScale(0.1);
    expect(m.timeScale).toBe(0.5);

    m.setTimeScale(0);
    expect(m.timeScale).toBe(0.5); // clamped to min 0.5, not paused
    expect(m.isPaused).toBe(false);
  });

  it('0 scale pauses when within bounds', () => {
    const m = new TimeDilationManager(); // min 0
    m.setTimeScale(0);
    expect(m.timeScale).toBe(0);
    expect(m.isPaused).toBe(true);
  });
});

describe('TimeDilationManager — pause / resume / toggle', () => {
  it('pause sets scale to 0 and remembers previous', () => {
    const m = new TimeDilationManager();
    m.setTimeScale(3);
    m.pause();
    expect(m.isPaused).toBe(true);
    expect(m.timeScale).toBe(0);
    expect(m.dilate(1)).toBe(0);

    m.resume();
    expect(m.isPaused).toBe(false);
    expect(m.timeScale).toBe(3);
  });

  it('resume when not paused is a no-op', () => {
    const m = new TimeDilationManager();
    m.resume();
    expect(m.timeScale).toBe(1);
  });

  it('togglePause flips state', () => {
    const m = new TimeDilationManager();
    expect(m.togglePause()).toBe(true);
    expect(m.isPaused).toBe(true);
    expect(m.togglePause()).toBe(false);
    expect(m.isPaused).toBe(false);
  });

  it('setTimeScale after pause uses new scale on resume', () => {
    const m = new TimeDilationManager();
    m.pause();
    m.setTimeScale(2); // while paused: records _scaleBeforePause = 2 but timeScale stays 0
    expect(m.isPaused).toBe(true);
    expect(m.timeScale).toBe(0);
    m.resume();
    expect(m.timeScale).toBe(2);
  });

  it('reset returns to scale 1 un-paused', () => {
    const m = new TimeDilationManager();
    m.setTimeScale(0.25);
    m.pause();
    m.reset();
    expect(m.timeScale).toBe(1);
    expect(m.isPaused).toBe(false);
  });
});

describe('TimeDilationManager — dilate', () => {
  it('dilates by time scale', () => {
    const m = new TimeDilationManager();
    m.setTimeScale(0.5);
    expect(m.dilate(1)).toBeCloseTo(0.5, 8);
    expect(m.dilate(0.1)).toBeCloseTo(0.05, 8);

    m.setTimeScale(2);
    expect(m.dilate(1)).toBeCloseTo(2, 8);
  });

  it('returns 0 when paused', () => {
    const m = new TimeDilationManager();
    m.pause();
    expect(m.dilate(100)).toBe(0);
    expect(m.dilate(1)).toBe(0);
  });

  it('clamps negative deltas to 0', () => {
    const m = new TimeDilationManager();
    expect(m.dilate(-5)).toBe(0);
  });

  it('treats non-finite as 0', () => {
    const m = new TimeDilationManager();
    expect(m.dilate(NaN)).toBe(0);
    expect(m.dilate(Infinity)).toBe(0);
  });
});

describe('TimeDilationManager — dilateToFixedSteps', () => {
  it('returns dilated seconds, steps and remainder', () => {
    const m = new TimeDilationManager();
    const fixedDt = FIXED_DELTA_TIME_SECONDS;
    const r = m.dilateToFixedSteps(0.1, fixedDt);
    expect(r.fixedSteps).toBe(Math.floor(0.1 / fixedDt));
    expect(r.dilatedSeconds).toBeCloseTo(0.1, 8);
    expect(r.remainderSeconds).toBeCloseTo(0.1 - r.fixedSteps * fixedDt, 8);
  });

  it('returns zero steps when paused', () => {
    const m = new TimeDilationManager();
    m.pause();
    const r = m.dilateToFixedSteps(1, 1 / 60);
    expect(r.dilatedSeconds).toBe(0);
    expect(r.fixedSteps).toBe(0);
    expect(r.remainderSeconds).toBe(0);
  });
});
