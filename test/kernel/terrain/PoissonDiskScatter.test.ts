import { describe, expect, it } from 'vitest';
import { poissonDiskScatter } from '../../../client/src/1-kernel/terrain/PoissonDiskScatter';
import { WorldSeed } from '../../../client/src/0-foundation/public-api';

beforeEach(() => {
  WorldSeed._resetForTesting();
});

describe('PoissonDiskScatter', () => {
  it('keeps every point inside the domain', () => {
    const pts = poissonDiskScatter({ width: 100, height: 100, radius: 4, seedIndex: 0 });
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(100);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(100);
    }
  });

  it('enforces the minimum radius between every pair', () => {
    const radius = 6;
    const pts = poissonDiskScatter({ width: 200, height: 200, radius, seedIndex: 1 });
    const rSq = radius * radius;
    for (let i = 0; i < pts.length; i += 1) {
      for (let j = i + 1; j < pts.length; j += 1) {
        const dx = pts[i].x - pts[j].x;
        const dy = pts[i].y - pts[j].y;
        expect(dx * dx + dy * dy).toBeGreaterThanOrEqual(rSq * 0.999); // floating tolerance
      }
    }
  });

  it('is deterministic: same seed → identical points', () => {
    WorldSeed.setSeed(424242);
    const a = poissonDiskScatter({ width: 100, height: 100, radius: 5, seedKind: 'scatter', seedIndex: 7 });
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(424242);
    const b = poissonDiskScatter({ width: 100, height: 100, radius: 5, seedKind: 'scatter', seedIndex: 7 });
    expect(a).toHaveLength(b.length);
    for (let i = 0; i < a.length; i += 1) {
      expect(a[i].x).toBe(b[i].x);
      expect(a[i].y).toBe(b[i].y);
    }
  });

  it('is deterministic WITHOUT an explicit world seed (createRNG derives its own)', () => {
    WorldSeed._resetForTesting();
    const a = poissonDiskScatter({ width: 100, height: 100, radius: 5, seedKind: 'scatter', seedIndex: 7 });
    WorldSeed._resetForTesting();
    const b = poissonDiskScatter({ width: 100, height: 100, radius: 5, seedKind: 'scatter', seedIndex: 7 });
    expect(a).toHaveLength(b.length);
    for (let i = 0; i < a.length; i += 1) {
      expect(a[i].x).toBe(b[i].x);
      expect(a[i].y).toBe(b[i].y);
    }
  });

  it('produces different points for different seedIndex', () => {
    const a = poissonDiskScatter({ width: 200, height: 200, radius: 8, seedIndex: 0 });
    const b = poissonDiskScatter({ width: 200, height: 200, radius: 8, seedIndex: 999 });
    expect(a).not.toEqual(b);
  });

  it('respects maxPoints cap', () => {
    const pts = poissonDiskScatter({ width: 1000, height: 1000, radius: 1, maxPoints: 10, seedIndex: 0 });
    expect(pts.length).toBeLessThanOrEqual(10);
  });

  it('returns empty-ish result when radius exceeds domain', () => {
    const pts = poissonDiskScatter({ width: 10, height: 10, radius: 100, seedIndex: 0 });
    expect(pts.length).toBeGreaterThanOrEqual(1);
    expect(pts.length).toBeLessThanOrEqual(2);
  });

  it('throws on invalid radius', () => {
    expect(() => poissonDiskScatter({ width: 100, height: 100, radius: 0, seedIndex: 0 })).toThrow(/radius/);
    expect(() => poissonDiskScatter({ width: 100, height: 100, radius: -1, seedIndex: 0 })).toThrow(/radius/);
  });

  it('throws on invalid domain', () => {
    expect(() => poissonDiskScatter({ width: 0, height: 100, radius: 4, seedIndex: 0 })).toThrow(/width/);
    expect(() => poissonDiskScatter({ width: 100, height: -5, radius: 4, seedIndex: 0 })).toThrow(/height/);
  });
});
