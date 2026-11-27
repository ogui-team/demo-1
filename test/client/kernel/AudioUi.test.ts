// @vitest-environment happy-dom
//
// Milestone 17 (audio graph) + 21 (UI canvas layout).

import { describe, expect, it } from 'vitest';
import { attenuationGain, flexStack, resolveAnchorRect, weightedPick } from '@engine/1-kernel/core/public-api';

describe('AudioGraph', () => {
  it('attenuates to 1 at min, 0 at max', () => {
    const params = { curve: 'linear' as const, minDistance: 1, maxDistance: 10 };
    expect(attenuationGain(0.5, params)).toBe(1);
    expect(attenuationGain(20, params)).toBe(0);
    expect(attenuationGain(5.5, params)).toBeCloseTo(0.5, 5);
  });

  it('weighted pick is deterministic with a fixed rng', () => {
    const entries = [{ item: 'a', weight: 1 }, { item: 'b', weight: 0 }];
    expect(weightedPick(entries, () => 0.5)).toBe('a');
  });
});

describe('UiCanvas', () => {
  it('resolves anchor presets', () => {
    const parent = { width: 100, height: 100 };
    const child = { width: 20, height: 10 };
    expect(resolveAnchorRect('top-left', child, parent)).toMatchObject({ x: 0, y: 0 });
    expect(resolveAnchorRect('center', child, parent)).toMatchObject({ x: 40, y: 45 });
    expect(resolveAnchorRect('full-stretch', child, parent, 5)).toMatchObject({ x: 5, y: 5, width: 90, height: 90 });
  });

  it('stacks children horizontally with a gap', () => {
    const rects = flexStack('horizontal', [{ width: 10, height: 5 }, { width: 10, height: 5 }], 2);
    expect(rects[1]!.x).toBe(12);
  });
});