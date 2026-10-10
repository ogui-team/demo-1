/**
 * VoxelWorld
 * ==========
 * Chunked block storage, deterministic terrain generation, DDA block picking
 * and the AABB-vs-voxel solidity query used by every body in the slice.
 *
 * No THREE, no kernel, no engine globals: the world is plain data plus maths so
 * it can be generated and asserted in a unit test. `VoxelWorldRenderer` is the
 * only module that turns this data into GPU buffers.
 *
 * Coordinates are integer block coordinates. Block (x, y, z) occupies the cube
 * [x, x+1) x [y, y+1) x [z, z+1), so the origin block's min corner is the world
 * origin and a body's `position` is its FEET CENTRE.
 */

import {
  AIR,
  BLOCK,
  isSolidBlock,
  type BlockId,
} from './VoxelBlocks';

export const CHUNK_SIZE = 16;
export const CHUNK_HEIGHT = 48;
export const CHUNK_AREA = CHUNK_SIZE * CHUNK_SIZE;
export const CHUNK_VOLUME = CHUNK_AREA * CHUNK_HEIGHT;
export const SEA_LEVEL = 20;

/**
 * The spawn plateau and the blend into the wild terrain around it.
 *
 * Two radii, because a single radius produced a cliff: the pad was flat for 7
 * blocks and then dropped straight to whatever the noise said, which can be 7
 * metres lower. Standing on that edge reads as "spawned in a hole", and so does
 * the valley next to it. The inner radius stays flat, the outer one blends.
 */
const SPAWN_PAD_INNER = 8;
const SPAWN_PAD_OUTER = 22;
const SPAWN_PAD_HEIGHT = SEA_LEVEL + 2;
/**
 * The pad and the spawn must agree on a centre. They used to disagree — the pad
 * was measured from the world origin while the spawn sat at the middle of chunk
 * (0, 0) — so the "never drown" guarantee applied to a column the player never
 * stood on. One constant, used by both.
 */
const SPAWN_COLUMN_X = Math.floor(CHUNK_SIZE / 2);
const SPAWN_COLUMN_Z = Math.floor(CHUNK_SIZE / 2);

export interface VoxelChunk {
  readonly cx: number;
  readonly cz: number;
  readonly blocks: Uint8Array;
}

export interface VoxelRaycastHit {
  /** Block coordinates of the hit block. */
  x: number;
  y: number;
  z: number;
  block: BlockId;
  /** Face normal, pointing out of the hit block towards the ray origin. */
  normal: { x: number; y: number; z: number };
  /** Exact world-space hit point on the block surface. */
  point: { x: number; y: number; z: number };
  distance: number;
}

export interface VoxelWorldOptions {
  seed?: number;
  /** Half-extent in chunks. 4 => a 9x9 chunk grid => 144 x 144 blocks. */
  radiusInChunks?: number;
  /** Skip terrain generation (tests build their own blocks). */
  generate?: boolean;
}

export interface Box3 {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** A column a body can stand on. `y` is the feet height. */
export interface SafeStand {
  x: number;
  y: number;
  z: number;
}

const NEIGHBOUR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
  [-1, -1], [1, -1], [-1, 1], [1, 1],
];

// ─── Deterministic noise ──────────────────────────────────────────────────────

function hash2(x: number, z: number, seed: number): number {
  let h = (x * 374761393 + z * 668265263 + seed * 1442695041) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smoothstep(x - x0);
  const tz = smoothstep(z - z0);

  const n00 = hash2(x0, z0, seed);
  const n10 = hash2(x0 + 1, z0, seed);
  const n01 = hash2(x0, z0 + 1, seed);
  const n11 = hash2(x0 + 1, z0 + 1, seed);

  const a = n00 + (n10 - n00) * tx;
  const b = n01 + (n11 - n01) * tx;
  return a + (b - a) * tz;
}

function fbm(x: number, z: number, seed: number, octaves: number): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * frequency, z * frequency, seed + i * 7919) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return norm > 0 ? sum / norm : 0;
}

// ─── VoxelWorld ───────────────────────────────────────────────────────────────

export class VoxelWorld {
  readonly seed: number;
  readonly radiusInChunks: number;
  readonly chunkCount: number;
  readonly spawn: { x: number; y: number; z: number };

  private readonly chunks = new Map<number, VoxelChunk>();
  private readonly dirty = new Set<number>();

  constructor(options: VoxelWorldOptions = {}) {
    this.seed = options.seed ?? 1337;
    this.radiusInChunks = Math.max(1, options.radiusInChunks ?? 4);
    this.chunkCount = (this.radiusInChunks * 2 + 1) ** 2;

    for (let cx = -this.radiusInChunks; cx <= this.radiusInChunks; cx++) {
      for (let cz = -this.radiusInChunks; cz <= this.radiusInChunks; cz++) {
        const chunk: VoxelChunk = {
          cx,
          cz,
          blocks: new Uint8Array(CHUNK_VOLUME),
        };
        this.chunks.set(VoxelWorld.chunkKey(cx, cz), chunk);
      }
    }

    if (options.generate !== false) {
      this.generateTerrain();
    }

    this.spawn = this.findSpawn();
  }

  private static chunkKey(cx: number, cz: number): number {
    return ((cx & 0xffff) << 16) | (cz & 0xffff);
  }

  static indexInChunk(x: number, y: number, z: number): number {
    return x + CHUNK_SIZE * (z + CHUNK_SIZE * y);
  }

  // ─── Terrain ────────────────────────────────────────────────────────────────

  /** True for columns flattened into the spawn plateau. */
  isOnSpawnPad(wx: number, wz: number): boolean {
    const dx = wx - SPAWN_COLUMN_X;
    const dz = wz - SPAWN_COLUMN_Z;
    return dx * dx + dz * dz <= SPAWN_PAD_INNER * SPAWN_PAD_INNER;
  }

  /** Distance from the spawn column, 0 at the centre. */
  private spawnDistance(wx: number, wz: number): number {
    const dx = wx - SPAWN_COLUMN_X;
    const dz = wz - SPAWN_COLUMN_Z;
    return Math.sqrt(dx * dx + dz * dz);
  }

  /** Surface height before any player edits. */
  private columnHeight(wx: number, wz: number): number {
    const natural = this.naturalHeight(wx, wz);
    const distance = this.spawnDistance(wx, wz);
    if (distance <= SPAWN_PAD_INNER) {
      return SPAWN_PAD_HEIGHT;
    }
    if (distance >= SPAWN_PAD_OUTER) {
      return natural;
    }
    // smoothstep between the plateau and the terrain: no step at the boundary,
    // so the spawn area is somewhere you can walk out of instead of a mesa.
    const t = (distance - SPAWN_PAD_INNER) / (SPAWN_PAD_OUTER - SPAWN_PAD_INNER);
    const blend = t * t * (3 - 2 * t);
    return Math.round(SPAWN_PAD_HEIGHT * (1 - blend) + natural * blend);
  }

  private naturalHeight(wx: number, wz: number): number {
    const continent = fbm(wx * 0.0075, wz * 0.0075, this.seed, 4);
    const hills = fbm(wx * 0.045, wz * 0.045, this.seed + 101, 3);
    const raw = SEA_LEVEL - 5 + continent * 20 + hills * 7;
    return Math.max(2, Math.min(CHUNK_HEIGHT - 12, Math.floor(raw)));
  }

  private generateTerrain(): void {
    for (const chunk of this.chunks.values()) {
      this.generateChunkTerrain(chunk);
    }
    this.plantTrees();
    this.markAllDirty();
  }

  private generateChunkTerrain(chunk: VoxelChunk): void {
    const originX = chunk.cx * CHUNK_SIZE;
    const originZ = chunk.cz * CHUNK_SIZE;
    const blocks = chunk.blocks;

    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const wx = originX + lx;
        const wz = originZ + lz;
        const height = this.columnHeight(wx, wz);
        const moisture = fbm(wx * 0.011, wz * 0.011, this.seed + 977, 3);

        for (let y = 0; y <= Math.max(height, SEA_LEVEL); y++) {
          let id: BlockId = AIR;

          if (y === 0) {
            id = BLOCK.BEDROCK;
          } else if (y <= height - 4) {
            id = y < 6 ? BLOCK.STONE : moisture > 0.62 ? BLOCK.GRAVEL : BLOCK.STONE;
          } else if (y < height) {
            id = height <= SEA_LEVEL + 1 ? BLOCK.SAND : BLOCK.DIRT;
          } else if (y === height) {
            if (height < SEA_LEVEL) {
              id = BLOCK.SAND;
            } else if (height > SEA_LEVEL + 26) {
              id = BLOCK.SNOW;
            } else if (moisture > 0.68) {
              id = BLOCK.SAND;
            } else {
              id = BLOCK.GRASS;
            }
          } else if (y <= SEA_LEVEL) {
            id = BLOCK.WATER;
          }

          if (id !== AIR) {
            blocks[VoxelWorld.indexInChunk(lx, y, lz)] = id;
          }
        }
      }
    }
  }

  private plantTrees(): void {
    for (let cx = -this.radiusInChunks; cx <= this.radiusInChunks; cx++) {
      for (let cz = -this.radiusInChunks; cz <= this.radiusInChunks; cz++) {
        for (let lz = 2; lz < CHUNK_SIZE - 2; lz++) {
          for (let lx = 2; lx < CHUNK_SIZE - 2; lx++) {
            const wx = cx * CHUNK_SIZE + lx;
            const wz = cz * CHUNK_SIZE + lz;
            if (hash2(wx, wz, this.seed + 4242) < 0.9955) continue;

            const groundY = this.rawSurfaceHeight(wx, wz);
            if (groundY <= SEA_LEVEL + 1 || groundY > SEA_LEVEL + 18) continue;
            if (this.getBlock(wx, groundY, wz) !== BLOCK.GRASS) continue;
            if (this.isOnSpawnPad(wx, wz)) continue;

            const trunk = 4 + Math.floor(hash2(wx, wz, this.seed + 55) * 3);
            for (let i = 1; i <= trunk; i++) {
              this.setBlock(wx, groundY + i, wz, BLOCK.WOOD);
            }
            const crownY = groundY + trunk;
            for (let dy = -2; dy <= 1; dy++) {
              const radius = dy <= -1 ? 2 : 1;
              for (let dz = -radius; dz <= radius; dz++) {
                for (let dx = -radius; dx <= radius; dx++) {
                  if (Math.abs(dx) === radius && Math.abs(dz) === radius && radius > 1) continue;
                  if (dx === 0 && dz === 0 && dy < 1) continue;
                  const tx = wx + dx;
                  const ty = crownY + dy;
                  const tz = wz + dz;
                  if (ty >= CHUNK_HEIGHT) continue;
                  if (this.getBlock(tx, ty, tz) === AIR) {
                    this.setBlock(tx, ty, tz, BLOCK.LEAVES);
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  private rawSurfaceHeight(wx: number, wz: number): number {
    for (let y = CHUNK_HEIGHT - 1; y >= 0; y--) {
      const id = this.getBlock(wx, y, wz);
      if (id !== AIR && id !== BLOCK.WATER && id !== BLOCK.LEAVES && id !== BLOCK.WOOD) {
        return y;
      }
    }
    return 0;
  }

  /**
   * Highest walkable block in a column, post-edit.
   *
   * Deliberately uncached: the height varies per column, not per chunk, so a
   * chunk-keyed cache would return one column's answer for all 256 of them.
   */
  heightAt(wx: number, wz: number): number {
    return this.rawSurfaceHeight(Math.floor(wx), Math.floor(wz));
  }

  // ─── Block access ───────────────────────────────────────────────────────────

  getChunk(cx: number, cz: number): VoxelChunk | null {
    return this.chunks.get(VoxelWorld.chunkKey(cx, cz)) ?? null;
  }

  getBlock(x: number, y: number, z: number): BlockId {
    if (y < 0) return BLOCK.BEDROCK;
    if (y >= CHUNK_HEIGHT) return AIR;
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const chunk = this.chunks.get(VoxelWorld.chunkKey(cx, cz));
    if (!chunk) return AIR;
    const lx = x - cx * CHUNK_SIZE;
    const lz = z - cz * CHUNK_SIZE;
    return chunk.blocks[VoxelWorld.indexInChunk(lx, y, lz)] as BlockId;
  }

  /** Returns false when the coordinates are outside the generated world. */
  setBlock(x: number, y: number, z: number, id: BlockId): boolean {
    if (y < 0 || y >= CHUNK_HEIGHT) return false;
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const key = VoxelWorld.chunkKey(cx, cz);
    const chunk = this.chunks.get(key);
    if (!chunk) return false;

    const lx = x - cx * CHUNK_SIZE;
    const lz = z - cz * CHUNK_SIZE;
    chunk.blocks[VoxelWorld.indexInChunk(lx, y, lz)] = id;

    this.dirty.add(key);
    if (lx === 0) this.dirty.add(VoxelWorld.chunkKey(cx - 1, cz));
    if (lx === CHUNK_SIZE - 1) this.dirty.add(VoxelWorld.chunkKey(cx + 1, cz));
    if (lz === 0) this.dirty.add(VoxelWorld.chunkKey(cx, cz - 1));
    if (lz === CHUNK_SIZE - 1) this.dirty.add(VoxelWorld.chunkKey(cx, cz + 1));
    return true;
  }

  isSolidAt(x: number, y: number, z: number): boolean {
    if (!this.isInsideWorldXZ(x, z)) return true;
    if (y < 0 || y >= CHUNK_HEIGHT) return false;
    return isSolidBlock(this.getBlock(x, y, z));
  }

  isInsideWorldXZ(x: number, z: number): boolean {
    const half = this.radiusInChunks * CHUNK_SIZE;
    return x >= -half && x < half && z >= -half && z < half;
  }

  /**
   * Solidity test for an axis-aligned box.
   *
   * Anything below y=0 and anything horizontally outside the generated world
   * counts as solid: that turns the world edge into an invisible wall and stops
   * a body from falling out of the slice without emitting a single extra face.
   */
  isBoxSolid(box: Box3): boolean {
    if (box.maxY <= 0) return true;

    const minX = Math.floor(box.minX);
    const maxX = Math.floor(box.maxX - 1e-6);
    const minY = Math.floor(box.minY);
    const maxY = Math.floor(box.maxY - 1e-6);
    const minZ = Math.floor(box.minZ);
    const maxZ = Math.floor(box.maxZ - 1e-6);

    for (let y = Math.max(minY, 0); y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (this.isSolidAt(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  // ─── Chunk streaming (mesher bookkeeping) ───────────────────────────────────

  markAllDirty(): void {
    for (const key of this.chunks.keys()) this.dirty.add(key);
  }

  getDirtyChunkCount(): number {
    return this.dirty.size;
  }

  /** Returns at most `budget` dirty chunk coordinates, in edit order (oldest first). */
  takeDirtyChunks(budget: number): Array<{ cx: number; cz: number }> {
    const out: Array<{ cx: number; cz: number }> = [];
    if (budget <= 0) return out;
    for (const key of this.dirty) {
      const cx = (key >> 16) & 0xffff;
      const cz = key & 0xffff;
      out.push({ cx: cx > 32767 ? cx - 65536 : cx, cz: cz > 32767 ? cz - 65536 : cz });
      if (out.length >= budget) break;
    }
    return out;
  }

  clearDirty(cx: number, cz: number): void {
    this.dirty.delete(VoxelWorld.chunkKey(cx, cz));
  }

  forEachChunk(callback: (chunk: VoxelChunk) => void): void {
    this.chunks.forEach(callback);
  }

  getChunkList(): VoxelChunk[] {
    return Array.from(this.chunks.values());
  }

  // ─── Picking ────────────────────────────────────────────────────────────────

  /**
   * Amanatides & Woo voxel traversal: walks the grid one boundary at a time and
   * returns the first solid block, or null. Used for block targeting (break /
   * place) — entity picking stays with the engine's RaycastInteraction.
   */
  raycast(
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
    maxDistance: number,
  ): VoxelRaycastHit | null {
    const length = Math.hypot(direction.x, direction.y, direction.z);
    if (length < 1e-8) return null;

    const dx = direction.x / length;
    const dy = direction.y / length;
    const dz = direction.z / length;

    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

    const tDeltaX = stepX === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dx);
    const tDeltaY = stepY === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dy);
    const tDeltaZ = stepZ === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dz);

    let tMaxX = stepX === 0
      ? Number.POSITIVE_INFINITY
      : (stepX > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX;
    let tMaxY = stepY === 0
      ? Number.POSITIVE_INFINITY
      : (stepY > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY;
    let tMaxZ = stepZ === 0
      ? Number.POSITIVE_INFINITY
      : (stepZ > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ;

    let normalX = 0;
    let normalY = 0;
    let normalZ = 0;
    let travelled = 0;

    for (let guard = 0; guard < 512; guard++) {
      if (this.isInsideWorldXZ(x, z) && y >= 0 && y < CHUNK_HEIGHT) {
        const block = this.getBlock(x, y, z);
        if (isSolidBlock(block)) {
          return {
            x,
            y,
            z,
            block,
            normal: { x: normalX, y: normalY, z: normalZ },
            point: {
              x: origin.x + dx * travelled,
              y: origin.y + dy * travelled,
              z: origin.z + dz * travelled,
            },
            distance: travelled,
          };
        }
      }

      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        if (!Number.isFinite(tMaxX) || tMaxX > maxDistance) return null;
        x += stepX;
        travelled = tMaxX;
        tMaxX += tDeltaX;
        normalX = -stepX;
        normalY = 0;
        normalZ = 0;
      } else if (tMaxY <= tMaxZ) {
        if (!Number.isFinite(tMaxY) || tMaxY > maxDistance) return null;
        y += stepY;
        travelled = tMaxY;
        tMaxY += tDeltaY;
        normalX = 0;
        normalY = -stepY;
        normalZ = 0;
      } else {
        if (!Number.isFinite(tMaxZ) || tMaxZ > maxDistance) return null;
        z += stepZ;
        travelled = tMaxZ;
        tMaxZ += tDeltaZ;
        normalX = 0;
        normalY = 0;
        normalZ = -stepZ;
      }

      if (y < -1 || y > CHUNK_HEIGHT + 1) return null;
    }

    return null;
  }

  /** The empty cell in front of a picked face — where a placed block goes. */
  getPlacementCell(hit: VoxelRaycastHit): { x: number; y: number; z: number } {
    return {
      x: hit.x + hit.normal.x,
      y: hit.y + hit.normal.y,
      z: hit.z + hit.normal.z,
    };
  }

  /** True when a block may be placed in this cell (in bounds, not inside a body). */
  canPlaceAt(x: number, y: number, z: number, bodies: Box3[]): boolean {
    if (y < 0 || y >= CHUNK_HEIGHT) return false;
    if (!this.isInsideWorldXZ(x, z)) return false;
    if (this.getBlock(x, y, z) !== AIR) return false;

    const cell: Box3 = {
      minX: x,
      minY: y,
      minZ: z,
      maxX: x + 1,
      maxY: y + 1,
      maxZ: z + 1,
    };
    return !bodies.some((body) => boxesOverlap(cell, body));
  }

  findSpawn(): { x: number; y: number; z: number } {
    const stand = this.findSafeStand(SPAWN_COLUMN_X, SPAWN_COLUMN_Z);
    return stand
      ? { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }
      : { x: SPAWN_COLUMN_X + 0.5, y: SPAWN_PAD_HEIGHT + 1, z: SPAWN_COLUMN_Z + 0.5 };
  }

  /**
   * Why the spawn column was chosen, for the startup log.
   *
   * "Spawned in a hole" is not a bug you can see from the code — it is a claim
   * about the terrain, so the terrain gets to answer with numbers.
   */
  describeSpawn(): Record<string, unknown> {
    const x = Math.floor(this.spawn.x);
    const z = Math.floor(this.spawn.z);
    const surface = this.heightAt(x, z);
    const neighbours: number[] = [];
    for (const [dx, dz] of NEIGHBOUR_OFFSETS) {
      neighbours.push(this.heightAt(x + dx, z + dz));
    }
    return {
      column: { x, z, surface },
      feet: this.spawn.y,
      safeStand: this.isSafeStand(x, z),
      lowestNeighbour: Math.min(...neighbours),
      highestNeighbour: Math.max(...neighbours),
      insideBlock: this.isBoxSolid({
        minX: x, minY: surface + 1, minZ: z,
        maxX: x + 1, maxY: surface + 1 + 1.8, maxZ: z + 1,
      }),
      blockAtFeet: this.getBlock(x, Math.floor(this.spawn.y), z),
    };
  }

  // ─── Safe standing spots ─────────────────────────────────────────────────

  /**
   * A column the player can stand on without being stuck, submerged, or buried.
   *
   * `y` is the FEET height: one above the surface block.
   */
  isSafeStand(x: number, z: number): boolean {
    if (!this.isInsideWorldXZ(x, z)) return false;

    const surface = this.heightAt(x, z);
    if (surface < 1) return false;

    const ground = this.getBlock(x, surface, z);
    if (!isSolidBlock(ground)) return false;

    // Headroom for a 1.8 m body, and no liquid at either end of it.
    for (let y = surface + 1; y <= surface + 2; y++) {
      if (this.getBlock(x, y, z) !== AIR) return false;
    }

    // The pit test. This is the check that was too weak before: standing one
    // block below your neighbours was accepted, which is exactly what a mined
    // hole or a one-block dip looks like from inside. Now a stand has to be at
    // most one below the HIGHEST neighbour, so a single-block dip still passes
    // but you are never the bottom of a two-deep one.
    let highestNeighbour = surface;
    for (const [dx, dz] of NEIGHBOUR_OFFSETS) {
      highestNeighbour = Math.max(highestNeighbour, this.heightAt(x + dx, z + dz));
    }
    if (highestNeighbour - surface >= 2) return false;

    return true;
  }

  /**
   * Every safe stand within `radius`, nearest first.
   *
   * Returned as a list on purpose: the caller has constraints the world cannot
   * know about — the runtime rejects candidates too close to a mob, a test wants
   * the full set. A single best-match would force those concerns down here.
   */
  findSafeStands(originX: number, originZ: number, radius = 12): SafeStand[] {
    const found: Array<SafeStand & { distanceSq: number }> = [];
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = Math.floor(originX) + dx;
        const z = Math.floor(originZ) + dz;
        if (!this.isSafeStand(x, z)) continue;
        const surface = this.heightAt(x, z);
        found.push({ x, y: surface + 1, z, distanceSq: dx * dx + dz * dz });
      }
    }
    found.sort((a, b) => a.distanceSq - b.distanceSq || a.y - b.y);
    return found.map(({ x, y, z }) => ({ x, y, z }));
  }

  findSafeStand(originX: number, originZ: number, radius = 12): SafeStand | null {
    return this.findSafeStands(originX, originZ, radius)[0] ?? null;
  }

  dispose(): void {
    this.chunks.clear();
    this.dirty.clear();
  }
}

export function boxesOverlap(a: Box3, b: Box3): boolean {
  return (
    a.minX < b.maxX &&
    a.maxX > b.minX &&
    a.minY < b.maxY &&
    a.maxY > b.minY &&
    a.minZ < b.maxZ &&
    a.maxZ > b.minZ
  );
}

/** Body AABB from a feet-centre position. */
export function boxFromBody(
  position: { x: number; y: number; z: number },
  width: number,
  height: number,
): Box3 {
  const half = width / 2;
  return {
    minX: position.x - half,
    minY: position.y,
    minZ: position.z - half,
    maxX: position.x + half,
    maxY: position.y + height,
    maxZ: position.z + half,
  };
}
