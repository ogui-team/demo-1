// @vitest-environment happy-dom
// Milestone 18 — grid A* pathfinding + behavior tree evaluation.

import { describe, expect, it } from 'vitest';
import { findPath, tickNode, type BehaviorNode, type WalkGrid } from '@engine/1-kernel/core/public-api';

describe('NavMesh', () => {
  it('finds a path around an obstacle on a walkable grid', () => {
    const grid: WalkGrid = [
      [true, true, true],
      [false, false, true],
      [true, true, true],
    ];
    const path = findPath(grid, { x: 0, z: 0 }, { x: 2, z: 2 });
    expect(path).not.toBeNull();
    expect(path!.length).toBeGreaterThan(0);
  });

  it('returns null when start or goal is unwalkable', () => {
    const grid: WalkGrid = [[false, true], [true, true]];
    expect(findPath(grid, { x: 0, z: 0 }, { x: 1, z: 1 })).toBeNull();
  });

  it('evaluates a sequence that short-circuits on failure', () => {
    const tree: BehaviorNode = { type: 'sequence', children: [
      { type: 'task', task: () => 'success' },
      { type: 'task', task: () => 'failure' },
      { type: 'task', task: () => 'success' },
    ] };
    expect(tickNode(tree, new Map())).toBe('failure');
  });
});