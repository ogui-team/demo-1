// @vitest-environment happy-dom
//
// Milestone 1 — SnapshotDiff: structural diff produces a minimal patch, and
// applyPatch round-trips it (the non-ECS serialized-data half of the engine).

import { describe, expect, it } from 'vitest';
import { applyPatch, diffSnapshots } from '@engine/1-kernel/core/public-api';

describe('SnapshotDiff', () => {
  it('round-trips a nested object', () => {
    const before = { name: 'hero', hp: 100, pos: { x: 0, y: 1, z: 2 } };
    const after = { name: 'hero', hp: 80, pos: { x: 5, y: 1, z: 2 } };
    const patch = diffSnapshots(before, after);
    expect(patch.length).toBeGreaterThan(0);
    expect(applyPatch(structuredClone(before), patch)).toEqual(after);
  });

  it('handles array add and remove', () => {
    const before = { items: [1, 2, 3] };
    const after = { items: [1, 3, 4] };
    const patch = diffSnapshots(before, after);
    expect(applyPatch(structuredClone(before), patch)).toEqual(after);
  });

  it('emits add / remove for new and deleted keys', () => {
    const before = { keep: 1, drop: 2 };
    const after = { keep: 1, added: 3 };
    const patch = diffSnapshots(before, after);
    expect(patch.some((op) => op.op === 'add' && op.path === '/added')).toBe(true);
    expect(patch.some((op) => op.op === 'remove' && op.path === '/drop')).toBe(true);
    expect(applyPatch(structuredClone(before), patch)).toEqual(after);
  });

  it('produces no patch for equal snapshots', () => {
    expect(diffSnapshots({ a: [1, 2] }, { a: [1, 2] })).toEqual([]);
  });
});