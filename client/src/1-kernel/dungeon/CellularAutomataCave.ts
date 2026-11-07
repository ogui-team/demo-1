/**
 * CellularAutomataCave — organic cave/cavern generator via Cellular Automata.
 *
 * Starts from random noise, iterates a life-like rule (cell becomes wall if it
 * has >= wallLimit wall neighbors), applies smoothing passes, pads walls at the
 * edges, then runs a flood-fill connectivity pass so no isolated pockets
 * remain (smaller enclosed regions are either filled or connected to the
 * largest region).
 *
 * Deterministic given a `WorldSeed`/`SeededRNG`. Output is plain serializable
 * tile data — safe for server/client multiplayer sync.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { WorldSeed, type WorldSeedKind, SeededRNG } from '@engine/0-foundation/public-api';

export type CaveTile = 0 | 1; // 0 = wall, 1 = floor

export interface CaveRegion {
  readonly id: string;
  readonly cells: ReadonlyArray<{ x: number; y: number }>;
  readonly size: number;
}

export interface CellularAutomataCaveResult {
  readonly seed: number;
  readonly width: number;
  readonly height: number;
  /** 2D tile grid [y][x], 0 = wall, 1 = floor. */
  readonly tiles: ReadonlyArray<ReadonlyArray<CaveTile>>;
  /** Connected floor regions after flood fill (largest first). */
  readonly regions: ReadonlyArray<CaveRegion>;
  readonly start: { x: number; y: number };
  readonly exit: { x: number; y: number };
}

export interface CellularAutomataOptions {
  /** WorldSeed domain kind. Default 'dungeon_cave'. */
  readonly seedKind?: WorldSeedKind;
  /** Derivation index. Default 0. */
  readonly index?: number;
  /** Map width in tiles. Default 60. */
  readonly width?: number;
  /** Map height in tiles. Default 40. */
  readonly height?: number;
  /** Initial wall probability 0..1. Default 0.45. */
  readonly wallChance?: number;
  /** Number of CA iterations. Default 4. */
  readonly iterations?: number;
  /** A cell becomes wall if neighbor wall count >= this. Default 4. */
  readonly wallLimit?: number;
  /** Number of smoothing passes after iterations. Default 2. */
  readonly smoothPasses?: number;
  /** Pad walls around map border (1 cell thick). Default true. */
  readonly borderPadding?: boolean;
}

interface CAOptions {
  wallChance: number;
  iterations: number;
  wallLimit: number;
  smoothPasses: number;
  borderPadding: boolean;
}

const DIRECTIONS: ReadonlyArray<{ dx: number; dy: number }> = [
  { dx: -1, dy: -1 }, { dx: 0, dy: -1 }, { dx: 1, dy: -1 },
  { dx: -1, dy: 0 },                   { dx: 1, dy: 0 },
  { dx: -1, dy: 1 },  { dx: 0, dy: 1 }, { dx: 1, dy: 1 },
];

export class CellularAutomataCave {
  private readonly seedKind: WorldSeedKind;
  private readonly index: number;
  private readonly width: number;
  private readonly height: number;
  private readonly opts: CAOptions;

  constructor(options: CellularAutomataOptions = {}) {
    this.seedKind = options.seedKind ?? 'dungeon_cave';
    this.index = options.index ?? 0;
    this.width = Math.max(8, options.width ?? 60);
    this.height = Math.max(8, options.height ?? 40);
    this.opts = {
      wallChance: Math.max(0, Math.min(1, options.wallChance ?? 0.45)),
      iterations: Math.max(0, options.iterations ?? 4),
      wallLimit: Math.max(1, Math.min(8, options.wallLimit ?? 4)),
      smoothPasses: Math.max(0, options.smoothPasses ?? 2),
      borderPadding: options.borderPadding ?? true,
    };
    if (!WorldSeed.hasSeed()) {
      throw new Error('CellularAutomataCave: WorldSeed must be set before generating a cave.');
    }
  }

  /** Generate a fresh cave. Deterministic for the same WorldSeed + options. */
  generate(): CellularAutomataCaveResult {
    const rng = WorldSeed.createRNG(this.seedKind, this.index);

    // 1. Random noise.
    const tiles: CaveTile[][] = [];
    for (let y = 0; y < this.height; y += 1) {
      const row: CaveTile[] = [];
      for (let x = 0; x < this.width; x += 1) {
        row.push(rng.nextFloat() < this.opts.wallChance ? 0 : 1);
      }
      tiles.push(row);
    }

    // 2. Cellular automata iterations.
    for (let i = 0; i < this.opts.iterations; i += 1) {
      this.step(tiles);
    }

    // 3. Smoothing passes.
    for (let i = 0; i < this.opts.smoothPasses; i += 1) {
      this.smooth(tiles);
    }

    // 4. Border padding.
    if (this.opts.borderPadding) {
      this.padBorder(tiles);
    }

    // 5. Flood-fill connectivity: keep largest region, fill the rest.
    const regions = this.floodFillRegions(tiles, 1);
    regions.sort((a, b) => b.size - a.size);
    if (regions.length > 1) {
      const largest = regions[0];
      const largestSet = new Set(largest.cells.map((c) => `${c.x},${c.y}`));
      for (let y = 0; y < this.height; y += 1) {
        for (let x = 0; x < this.width; x += 1) {
          if (tiles[y][x] === 1 && !largestSet.has(`${x},${y}`)) {
            tiles[y][x] = 0;
          }
        }
      }
    }

    const finalRegions = this.floodFillRegions(tiles, 1);
    finalRegions.sort((a, b) => b.size - a.size);

    // Pick start (top-left-ish floor) and exit (bottom-right-ish floor).
    const main = finalRegions[0];
    const start = this.pickEdgeFloor(tiles, main, 'top-left');
    const exit = this.pickEdgeFloor(tiles, main, 'bottom-right');

    return {
      seed: WorldSeed.getSeed() ?? 0,
      width: this.width,
      height: this.height,
      tiles: tiles.map((row) => [...row] as ReadonlyArray<CaveTile>),
      regions: finalRegions.map((r) => ({ ...r, cells: [...r.cells] })),
      start,
      exit,
    };
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  private step(tiles: CaveTile[][]): void {
    const next: CaveTile[][] = [];
    for (let y = 0; y < this.height; y += 1) {
      const row: CaveTile[] = [];
      for (let x = 0; x < this.width; x += 1) {
        let walls = 0;
        for (const d of DIRECTIONS) {
          const nx = x + d.dx;
          const ny = y + d.dy;
          if (nx < 0 || nx >= this.width || ny < 0 || ny >= this.height) {
            walls += 1; // treat out-of-bounds as wall
          } else if (tiles[ny][nx] === 0) {
            walls += 1;
          }
        }
        row.push(walls >= this.opts.wallLimit ? 0 : 1);
      }
      next.push(row);
    }
    for (let y = 0; y < this.height; y += 1) {
      tiles[y] = next[y];
    }
  }

  private smooth(tiles: CaveTile[][]): void {
    // A cell becomes wall if it has 0 or 1 wall neighbors (isolated floor),
    // floor if it has 5+ wall neighbors (open up narrow spots).
    const next: CaveTile[][] = [];
    for (let y = 0; y < this.height; y += 1) {
      const row: CaveTile[] = [];
      for (let x = 0; x < this.width; x += 1) {
        let walls = 0;
        for (const d of DIRECTIONS) {
          const nx = x + d.dx;
          const ny = y + d.dy;
          if (nx < 0 || nx >= this.width || ny < 0 || ny >= this.height) {
            walls += 1;
          } else if (tiles[ny][nx] === 0) {
            walls += 1;
          }
        }
        if (tiles[y][x] === 1) {
          row.push(walls <= 1 ? 0 : 1);
        } else {
          row.push(walls >= 5 ? 1 : 0);
        }
      }
      next.push(row);
    }
    for (let y = 0; y < this.height; y += 1) {
      tiles[y] = next[y];
    }
  }

  private padBorder(tiles: CaveTile[][]): void {
    for (let x = 0; x < this.width; x += 1) {
      tiles[0][x] = 0;
      tiles[this.height - 1][x] = 0;
    }
    for (let y = 0; y < this.height; y += 1) {
      tiles[y][0] = 0;
      tiles[y][this.width - 1] = 0;
    }
  }

  /**
   * Flood-fill all connected floor cells (4-way). Returns regions.
   */
  private floodFillRegions(tiles: CaveTile[][], target: CaveTile): CaveRegion[] {
    const visited = new Set<string>();
    const regions: CaveRegion[] = [];

    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        if (tiles[y][x] !== target) continue;
        const key = `${x},${y}`;
        if (visited.has(key)) continue;

        const cells: { x: number; y: number }[] = [];
        const stack: { x: number; y: number }[] = [{ x, y }];
        visited.add(key);
        while (stack.length > 0) {
          const cur = stack.pop()!;
          cells.push({ x: cur.x, y: cur.y });
          for (const d of [{ dx: 0, dy: -1 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }, { dx: 1, dy: 0 }]) {
            const nx = cur.x + d.dx;
            const ny = cur.y + d.dy;
            const nk = `${nx},${ny}`;
            if (nx < 0 || nx >= this.width || ny < 0 || ny >= this.height) continue;
            if (tiles[ny][nx] !== target) continue;
            if (visited.has(nk)) continue;
            visited.add(nk);
            stack.push({ x: nx, y: ny });
          }
        }
        regions.push({ id: `region_${regions.length}`, cells, size: cells.length });
      }
    }
    return regions;
  }

  private pickEdgeFloor(
    tiles: CaveTile[][],
    region: CaveRegion | undefined,
    side: 'top-left' | 'bottom-right',
  ): { x: number; y: number } {
    const cells = region ? region.cells : [];
    if (cells.length === 0) {
      // Fallback: scan for any floor.
      for (let y = 1; y < this.height - 1; y += 1) {
        for (let x = 1; x < this.width - 1; x += 1) {
          if (tiles[y][x] === 1) return { x, y };
        }
      }
      return { x: 1, y: 1 };
    }

    const set = new Set(cells.map((c) => `${c.x},${c.y}`));
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (const c of cells) {
      const sx = side === 'top-left' ? -(c.x + c.y) : c.x + c.y;
      if (sx > bestScore) {
        bestScore = sx;
        best = c;
      }
    }
    return best ?? cells[0];
  }
}
