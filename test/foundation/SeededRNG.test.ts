import { describe, expect, it } from 'vitest';
import { SeededRNG } from '../../client/src/0-foundation/math/SeededRNG';

describe('SeededRNG — deterministic xorshift32', () => {
  it('produces the same sequence for the same seed', () => {
    const a = SeededRNG.fromSeed(12345);
    const b = SeededRNG.fromSeed(12345);

    expect(a.next()).toBe(b.next());
    expect(a.nextFloat()).toBeCloseTo(b.nextFloat(), 12);
    expect(a.nextInt(0, 100)).toBe(b.nextInt(0, 100));
    expect(a.nextBoolean()).toBe(b.nextBoolean());
  });

  it('produces different sequences for different seeds', () => {
    const a = SeededRNG.fromSeed(1);
    const b = SeededRNG.fromSeed(2);

    let differs = false;
    for (let i = 0; i < 64; i += 1) {
      if (a.next() !== b.next()) { differs = true; break; }
    }
    expect(differs).toBe(true);
  });

  it('nextFloat stays inside [0, 1)', () => {
    const rng = SeededRNG.fromSeed(7);
    for (let i = 0; i < 1000; i += 1) {
      const v = rng.nextFloat();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('nextInt stays inside [min, max] inclusive', () => {
    const rng = SeededRNG.fromSeed(7);
    for (let i = 0; i < 500; i += 1) {
      const v = rng.nextInt(-5, 5);
      expect(v).toBeGreaterThanOrEqual(-5);
      expect(v).toBeLessThanOrEqual(5);
      expect(Number.isInteger(v)).toBe(true);
    }
  });

  it('nextInt handles min > max by swapping', () => {
    const rng = SeededRNG.fromSeed(7);
    const v = rng.nextInt(10, 0);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(10);
  });

  it('rejects seed 0 (fixed point) via a non-zero default', () => {
    const a = SeededRNG.fromSeed(0);
    const b = SeededRNG.fromSeed(0x9e3779b9);
    // Same effective seed -> same sequence.
    expect(a.next()).toBe(b.next());
  });

  it('fork produces an independent copy of one moment in the stream', () => {
    const rng = SeededRNG.fromSeed(42);
    rng.next(); // consume V1, both rng and fork start from post-V1

    const fork = rng.fork(); // fork is a copy at rng's current moment

    // Both produce identical streams from the fork point.
    expect(fork.next()).toBe(rng.next()); // V2 === V2
    expect(fork.next()).toBe(rng.next()); // V3 === V3

    // Advancing the fork must not disturb the original.
    fork.next();
    fork.next(); // fork now at post-V5

    const ref = SeededRNG.fromSeed(42);
    ref.next(); ref.next(); ref.next(); // ref at post-V3
    expect(rng.next()).toBe(ref.next()); // rng's V4 unchanged by fork's advances
  });

  it('reset restarts the sequence from a new seed', () => {
    const rng = SeededRNG.fromSeed(1);
    const before = rng.next();
    rng.reset(2);
    const after = rng.next();
    expect(after).not.toBe(before);
    expect(SeededRNG.fromSeed(2).next()).toBe(after);
  });

  it('getState exposes the raw 32-bit state', () => {
    const rng = SeededRNG.fromSeed(1);
    rng.next();
    expect(typeof rng.getState()).toBe('number');
    expect(rng.getState() >>> 0).toBe(rng.getState());
  });
});
