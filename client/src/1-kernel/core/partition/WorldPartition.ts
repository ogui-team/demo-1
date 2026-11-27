// File: client/src/1-kernel/core/partition/WorldPartition.ts
//
// Milestone 20 — world partition grid cells + streaming-by-bounds + HLOD error
// metric (QEM stub). Pure.

import type { Vec3 } from '../geometry/Spline';

export interface CellCoord { cx: number; cz: number }

export function cellOf(x: number, z: number, cellSize: number): CellCoord {
  const s = Math.max(0.0001, cellSize);
  return { cx: Math.floor(x / s), cz: Math.floor(z / s) };
}

export function cellKey(cell: CellCoord): string { return `${cell.cx},${cell.cz}`; }

/** All cells overlapping an AABB (min/max world corners). */
export function cellsInBounds(min: Vec3, max: Vec3, cellSize: number): CellCoord[] {
  const s = Math.max(0.0001, cellSize);
  const minCell = cellOf(min.x, min.z, s);
  const maxCell = cellOf(max.x, max.z, s);
  const out: CellCoord[] = [];
  for (let cx = minCell.cx; cx <= maxCell.cx; cx++) {
    for (let cz = minCell.cz; cz <= maxCell.cz; cz++) out.push({ cx, cz });
  }
  return out;
}

export interface StreamCell { key: string; loaded: boolean }

/** Mark cells overlapping the bounds loaded, others unloaded (non-destructive). */
export function applyStreaming(cells: StreamCell[], min: Vec3, max: Vec3, cellSize: number): void {
  const active = new Set(cellsInBounds(min, max, cellSize).map(cellKey));
  for (const cell of cells) cell.loaded = active.has(cell.key);
}

/**
 * Quadric-Error-Metric-style collapse cost between two vertices (stub): the
 * squared distance. Real QEM accumulates the 4×4 quadric; this is the metric's
 * degenerate (point) case, deterministic and testable.
 */
export function qemError(a: Vec3, b: Vec3): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
}