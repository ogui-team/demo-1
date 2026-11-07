// File: test/kernel/procedural/WorldSeedGenerator.test.ts
import { describe, expect, it } from 'vitest';
import { WorldSeedGenerator } from '../../../client/src/1-kernel/procedural/WorldSeedGenerator';

describe('WorldSeedGenerator', () => {
  it('exposes the master seed', () => {
    const gen = new WorldSeedGenerator(12345);
    expect(gen.seed).toBe(12345);
  });

  it('is deterministic: same seed → identical outputs', () => {
    const a = new WorldSeedGenerator(424242);
    const b = new WorldSeedGenerator(424242);

    expect(a.noise2D(10, 20)).toBe(b.noise2D(10, 20));
    expect(a.noise2D(10, 20, 6, 0.7, 2.5)).toBe(b.noise2D(10, 20, 6, 0.7, 2.5));

    const la = a.getChunkLayout(3, 7);
    const lb = b.getChunkLayout(3, 7);
    expect(la).toEqual(lb);

    const da = a.getDungeonGraph('catacombs');
    const db = b.getDungeonGraph('catacombs');
    expect(da).toEqual(db);

    const la2 = a.getLootSeed('boss_chest');
    const lb2 = b.getLootSeed('boss_chest');
    expect(la2).toEqual(lb2);

    const sa = a.getSpawnDistribution('verdant_deep');
    const sb = b.getSpawnDistribution('verdant_deep');
    expect(sa).toEqual(sb);
  });

  it('different domains produce different sub-seeds', () => {
    const gen = new WorldSeedGenerator(424242);
    const d1 = gen.deriveSubSeed('terrain', 7);
    const d2 = gen.deriveSubSeed('loot', 7);
    const d3 = gen.deriveSubSeed('mob', 7);
    expect(d1).not.toBe(d2);
    expect(d2).not.toBe(d3);
    expect(d1).not.toBe(d3);
  });

  it('noise varies across coordinates', () => {
    const gen = new WorldSeedGenerator(1);
    let differs = false;
    const first = gen.noise2D(0.3, 0.7);
    for (let cx = 0; cx < 10; cx += 1) {
      for (let cz = 0; cz < 10; cz += 1) {
        if (gen.noise2D(cx + 0.3, cz + 0.7) !== first) { differs = true; break; }
      }
      if (differs) break;
    }
    expect(differs).toBe(true);
  });

  it('noise2D stays within [0, 1]', () => {
    const gen = new WorldSeedGenerator(7);
    for (let cx = -50; cx < 50; cx += 5) {
      for (let cz = -50; cz < 50; cz += 5) {
        const v = gen.noise2D(cx, cz);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });

  it('noise2D respects octaves/persistence/lacunarity', () => {
    const gen = new WorldSeedGenerator(7);
    const a = gen.noise2D(10, 10, 1, 0.5, 2.0);
    const b = gen.noise2D(10, 10, 4, 0.5, 2.0);
    expect(typeof a).toBe('number');
    expect(typeof b).toBe('number');
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(1);
    expect(b).toBeLessThanOrEqual(1);
  });

  it('deriveSubSeed is deterministic per (domain, index)', () => {
    const gen = new WorldSeedGenerator(555);
    const a1 = gen.deriveSubSeed('terrain', 3);
    const a2 = gen.deriveSubSeed('terrain', 3);
    expect(a1).toBe(a2);

    const b1 = gen.deriveSubSeed('loot', 3);
    const b2 = gen.deriveSubSeed('loot', 3);
    expect(b1).toBe(b2);
    expect(a1).not.toBe(b1); // different domains differ
  });

  it('createRNG is deterministic per (domain, index)', () => {
    const gen = new WorldSeedGenerator(555);
    const r1 = gen.createRNG('scatter', 7);
    const r2 = gen.createRNG('scatter', 7);
    for (let i = 0; i < 10; i += 1) {
      expect(r1.nextFloat()).toBe(r2.nextFloat());
    }
  });

  it('getChunkLayout returns sane bounds', () => {
    const gen = new WorldSeedGenerator(999);
    for (let cx = -3; cx < 3; cx += 1) {
      for (let cz = -3; cz < 3; cz += 1) {
        const c = gen.getChunkLayout(cx, cz);
        expect(c.chunkX).toBe(cx);
        expect(c.chunkZ).toBe(cz);
        expect(c.elevation).toBeGreaterThanOrEqual(0);
        expect(c.elevation).toBeLessThanOrEqual(1);
        expect(c.moisture).toBeGreaterThanOrEqual(0);
        expect(c.moisture).toBeLessThanOrEqual(1);
        expect(c.temperature).toBeGreaterThanOrEqual(0);
        expect(c.temperature).toBeLessThanOrEqual(1);
        expect(c.treeDensity).toBeGreaterThanOrEqual(0);
        expect(c.treeDensity).toBeLessThanOrEqual(1);
        expect(c.rockDensity).toBeGreaterThanOrEqual(0);
        expect(c.rockDensity).toBeLessThanOrEqual(1);
        expect(typeof c.featureSeed).toBe('number');
      }
    }
  });

  it('getDungeonGraph structure is sane', () => {
    const gen = new WorldSeedGenerator(123);
    for (let d = 0; d < 5; d += 1) {
      const g = gen.getDungeonGraph(`dungeon_${d}`);
      expect(g.dungeonId).toBe(`dungeon_${d}`);
      expect(g.roomCount).toBeGreaterThanOrEqual(1);
      expect(g.roomCount).toBeLessThanOrEqual(12);
      expect(g.roomRadii).toHaveLength(g.roomCount);
      expect(g.roomPositions).toHaveLength(g.roomCount * 2);
      expect(g.adjacency.length % 2).toBe(0);
      // every edge references valid rooms
      for (let i = 0; i < g.adjacency.length; i += 2) {
        expect(g.adjacency[i]).toBeLessThan(g.roomCount);
        expect(g.adjacency[i + 1]).toBeLessThan(g.roomCount);
      }
      // every room radius in (0, 0.12]
      for (const r of g.roomRadii) {
        expect(r).toBeGreaterThan(0);
        expect(r).toBeLessThanOrEqual(0.12);
      }
    }
  });

  it('getLootSeed returns sane values', () => {
    const gen = new WorldSeedGenerator(777);
    for (let i = 0; i < 10; i += 1) {
      const l = gen.getLootSeed(`encounter_${i}`);
      expect(l.encounterId).toBe(`encounter_${i}`);
      expect(l.rarityBias).toBeGreaterThanOrEqual(0);
      expect(l.rarityBias).toBeLessThanOrEqual(1);
      expect(l.itemCount).toBeGreaterThanOrEqual(1);
      expect(l.itemCount).toBeLessThanOrEqual(6);
      expect(typeof l.seed).toBe('number');
    }
  });

  it('getSpawnDistribution returns sane values', () => {
    const gen = new WorldSeedGenerator(31337);
    for (let i = 0; i < 5; i += 1) {
      const s = gen.getSpawnDistribution(`zone_${i}`);
      expect(s.zoneId).toBe(`zone_${i}`);
      expect(s.mobCount).toBeGreaterThanOrEqual(2);
      expect(s.mobCount).toBeLessThanOrEqual(12);
      expect(s.spawnRadius).toBeGreaterThanOrEqual(8);
      expect(s.spawnRadius).toBeLessThanOrEqual(20);
      expect(s.archetypeWeights).toHaveLength(5);
      let total = 0;
      for (const w of s.archetypeWeights) {
        expect(w).toBeGreaterThanOrEqual(0);
        expect(w).toBeLessThanOrEqual(1);
        total += w;
      }
      expect(total).toBeCloseTo(1, 6);
    }
  });

  it('permutation table is stable', () => {
    const a = new WorldSeedGenerator(42);
    const b = new WorldSeedGenerator(42);
    expect(a.permutation.length).toBe(512);
    for (let i = 0; i < 512; i += 1) {
      expect(a.permutation[i]).toBe(b.permutation[i]);
    }
  });
});
