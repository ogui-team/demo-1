// File: client/src/1-kernel/terrain/PoissonDiskScatter.ts
// Phase 2 / P1 — Terrain Editing Tools Core.
//
// Deterministic Poisson-disk sampling for even vegetation / object placement.
// Bridson's algorithm with a grid spatial hash (cell size = r / sqrt(2)) for
// O(1) neighbour queries, seeded through WorldSeed so the same zone always
// scatters identically on client and server.
//
// Design rules:
//  - Data-driven only: pure math, returns {x, y} points. No render, DOM, or
//    three.js imports.
//  - Deterministic: the RNG comes from WorldSeed.createRNG(kind, index), so a
//    given (kind, index) yields the identical point set every time.
//  - All distances are squared comparisons — no sqrt in the hot path.

import { WorldSeed, type WorldSeedKind } from '@engine/0-foundation/public-api';
import { SeededRNG } from '@engine/0-foundation/math/SeededRNG';

export interface PoissonPoint {
  readonly x: number;
  readonly y: number;
}

export interface PoissonDiskScatterOptions {
  /** Width of the rectangular domain (x in [0, width]). Default 100. */
  width?: number;
  /** Height of the rectangular domain (y in [0, height]). Default 100. */
  height?: number;
  /** Minimum distance between any two points. Default 4. */
  radius?: number;
  /** Max placement attempts per active point before retiring it. Default 30. */
  maxTries?: number;
  /** Optional cap on total points emitted. */
  maxPoints?: number;
  /** WorldSeed domain kind. Default 'scatter'. */
  seedKind?: WorldSeedKind;
  /** WorldSeed domain index. Default 0. */
  seedIndex?: number;
}

const DEFAULT_WIDTH = 100;
const DEFAULT_HEIGHT = 100;
const DEFAULT_RADIUS = 4;
const DEFAULT_MAX_TRIES = 30;

const SQRT2 = Math.sqrt(2);

/**
 * Generate a Poisson-disk point set.
 *
 * Points are guaranteed to be at least `radius` apart, and are distributed
 * as evenly as the domain allows without clustering. The result is fully
 * deterministic for the same (seedKind, seedIndex, options).
 *
 * @param options Domain size, radius, attempt budget, and WorldSeed keying.
 * @returns Array of {x, y} points within the domain.
 */
export function poissonDiskScatter(options: PoissonDiskScatterOptions = {}): PoissonPoint[] {
  const width = options.width ?? DEFAULT_WIDTH;
  const height = options.height ?? DEFAULT_HEIGHT;
  const radius = options.radius ?? DEFAULT_RADIUS;
  const maxTries = options.maxTries ?? DEFAULT_MAX_TRIES;
  const maxPoints = options.maxPoints;
  const seedKind = options.seedKind ?? 'scatter';
  const seedIndex = options.seedIndex ?? 0;

  if (!Number.isFinite(width) || width <= 0) {
    throw new RangeError('[PoissonDiskScatter] width must be > 0');
  }
  if (!Number.isFinite(height) || height <= 0) {
    throw new RangeError('[PoissonDiskScatter] height must be > 0');
  }
  if (!Number.isFinite(radius) || radius <= 0) {
    throw new RangeError('[PoissonDiskScatter] radius must be > 0');
  }

  const cellSize = radius / SQRT2;
  const cols = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const radiusSq = radius * radius;

  // Grid: each cell holds at most one point index (or -1 when empty).
  const grid: Int32Array = new Int32Array(cols * rows);
  grid.fill(-1);

  const points: PoissonPoint[] = [];
  const active: number[] = []; // indices into `points` still able to spawn

  const rng: SeededRNG = WorldSeed.hasSeed()
    ? WorldSeed.createRNG(seedKind, seedIndex)
    : SeededRNG.fromSeed(0x9e3779b9 ^ (seedIndex >>> 0));

  const tooClose = (px: number, py: number): boolean => {
    const col0 = Math.floor((px - radius) / cellSize);
    const col1 = Math.floor((px + radius) / cellSize);
    const row0 = Math.floor((py - radius) / cellSize);
    const row1 = Math.floor((py + radius) / cellSize);
    for (let row = row0; row <= row1; row += 1) {
      if (row < 0 || row >= rows) continue;
      for (let col = col0; col <= col1; col += 1) {
        if (col < 0 || col >= cols) continue;
        const idx = grid[row * cols + col];
        if (idx === -1) continue;
        const p = points[idx];
        const dx = p.x - px;
        const dy = p.y - py;
        if (dx * dx + dy * dy < radiusSq) return true;
      }
    }
    return false;
  };

  const insert = (px: number, py: number): void => {
    points.push({ x: px, y: py });
    active.push(points.length - 1);
    const col = Math.floor(px / cellSize);
    const row = Math.floor(py / cellSize);
    grid[row * cols + col] = points.length - 1;
  };

  // Seed with the first point at a deterministic location inside the domain.
  insert(rng.nextFloat() * width, rng.nextFloat() * height);

  while (active.length > 0) {
    // Pick a random active point.
    const ai = Math.floor(rng.nextFloat() * active.length);
    const baseIdx = active[ai];
    const base = points[baseIdx];

    let placed = false;
    for (let t = 0; t < maxTries; t += 1) {
      // Uniform point in the annulus [radius, 2*radius] around `base`.
      const a = rng.nextFloat() * 2 * Math.PI;
      const r = radius + rng.nextFloat() * radius; // [radius, 2r)
      const cx = base.x + Math.cos(a) * r;
      const cy = base.y + Math.sin(a) * r;

      // Must lie inside the domain.
      if (cx < 0 || cx > width || cy < 0 || cy > height) continue;
      if (tooClose(cx, cy)) continue;

      insert(cx, cy);
      placed = true;
      break;
    }

    if (!placed) {
      // Exhausted attempts: retire this point. Swap-remove from active.
      const last = active.pop()!;
      if (last !== baseIdx) {
        active[ai] = last;
      }
    }

    if (maxPoints !== undefined && points.length >= maxPoints) break;
  }

  return points;
}

export { poissonDiskScatter as scatterPoissonDisk };
