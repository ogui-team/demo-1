// File: client/src/1-kernel/core/nav/NavMesh.ts
//
// Milestone 18 — grid navmesh A* + behavior tree evaluator. Pure.
// The navmesh is a walkable grid (the Recast voxelization is a documented stub);
// the behavior tree is a recursive composite/decorator/task evaluator.

export interface GridPoint { x: number; z: number }
export type WalkGrid = boolean[][]; // [z][x] true = walkable

/** A* over a 4-neighbour walkable grid. Returns the path (excluding start) or null. */
export function findPath(grid: WalkGrid, start: GridPoint, goal: GridPoint): GridPoint[] | null {
  const height = grid.length;
  const width = grid[0]?.length ?? 0;
  const walkable = (x: number, z: number): boolean => x >= 0 && z >= 0 && x < width && z < height && grid[z]![x] === true;
  if (!walkable(start.x, start.z) || !walkable(goal.x, goal.z)) return null;

  const key = (x: number, z: number): string => `${x},${z}`;
  const open: Array<{ x: number; z: number; g: number; f: number }> = [{ ...start, g: 0, f: 0 }];
  const cameFrom = new Map<string, GridPoint>();
  const gScore = new Map<string, number>([[key(start.x, start.z), 0]]);

  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f);
    const current = open.shift()!;
    if (current.x === goal.x && current.z === goal.z) {
      const path: GridPoint[] = [];
      let node: GridPoint = { x: current.x, z: current.z };
      while (key(node.x, node.z) !== key(start.x, start.z)) {
        path.unshift(node);
        const prev = cameFrom.get(key(node.x, node.z));
        if (!prev) break;
        node = prev;
      }
      return path;
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = current.x + dx, nz = current.z + dz;
      if (!walkable(nx, nz)) continue;
      const tentative = current.g + 1;
      if (tentative < (gScore.get(key(nx, nz)) ?? Infinity)) {
        cameFrom.set(key(nx, nz), { x: current.x, z: current.z });
        gScore.set(key(nx, nz), tentative);
        const h = Math.abs(nx - goal.x) + Math.abs(nz - goal.z);
        open.push({ x: nx, z: nz, g: tentative, f: tentative + h });
      }
    }
  }
  return null;
}

// ─── Behavior tree ──────────────────────────────────────────────────────────

export type BehaviorStatus = 'success' | 'failure' | 'running';
export interface BehaviorNode { type: 'selector' | 'sequence' | 'parallel' | 'decorator' | 'task'; children?: BehaviorNode[]; task?: (bb: Map<string, unknown>) => BehaviorStatus }

export function tickNode(node: BehaviorNode, blackboard: Map<string, unknown>): BehaviorStatus {
  switch (node.type) {
    case 'task': return node.task ? node.task(blackboard) : 'success';
    case 'selector': {
      for (const child of node.children ?? []) {
        const status = tickNode(child, blackboard);
        if (status !== 'failure') return status;
      }
      return 'failure';
    }
    case 'sequence': {
      for (const child of node.children ?? []) {
        const status = tickNode(child, blackboard);
        if (status !== 'success') return status;
      }
      return 'success';
    }
    case 'parallel': {
      const statuses = (node.children ?? []).map((child) => tickNode(child, blackboard));
      if (statuses.every((s) => s === 'success')) return 'success';
      if (statuses.some((s) => s === 'failure')) return 'failure';
      return 'running';
    }
    case 'decorator': {
      const child = node.children?.[0];
      return child ? tickNode(child, blackboard) : 'success';
    }
  }
}
