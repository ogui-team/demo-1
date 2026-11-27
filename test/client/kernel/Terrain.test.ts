// @vitest-environment happy-dom
// Milestone 19 — heightmap brushes + splatmap painting.

import { describe, expect, it } from 'vitest';
import { Heightmap, Splatmap } from '@engine/1-kernel/core/public-api';

describe('Terrain', () => {
  it('raises terrain with a falloff brush', () => {
    const hm = new Heightmap(8, 8);
    hm.brush(4, 4, 2, 1, 'raise');
    expect(hm.getHeight(4, 4)).toBeGreaterThan(hm.getHeight(0, 0));
  });

  it('flattens toward a target height', () => {
    const hm = new Heightmap(8, 8);
    hm.setHeight(4, 4, 10);
    hm.brush(4, 4, 1, 1, 'flatten', 0);
    expect(hm.getHeight(4, 4)).toBeLessThan(10);
  });

  it('paints and reads splatmap weights', () => {
    const splat = new Splatmap(4, 3);
    splat.paint(1, 1, 2, 0.75);
    expect(splat.weightAt(1, 1, 2)).toBeCloseTo(0.75, 5);
    expect(splat.weightAt(0, 0, 2)).toBe(0);
  });
});