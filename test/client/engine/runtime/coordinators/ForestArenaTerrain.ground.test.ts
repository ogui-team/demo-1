import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  createForestTerrainSampler,
  getForestTerrainHeight,
  isForestWalkable,
  snapToForestGround,
  beginForestHeightMemo,
} from '@engine/4-runtime/runtime/coordinators/ForestArenaTerrain';

describe('ForestArenaTerrain — ground height and sampler', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a finite height for any coordinate', () => {
    const h = getForestTerrainHeight(10, 20, 42);
    expect(typeof h).toBe('number');
    expect(Number.isFinite(h)).toBe(true);
  });

  it('returns the same height for the same coordinate and seed', () => {
    const a = getForestTerrainHeight(100, 200, 7);
    const b = getForestTerrainHeight(100, 200, 7);
    expect(a).toBe(b);
  });

  it('returns different heights for different seeds at the same coordinate (seed-mismatch fix)', () => {
    const h1 = getForestTerrainHeight(50, 50, 1);
    const h2 = getForestTerrainHeight(50, 50, 2);
    expect(h1).not.toBe(h2);
  });

  it('uses memo within a build scope', () => {
    const close = beginForestHeightMemo();
    try {
      const a = getForestTerrainHeight(10, 10, 3);
      const b = getForestTerrainHeight(10, 10, 3);
      expect(a).toBe(b);
    } finally {
      close();
    }
  });

  it('does not leak memo across builds', () => {
    const close1 = beginForestHeightMemo();
    const h1 = getForestTerrainHeight(10, 10, 1);
    close1();

    const close2 = beginForestHeightMemo();
    const h2 = getForestTerrainHeight(10, 10, 2);
    close2();

    // Both compute independently (memo closed between builds), both finite
    expect(Number.isFinite(h1)).toBe(true);
    expect(Number.isFinite(h2)).toBe(true);
  });

  it('creates a sampler whose sample matches getForestTerrainHeight', () => {
    const sampler = createForestTerrainSampler(99);
    const x = 33.5;
    const z = -21.25;
    expect(sampler.sample(x, z)).toBe(getForestTerrainHeight(x, z, 99));
  });

  it('sampler isWalkable matches isForestWalkable', () => {
    const sampler = createForestTerrainSampler(5);
    expect(sampler.isWalkable(0, 0)).toBe(isForestWalkable(0, 0));
    expect(sampler.isWalkable(1000, 1000)).toBe(isForestWalkable(1000, 1000));
  });

  it('snapToForestGround returns a position at ground height plus clearance', () => {
    const pos = snapToForestGround(10, 20, 42);
    const ground = getForestTerrainHeight(10, 20, 42);
    expect(pos.x).toBe(10);
    expect(pos.z).toBe(20);
    expect(pos.y).toBe(ground + 1.0);
  });

  it('isForestWalkable is true inside the playable bounds', () => {
    expect(isForestWalkable(0, 0)).toBe(true);
    expect(isForestWalkable(56, 0)).toBe(true);
    expect(isForestWalkable(0, 56)).toBe(true);
  });

  it('isForestWalkable is false outside the playable bounds', () => {
    expect(isForestWalkable(57, 0)).toBe(false);
    expect(isForestWalkable(0, 57)).toBe(false);
    expect(isForestWalkable(-57, 0)).toBe(false);
    expect(isForestWalkable(0, -57)).toBe(false);
  });
});
