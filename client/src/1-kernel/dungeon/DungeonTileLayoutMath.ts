// File: client/src/1-kernel/dungeon/DungeonTileLayoutMath.ts
// Phase 3 & 4 — Dungeon Tile-to-3D Layout & Collision Math.
//
// Converts 2D tile grids (from BSPDungeonGenerator / CellularAutomataCave)
// into 3D structural layouts: floors, walls, doorways, pillars, stairs.
// Produces AABB bounds for wall segments and doorway sockets that feed
// directly into AABBColliderCore and SpatialHashGrid3D, plus UV region
// assignments for biomes (Stone Dungeon, Lava Cave, Crypt).
//
// Pure math; no render/DOM/three.js imports. Deterministic: same tile grid
// + options → same layout.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { Vec3, aabb } from '@engine/1-kernel/core/public-api';

export type Tile = 0 | 1; // 0 = wall, 1 = floor

export type Biome = 'stone_dungeon' | 'lava_cave' | 'crypt';

export interface TileLayoutOptions {
  /** World units per tile. Default 2. */
  readonly tileSize: number;
  /** Wall height in world units. Default 4. */
  readonly wallHeight: number;
  /** Floor vertical offset. Default 0. */
  readonly floorY: number;
  /** Pillar height. Default 4. */
  readonly pillarHeight: number;
  /** Pillar width/depth. Default 0.6. */
  readonly pillarSize: number;
  /** Biome for UV assignments. Default 'stone_dungeon'. */
  readonly biome: Biome;
}

const DEFAULT_OPTIONS: Required<TileLayoutOptions> = {
  tileSize: 2,
  wallHeight: 4,
  floorY: 0,
  pillarHeight: 4,
  pillarSize: 0.6,
  biome: 'stone_dungeon',
};

export interface AABB3D {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface WallSegment {
  readonly id: string;
  readonly aabb: AABB3D;
  readonly start: { x: number; y: number; z: number };
  readonly end: { x: number; y: number; z: number };
  readonly thickness: number;
  readonly facing: 'north' | 'south' | 'east' | 'west';
}

export interface DoorwaySocket {
  readonly id: string;
  readonly aabb: AABB3D;
  readonly position: { x: number; y: number; z: number };
  readonly width: number;
  readonly height: number;
  readonly axis: 'x' | 'z';
}

export interface Pillar {
  readonly id: string;
  readonly aabb: AABB3D;
  readonly position: { x: number; y: number; z: number };
  readonly size: number;
}

export interface Stair {
  readonly id: string;
  readonly aabb: AABB3D;
  readonly position: { x: number; y: number; z: number };
  readonly direction: 'up' | 'down';
  readonly width: number;
}

export interface FloorTile {
  readonly id: string;
  readonly aabb: AABB3D;
  readonly position: { x: number; y: number; z: number };
  readonly tileX: number;
  readonly tileY: number;
}

export interface UVRegion {
  readonly biome: Biome;
  readonly floorUv: { u0: number; v0: number; u1: number; v1: number };
  readonly wallUv: { u0: number; v0: number; u1: number; v1: number };
  readonly pillarUv: { u0: number; v0: number; u1: number; v1: number };
}

export interface DungeonLayoutResult {
  readonly tileSize: number;
  readonly wallHeight: number;
  readonly width: number;
  readonly height: number;
  readonly floors: ReadonlyArray<FloorTile>;
  readonly walls: ReadonlyArray<WallSegment>;
  readonly doorways: ReadonlyArray<DoorwaySocket>;
  readonly pillars: ReadonlyArray<Pillar>;
  readonly stairs: ReadonlyArray<Stair>;
  readonly uvRegion: UVRegion;
  readonly bounds: AABB3D;
}

const UV_REGIONS: Record<Biome, UVRegion> = {
  stone_dungeon: {
    biome: 'stone_dungeon',
    floorUv: { u0: 0, v0: 0, u1: 1, v1: 1 },
    wallUv: { u0: 0, v0: 0, u1: 2, v1: 1 },
    pillarUv: { u0: 0, v0: 0, u1: 1, v1: 2 },
  },
  lava_cave: {
    biome: 'lava_cave',
    floorUv: { u0: 0, v0: 0.5, u1: 1, v1: 1 },
    wallUv: { u0: 0, v0: 0.5, u1: 2, v1: 1 },
    pillarUv: { u0: 0, v0: 0.5, u1: 1, v1: 1 },
  },
  crypt: {
    biome: 'crypt',
    floorUv: { u0: 1, v0: 0, u1: 2, v1: 1 },
    wallUv: { u0: 1, v0: 0, u1: 3, v1: 1 },
    pillarUv: { u0: 1, v0: 0, u1: 2, v1: 2 },
  },
};

function tileToWorldX(tx: number, tileSize: number): number {
  return tx * tileSize;
}

function tileToWorldZ(ty: number, tileSize: number): number {
  return ty * tileSize;
}

export class DungeonTileLayoutMath {
  private readonly opts: Required<TileLayoutOptions>;

  private currentBiome: Biome;

  constructor(options: Partial<TileLayoutOptions> = {}) {
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.currentBiome = this.opts.biome;
  }

  /**
   * Convert a 2D tile grid into a 3D structural layout.
   *
   * `tiles` is a 2D array [y][x] of 0 (wall) / 1 (floor).
   * `specialCells` marks specific tiles as entrance / exit / boss / treasure.
   */
  buildLayout(
    tiles: ReadonlyArray<ReadonlyArray<Tile>>,
    specialCells: ReadonlyMap<string, 'entrance' | 'exit' | 'boss' | 'treasure'> = new Map(),
  ): DungeonLayoutResult {
    const h = tiles.length;
    const w = h > 0 ? tiles[0].length : 0;
    const ts = this.opts.tileSize;
    const wallH = this.opts.wallHeight;
    const floorY = this.opts.floorY;

    const floors: FloorTile[] = [];
    const walls: WallSegment[] = [];
    const doorways: DoorwaySocket[] = [];
    const pillars: Pillar[] = [];
    const stairs: Stair[] = [];

    let floorId = 0;
    let wallId = 0;
    let doorId = 0;
    let pillarId = 0;
    let stairId = 0;

    // 1. Create floor tiles for every floor cell.
    for (let ty = 0; ty < h; ty += 1) {
      for (let tx = 0; tx < w; tx += 1) {
        if (tiles[ty][tx] !== 1) continue;
        const wx = tileToWorldX(tx, ts);
        const wz = tileToWorldZ(ty, ts);
        const box = aabb(
          { x: wx, y: floorY, z: wz },
          { x: wx + ts, y: floorY + 0.1, z: wz + ts },
        );
        floors.push({
          id: `floor_${floorId++}`,
          aabb: box,
          position: { x: wx + ts * 0.5, y: floorY, z: wz + ts * 0.5 },
          tileX: tx,
          tileY: ty,
        });

        // Stair at special entrance/exit cells.
        const special = specialCells.get(`${tx},${ty}`);
        if (special === 'entrance' || special === 'exit') {
          stairs.push({
            id: `stair_${stairId++}`,
            aabb: aabb(
              { x: wx + ts * 0.25, y: floorY, z: wz + ts * 0.25 },
              { x: wx + ts * 0.75, y: floorY + 0.5, z: wz + ts * 0.75 },
            ),
            position: { x: wx + ts * 0.5, y: floorY + 0.25, z: wz + ts * 0.5 },
            direction: special === 'entrance' ? 'up' : 'down',
            width: ts * 0.5,
          });
        }
      }
    }

    // 2. Create wall segments for wall cells adjacent to floor cells.
    const dirs: Array<{ dx: number; dz: number; facing: 'north' | 'south' | 'east' | 'west' }> = [
      { dx: 0, dz: -1, facing: 'north' },
      { dx: 0, dz: 1, facing: 'south' },
      { dx: -1, dz: 0, facing: 'west' },
      { dx: 1, dz: 0, facing: 'east' },
    ];

    for (let ty = 0; ty < h; ty += 1) {
      for (let tx = 0; tx < w; tx += 1) {
        if (tiles[ty][tx] !== 0) continue;
        const wx = tileToWorldX(tx, ts);
        const wz = tileToWorldZ(ty, ts);

        for (const d of dirs) {
          const nx = tx + d.dx;
          const nz = ty + d.dz;
          const neighborFloor =
            nx >= 0 && nx < w && nz >= 0 && nz < h && tiles[nz][nx] === 1;
          if (!neighborFloor) continue;

          // Check if this wall position is a doorway (floor on opposite side too).
          const ox = tx - d.dx;
          const oz = ty - d.dz;
          const oppositeFloor =
            ox >= 0 && ox < w && oz >= 0 && oz < h && tiles[oz][ox] === 1;

          if (oppositeFloor) {
            // Doorway: create a socket instead of a wall on this side.
            doorways.push({
              id: `doorway_${doorId++}`,
              aabb: this.doorwayAABB(wx, wz, d, ts, wallH),
              position: {
                x: wx + ts * 0.5,
                y: floorY + wallH * 0.5,
                z: wz + ts * 0.5,
              },
              width: ts,
              height: wallH,
              axis: d.dx !== 0 ? 'x' : 'z',
            });
          } else {
            // Regular wall segment.
            walls.push({
              id: `wall_${wallId++}`,
              aabb: this.wallAABB(wx, wz, d, ts, wallH),
              start: {
                x: wx + (d.dx === 1 ? ts : 0),
                y: floorY,
                z: wz + (d.dz === 1 ? ts : 0),
              },
              end: {
                x: wx + ts * 0.5,
                y: floorY + wallH,
                z: wz + ts * 0.5,
              },
              thickness: 0.1,
              facing: d.facing,
            });
          }
        }
      }
    }

    // 3. Place pillars at convex floor corners (2x2 floor blocks).
    for (let ty = 0; ty < h - 1; ty += 1) {
      for (let tx = 0; tx < w - 1; tx += 1) {
        const allFloor =
          tiles[ty][tx] === 1 &&
          tiles[ty][tx + 1] === 1 &&
          tiles[ty + 1][tx] === 1 &&
          tiles[ty + 1][tx + 1] === 1;
        if (!allFloor) continue;
        const cx = tileToWorldX(tx, ts) + ts;
        const cz = tileToWorldZ(ty, ts) + ts;
        const half = this.opts.pillarSize * 0.5;
        pillars.push({
          id: `pillar_${pillarId++}`,
          aabb: aabb(
            { x: cx - half, y: floorY, z: cz - half },
            { x: cx + half, y: floorY + this.opts.pillarHeight, z: cz + half },
          ),
          position: { x: cx, y: floorY + this.opts.pillarHeight * 0.5, z: cz },
          size: this.opts.pillarSize,
        });
      }
    }

    // 4. Compute overall bounds.
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const expand = (box: AABB3D): void => {
      minX = Math.min(minX, box.min.x);
      minY = Math.min(minY, box.min.y);
      minZ = Math.min(minZ, box.min.z);
      maxX = Math.max(maxX, box.max.x);
      maxY = Math.max(maxY, box.max.y);
      maxZ = Math.max(maxZ, box.max.z);
    };
    for (const f of floors) expand(f.aabb);
    for (const w of walls) expand(w.aabb);
    for (const d of doorways) expand(d.aabb);
    for (const p of pillars) expand(p.aabb);
    for (const s of stairs) expand(s.aabb);

    const bounds = aabb(
      minX === Infinity ? { x: 0, y: 0, z: 0 } : { x: minX, y: minY, z: minZ },
      maxX === -Infinity ? { x: ts, y: wallH, z: ts } : { x: maxX, y: maxY, z: maxZ },
    );

    return {
      tileSize: ts,
      wallHeight: wallH,
      width: w,
      height: h,
      floors,
      walls,
      doorways,
      pillars,
      stairs,
      uvRegion: UV_REGIONS[this.opts.biome],
      bounds,
    };
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private wallAABB(
    wx: number,
    wz: number,
    d: { dx: number; dz: number; facing: string },
    ts: number,
    wallH: number,
  ): AABB3D {
    const y0 = this.opts.floorY;
    const y1 = y0 + wallH;
    if (d.dx !== 0) {
      // Wall running along Z axis at X boundary.
      const x0 = d.dx === 1 ? wx + ts : wx;
      return aabb({ x: x0, y: y0, z: wz }, { x: x0 + 0.1, y: y1, z: wz + ts });
    } else {
      // Wall running along X axis at Z boundary.
      const z0 = d.dz === 1 ? wz + ts : wz;
      return aabb({ x: wx, y: y0, z: z0 }, { x: wx + ts, y: y1, z: z0 + 0.1 });
    }
  }

  private doorwayAABB(
    wx: number,
    wz: number,
    d: { dx: number; dz: number; facing: string },
    ts: number,
    wallH: number,
  ): AABB3D {
    const y0 = this.opts.floorY;
    const y1 = y0 + wallH;
    if (d.dx !== 0) {
      const x0 = d.dx === 1 ? wx + ts : wx;
      return aabb({ x: x0, y: y0, z: wz }, { x: x0 + 0.1, y: y1, z: wz + ts });
    } else {
      const z0 = d.dz === 1 ? wz + ts : wz;
      return aabb({ x: wx, y: y0, z: z0 }, { x: wx + ts, y: y1, z: z0 + 0.1 });
    }
  }

  /** Recompute UV region for a different biome. */
  setBiome(biome: Biome): void {
    this.currentBiome = biome;
  }

  /** Current UV region. */
  get uvRegion(): UVRegion {
    return UV_REGIONS[this.currentBiome];
  }
}
