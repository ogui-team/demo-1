import { describe, expect, it } from 'vitest';
import { WorldSeed, type WorldSeedKind } from '../../client/src/0-foundation/foundation/WorldSeed';

beforeEach(() => {
  // WorldSeed is module-scoped global state; reset between tests so they are
  // independent regardless of execution order.
  (WorldSeed as { _resetForTesting(): void })._resetForTesting();
});

describe('WorldSeed — central deterministic world seed', () => {
  it('starts without a seed', () => {
    expect(WorldSeed.hasSeed()).toBe(false);
    expect(WorldSeed.getSeed()).toBeNull();
  });

  it('setSeed installs and getSeed reads it back', () => {
    WorldSeed.setSeed(424242);
    expect(WorldSeed.hasSeed()).toBe(true);
    expect(WorldSeed.getSeed()).toBe(424242);
  });

  it('derive is deterministic for the same (seed, kind, index)', () => {
    WorldSeed.setSeed(777);
    const a = WorldSeed.derive('terrain', 3);
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(777);
    const b = WorldSeed.derive('terrain', 3);
    expect(a).toBe(b);
    expect(typeof a).toBe('number');
    expect(a >>> 0).toBe(a); // 32-bit
  });

  it('derive differs across kinds and indices', () => {
    WorldSeed.setSeed(777);
    const values = new Set([
      WorldSeed.derive('terrain', 0),
      WorldSeed.derive('scatter', 0),
      WorldSeed.derive('terrain', 1),
      WorldSeed.derive('loot', 5),
    ]);
    expect(values.size).toBe(4); // all four derivations differ
  });

  it('derive is independent of derivation order', () => {
    WorldSeed.setSeed(123);
    const direct = WorldSeed.derive('mob', 9);

    WorldSeed._resetForTesting();
    WorldSeed.setSeed(123);
    WorldSeed.derive('weather', 1);
    WorldSeed.derive('structure', 2);
    const afterOthers = WorldSeed.derive('mob', 9);

    expect(afterOthers).toBe(direct);
  });

  it('createRNG yields the same sequence for the same (seed, kind, index)', () => {
    WorldSeed.setSeed(555);
    const a = WorldSeed.createRNG('scatter', 2);
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(555);
    const b = WorldSeed.createRNG('scatter', 2);

    for (let i = 0; i < 10; i += 1) {
      expect(a.next()).toBe(b.next());
      expect(a.nextFloat()).toBeCloseTo(b.nextFloat(), 12);
    }
  });

  it('createRNG is an independent fork: advancing one does not affect another', () => {
    WorldSeed.setSeed(555);
    const a = WorldSeed.createRNG('scatter', 2);
    const b = WorldSeed.createRNG('scatter', 2);

    const aFirst = a.next();
    const bFirst = b.next();
    expect(bFirst).toBe(aFirst); // same seed -> same starting value

    // Advance a several times; b's stream must be untouched.
    a.next();
    a.next();
    a.next();

    // b's next value continues b's own sequence from bFirst.
    const ref = WorldSeed.createRNG('scatter', 2);
    ref.next(); // consume bFirst-equivalent
    expect(b.next()).toBe(ref.next()); // b's 2nd value == a fresh generator's 2nd value
  });

  it('createRNG derived seeds differ from the base seed', () => {
    WorldSeed.setSeed(1);
    const derived = WorldSeed.derive('terrain', 0);
    // A derived sub-seed should not trivially equal the base (sanity, not a
    // cryptographic guarantee).
    expect(derived).not.toBe(1);
  });

  it('setSeed throws once generation has begun (freeze)', () => {
    WorldSeed.setSeed(99);
    WorldSeed.derive('terrain', 0); // freezes

    expect(() => WorldSeed.setSeed(100)).toThrow(/frozen/);
  });

  it('derive throws when no seed has been set', () => {
    expect(() => WorldSeed.derive('terrain', 0)).toThrow(/no seed/);
  });

  it('createRNG throws when no seed has been set', () => {
    expect(() => WorldSeed.createRNG('terrain', 0)).toThrow(/no seed/);
  });

  it('accepts any string as a kind (string union is open)', () => {
    WorldSeed.setSeed(5);
    const kind: WorldSeedKind = 'custom-biome';
    expect(typeof WorldSeed.derive(kind, 0)).toBe('number');
    expect(typeof WorldSeed.createRNG(kind, 0).nextFloat()).toBe('number');
  });
});
