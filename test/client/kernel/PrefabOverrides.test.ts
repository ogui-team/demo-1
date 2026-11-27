// @vitest-environment happy-dom
//
// Milestone 5 — prefab override diff: compute per-property overrides, apply them.

import { describe, expect, it } from 'vitest';
import { applyOverrides, computeOverrideDiff } from '@engine/1-kernel/core/public-api';

describe('PrefabOverrides', () => {
  it('emits an override for each differing leaf', () => {
    const base = { transform: { x: 0, y: 0 }, visible: true };
    const instance = { transform: { x: 5, y: 0 }, visible: true };
    const overrides = computeOverrideDiff(base, instance, 1, 'local_1');
    expect(overrides).toEqual([{ targetEntityLocalId: 'local_1', componentType: 1, propertyPath: 'transform.x', value: 5 }]);
  });

  it('applies overrides onto a target by path', () => {
    const target: Record<string, unknown> = { transform: { x: 0 } };
    applyOverrides(target, [{ targetEntityLocalId: 'e', componentType: 0, propertyPath: 'transform.x', value: 9 }]);
    expect((target.transform as { x: number }).x).toBe(9);
  });
});