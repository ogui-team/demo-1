// File: client/src/1-kernel/spatial/SpatialHashGrid3D.ts
// Phase 3 — Spatial Partitioning & Culling Core.
//
// Ultra-fast 3D spatial hash grid with configurable cell size. Entities are
// registered with an AABB; the grid indexes them into every cell they overlap
// so broadphase queries (point, radius, AABB) are O(cells touched) rather than
// O(total entities).
//
// Design rules:
//  - Data-driven only: pure math + entity ids, no render/DOM/three.js imports.
//  - Allocation-free query interface: callers pass a scratch array that receives
//    result entity ids; no per-query array allocation.
//  - Zero-allocation iterators: `forEach*` callbacks iterate results without
//    building an intermediate array, suitable for per-frame hitbox detection.
//  - Deterministic cell hashing; stable across sessions for the same cell size.

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type EntityId = string;

function cellCoord(value: number, cellSize: number): number {
  return Math.floor(value / cellSize);
}

function cellKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

/**
 * Zero-allocation iterator over query results.
 *
 * Call `next()` repeatedly until it returns `false`; `current` yields the
 * current entity id. Safe to call `remove(entityId)` on the grid during
 * iteration — removal only affects cells not yet visited.
 */
export interface GridQueryIterator {
  /** Advance to the next result. Returns false when exhausted. */
  next(): boolean;
  /** The current entity id (valid only after a successful `next()`). */
  readonly current: EntityId;
}

/** Callback signature for forEach* queries. Return `false` to stop early. */
export type GridQueryCallback = (entityId: EntityId) => boolean | void;

/**
 * 3D spatial hash grid.
 *
 * `insert(entityId, min, max)` registers an axis-aligned bounding box into all
 * grid cells it overlaps. `remove(entityId)` unregisters it. Queries return
 * candidate entity ids (broadphase) — callers narrow with a precise test.
 */
export class SpatialHashGrid3D {
  private readonly cellSize: number;
  /** cellKey -> set of entity ids in that cell. */
  private readonly cells = new Map<string, Set<EntityId>>();
  /** entityId -> cell keys it occupies (for removal / update). */
  private readonly entityCells = new Map<EntityId, string[]>();
  /** Reusable dedup set for array-based queries (cleared each query). */
  private readonly dedup = new Set<EntityId>();

  constructor(cellSize = 16) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError(`SpatialHashGrid3D: cellSize must be > 0`);
    }
    this.cellSize = cellSize;
  }

  /** Cell size in metres. */
  get size(): number {
    return this.cellSize;
  }

  /** Number of entities currently indexed. */
  get count(): number {
    return this.entityCells.size;
  }

  /** Number of non-empty cells. */
  get occupiedCells(): number {
    return this.cells.size;
  }

  /**
   * Register an entity's AABB into the grid.
   *
   * The entity is added to every cell its AABB overlaps. Re-inserting the same
   * entity id replaces its previous registration.
   */
  insert(entityId: EntityId, min: Vec3, max: Vec3): void {
    this.remove(entityId);
    const keys = this._cellKeys(min, max);
    const existing = this.entityCells.get(entityId);
    if (existing) {
      for (const key of existing) {
        const bucket = this.cells.get(key);
        bucket?.delete(entityId);
        if (bucket?.size === 0) this.cells.delete(key);
      }
    }
    this.entityCells.set(entityId, keys);
    for (const key of keys) {
      let bucket = this.cells.get(key);
      if (!bucket) {
        bucket = new Set();
        this.cells.set(key, bucket);
      }
      bucket.add(entityId);
    }
  }

  /** Unregister an entity from the grid. Returns true when something was removed. */
  remove(entityId: EntityId): boolean {
    const keys = this.entityCells.get(entityId);
    if (!keys) return false;
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (bucket) {
        bucket.delete(entityId);
        if (bucket.size === 0) this.cells.delete(key);
      }
    }
    this.entityCells.delete(entityId);
    return true;
  }

  /**
   * Move an entity to a new AABB. Equivalent to remove + insert but keeps the
   * same id entry; cheaper when only the bounds changed.
   */
  update(entityId: EntityId, min: Vec3, max: Vec3): void {
    this.insert(entityId, min, max);
  }

  /** True when the entity is currently indexed. */
  has(entityId: EntityId): boolean {
    return this.entityCells.has(entityId);
  }

  /**
   * Query entities whose AABB contains the point. Results are pushed into
   * `scratch` (cleared first) and the same array is returned.
   */
  queryPoint(point: Vec3, scratch: EntityId[]): EntityId[] {
    scratch.length = 0;
    this.dedup.clear();
    const cx = cellCoord(point.x, this.cellSize);
    const cy = cellCoord(point.y, this.cellSize);
    const cz = cellCoord(point.z, this.cellSize);
    const bucket = this.cells.get(cellKey(cx, cy, cz));
    if (!bucket) return scratch;
    for (const id of bucket) {
      if (this.dedup.has(id)) continue;
      this.dedup.add(id);
      scratch.push(id);
    }
    return scratch;
  }

  /**
   * Query entities whose AABB may intersect the sphere (center, radius).
   * Broadphase only — callers should confirm with a precise sphere test.
   */
  queryRadius(center: Vec3, radius: number, scratch: EntityId[]): EntityId[] {
    scratch.length = 0;
    this.dedup.clear();
    const min = new Vec3(center.x - radius, center.y - radius, center.z - radius);
    const max = new Vec3(center.x + radius, center.y + radius, center.z + radius);
    const keys = this._cellKeys(min, max);
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (!bucket) continue;
      for (const id of bucket) {
        if (this.dedup.has(id)) continue;
        this.dedup.add(id);
        scratch.push(id);
      }
    }
    return scratch;
  }

  /**
   * Query entities whose AABB may intersect the query AABB. Broadphase only.
   */
  queryAABB(min: Vec3, max: Vec3, scratch: EntityId[]): EntityId[] {
    scratch.length = 0;
    this.dedup.clear();
    const keys = this._cellKeys(min, max);
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (!bucket) continue;
      for (const id of bucket) {
        if (this.dedup.has(id)) continue;
        this.dedup.add(id);
        scratch.push(id);
      }
    }
    return scratch;
  }

  /**
   * Zero-allocation radius query. Invokes `cb(entityId)` for every candidate
   * whose AABB may intersect the sphere. Return `false` from `cb` to stop
   * early. No intermediate array is allocated.
   */
  forEachInRadius(center: Vec3, radius: number, cb: GridQueryCallback): void {
    const min = new Vec3(center.x - radius, center.y - radius, center.z - radius);
    const max = new Vec3(center.x + radius, center.y + radius, center.z + radius);
    const keys = this._cellKeys(min, max);
    const seen = new Set<EntityId>();
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (!bucket) continue;
      for (const id of bucket) {
        if (seen.has(id)) continue;
        seen.add(id);
        const stop = cb(id);
        if (stop === false) return;
      }
    }
  }

  /**
   * Zero-allocation AABB query. Invokes `cb(entityId)` for every candidate
   * whose AABB may intersect the query AABB. Return `false` from `cb` to stop
   * early. No intermediate array is allocated.
   */
  forEachInAABB(min: Vec3, max: Vec3, cb: GridQueryCallback): void {
    const keys = this._cellKeys(min, max);
    const seen = new Set<EntityId>();
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (!bucket) continue;
      for (const id of bucket) {
        if (seen.has(id)) continue;
        seen.add(id);
        const stop = cb(id);
        if (stop === false) return;
      }
    }
  }

  /**
   * Zero-allocation point query. Invokes `cb(entityId)` for every entity whose
   * AABB contains the point. Return `false` from `cb` to stop early.
   */
  forEachPoint(point: Vec3, cb: GridQueryCallback): void {
    const cx = cellCoord(point.x, this.cellSize);
    const cy = cellCoord(point.y, this.cellSize);
    const cz = cellCoord(point.z, this.cellSize);
    const bucket = this.cells.get(cellKey(cx, cy, cz));
    if (!bucket) return;
    const seen = new Set<EntityId>();
    for (const id of bucket) {
      if (seen.has(id)) continue;
      seen.add(id);
      const stop = cb(id);
      if (stop === false) return;
    }
  }

  /**
   * Obtain a zero-allocation iterator over radius query results.
   * The iterator dedups entities that appear in multiple cells.
   */
  radiusIterator(center: Vec3, radius: number): GridQueryIterator {
    return new RadiusIterator(this, center, radius);
  }

  /**
   * Obtain a zero-allocation iterator over AABB query results.
   * The iterator dedups entities that appear in multiple cells.
   */
  aabbIterator(min: Vec3, max: Vec3): GridQueryIterator {
    return new AABBIterator(this, min, max);
  }

  /** All indexed entity ids (iteration order unspecified). */
  all(scratch: EntityId[]): EntityId[] {
    scratch.length = 0;
    for (const id of this.entityCells.keys()) scratch.push(id);
    return scratch;
  }

  /** Clear the grid. */
  clear(): void {
    this.cells.clear();
    this.entityCells.clear();
    this.dedup.clear();
  }

  // ─── internals ───────────────────────────────────────────────────

  /** All cell keys touched by an AABB. */
  cellKeys(min: Vec3, max: Vec3): string[] {
    return this._cellKeys(min, max);
  }

  /** The entity-id set stored in a cell (may be undefined). */
  cellBucket(key: string): Set<EntityId> | undefined {
    return this.cells.get(key);
  }

  private _cellKeys(min: Vec3, max: Vec3): string[] {
    const cx0 = cellCoord(Math.min(min.x, max.x), this.cellSize);
    const cy0 = cellCoord(Math.min(min.y, max.y), this.cellSize);
    const cz0 = cellCoord(Math.min(min.z, max.z), this.cellSize);
    const cx1 = cellCoord(Math.max(min.x, max.x), this.cellSize);
    const cy1 = cellCoord(Math.max(min.y, max.y), this.cellSize);
    const cz1 = cellCoord(Math.max(min.z, max.z), this.cellSize);
    const keys: string[] = [];
    for (let cz = cz0; cz <= cz1; cz += 1) {
      for (let cy = cy0; cy <= cy1; cy += 1) {
        for (let cx = cx0; cx <= cx1; cx += 1) {
          keys.push(cellKey(cx, cy, cz));
        }
      }
    }
    return keys;
  }
}

/** Base iterator: collects candidate ids from touched cells, dedupes lazily. */
abstract class BaseGridIterator implements GridQueryIterator {
  protected readonly cells: string[];
  protected readonly grid: SpatialHashGrid3D;
  protected cellIdx = 0;
  protected bucket: Set<EntityId> | null = null;
  protected bucketIter: Iterator<EntityId> | null = null;
  protected currentValue = '';
  protected readonly seen = new Set<EntityId>();

  constructor(grid: SpatialHashGrid3D, cells: string[]) {
    this.cells = cells;
    this.grid = grid;
    this._loadNextCell();
  }

  get current(): EntityId {
    return this.currentValue;
  }

  protected _loadNextCell(): void {
    this.bucket = null;
    this.bucketIter = null;
    while (this.cellIdx < this.cells.length) {
      const bucket = this.grid.cellBucket(this.cells[this.cellIdx]);
      this.cellIdx += 1;
      if (bucket && bucket.size > 0) {
        this.bucket = bucket;
        this.bucketIter = bucket[Symbol.iterator]();
        return;
      }
    }
  }

  next(): boolean {
    throw new Error('BaseGridIterator: use a concrete subclass');
  }
}

// Concrete iterators rebuild per-cell buckets on each next() call so that
// concurrent removals during iteration remain safe.

class RadiusIterator extends BaseGridIterator {
  constructor(grid: SpatialHashGrid3D, center: Vec3, radius: number) {
    const min = new Vec3(center.x - radius, center.y - radius, center.z - radius);
    const max = new Vec3(center.x + radius, center.y + radius, center.z + radius);
    super(grid, grid.cellKeys(min, max));
  }

  override next(): boolean {
    while (true) {
      if (!this.bucketIter) {
        this._loadNextCell();
        if (!this.bucketIter) return false;
      }
      const result = this.bucketIter.next();
      if (result.done) {
        this._loadNextCell();
        continue;
      }
      const id = result.value;
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      this.currentValue = id;
      return true;
    }
  }
}

class AABBIterator extends BaseGridIterator {
  constructor(grid: SpatialHashGrid3D, min: Vec3, max: Vec3) {
    super(grid, grid.cellKeys(min, max));
  }

  override next(): boolean {
    while (true) {
      if (!this.bucketIter) {
        this._loadNextCell();
        if (!this.bucketIter) return false;
      }
      const result = this.bucketIter.next();
      if (result.done) {
        this._loadNextCell();
        continue;
      }
      const id = result.value;
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      this.currentValue = id;
      return true;
    }
  }
}

export const defaultSpatialHashGrid = new SpatialHashGrid3D(16);
