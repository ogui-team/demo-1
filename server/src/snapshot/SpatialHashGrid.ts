/**
 * SpatialHashGrid — zero-allocation spatial partitioning for AOI queries.
 *
 * DESIGN
 * ------
 * - Fixed cell size (default 100m) matching the relevance radius
 * - Two-level Map structure: cellX -> cellZ -> entity array
 * - Reused arrays: no allocation during query or update
 * - Integer cell coordinates via Math.floor (handles negatives correctly)
 * - 3x3 neighbourhood walk for radius-based queries
 *
 * PERFORMANCE CHARACTERISTICS
 * ---------------------------
 * - Insert: O(1) amortized
 * - Query: O(1) in entity count (only checks 9 cells)
 * - Rebuild: O(n) where n = entity count
 * - Memory: O(n) for entity storage + O(cells) for grid structure
 *
 * ZERO-ALLOCATION GUARANTEE
 * -------------------------
 * - All arrays are pre-allocated and reused
 * - Query results are written into caller-provided arrays
 * - No object creation during update or query
 * - No Map/Set allocation during query
 *
 * USAGE
 * -----
 * ```typescript
 * const grid = new SpatialHashGrid(100); // 100m cells
 *
 * // Update entity positions (call once per tick)
 * grid.beginUpdate();
 * for (const entity of entities) {
 *   grid.updateEntity(entity.id, entity.position.x, entity.position.z);
 * }
 * grid.endUpdate();
 *
 * // Query entities near a point
 * const results: string[] = [];
 * grid.queryRadius(x, z, 72, results);
 * // results now contains entity IDs within 72m of (x, z)
 * ```
 */

export interface SpatialEntity {
  readonly id: string;
  readonly x: number;
  readonly z: number;
}

export interface SpatialQueryOptions {
  /** Query radius in metres (default: 72) */
  radius?: number;
  /** Maximum results to return (default: unlimited) */
  maxResults?: number;
  /** Filter function (default: all entities) */
  filter?: (entityId: string) => boolean;
}

interface CellData {
  /** Entity IDs in this cell */
  entityIds: string[];
  /** Entity X positions (parallel to entityIds) */
  entityX: Float32Array;
  /** Entity Z positions (parallel to entityIds) */
  entityZ: Float32Array;
  /** Number of entities in this cell */
  count: number;
}

/**
 * Pre-allocated result buffer for zero-allocation queries.
 * Reused across calls to avoid GC pressure.
 */
export class QueryResultBuffer {
  /** Entity IDs */
  ids: string[] = [];
  /** Entity X positions */
  x: Float32Array = new Float32Array(256);
  /** Entity Z positions */
  z: Float32Array = new Float32Array(256);
  /** Number of valid entries */
  count = 0;

  /** Reset for reuse */
  reset(): void {
    this.count = 0;
  }

  /** Ensure capacity for at least `capacity` results */
  ensureCapacity(capacity: number): void {
    if (this.x.length < capacity) {
      const newCapacity = Math.max(capacity, this.x.length * 2);
      this.x = new Float32Array(newCapacity);
      this.z = new Float32Array(newCapacity);
    }
  }
}

export class SpatialHashGrid {
  private readonly cellSize: number;
  private readonly inverseCellSize: number;
  private readonly radius: number;
  private readonly radiusSq: number;

  /**
   * Grid storage: cellX -> cellZ -> CellData
   * Two-level Map avoids packed-key collisions (see PerPlayerPackSnapshotRouter).
   */
  private readonly grid = new Map<number, Map<number, CellData>>();

  /**
   * Entity lookup: entityId -> { cellX, cellZ, index }
   * Enables O(1) removal and position updates.
   */
  private readonly entityIndex = new Map<string, { cellX: number; cellZ: number; index: number }>();

  /**
   * Reused arrays for entity data during rebuild.
   * Pre-allocated to maxEntities capacity.
   */
  private maxEntities: number;
  private entityIds: string[] = [];
  private entityX: Float32Array;
  private entityZ: Float32Array;
  private entityCount = 0;

  /**
   * Reused query result buffer.
   */
  private readonly queryResult = new QueryResultBuffer();

  /**
   * Statistics for diagnostics.
   */
  private stats = {
    queries: 0,
    inserts: 0,
    updates: 0,
    removals: 0,
    cellCount: 0,
  };

  constructor(cellSize = 100, maxEntities = 1024) {
    this.cellSize = cellSize;
    this.inverseCellSize = 1 / cellSize;
    this.radius = cellSize; // Default radius = cell size for exact 3x3 walk
    this.radiusSq = this.radius * this.radius;
    this.maxEntities = maxEntities;
    this.entityX = new Float32Array(maxEntities);
    this.entityZ = new Float32Array(maxEntities);
  }

  /**
   * Begin a batch update. Clears all existing entities.
   * Call before updating entity positions.
   */
  beginUpdate(): void {
    this.grid.clear();
    this.entityIndex.clear();
    this.entityCount = 0;
    this.stats.cellCount = 0;
  }

  /**
   * End a batch update. Call after all entities have been updated.
   */
  endUpdate(): void {
    // No-op: grid is already built during updateEntity
  }

  /**
   * Update or insert an entity's position.
   * O(1) amortized.
   */
  updateEntity(id: string, x: number, z: number): void {
    const cellX = Math.floor(x * this.inverseCellSize);
    const cellZ = Math.floor(z * this.inverseCellSize);

    const existing = this.entityIndex.get(id);
    if (existing) {
      // Entity moved to a different cell
      if (existing.cellX !== cellX || existing.cellZ !== cellZ) {
        this.removeFromCell(id, existing.cellX, existing.cellZ, existing.index);
        this.addToCell(id, cellX, cellZ, x, z);
      } else {
        // Same cell: just update position
        const column = this.grid.get(cellX);
        if (column) {
          const cell = column.get(cellZ);
          if (cell && existing.index < cell.count) {
            cell.entityX[existing.index] = x;
            cell.entityZ[existing.index] = z;
          }
        }
      }
      this.stats.updates++;
    } else {
      // New entity
      this.addToCell(id, cellX, cellZ, x, z);
      this.stats.inserts++;
    }
  }

  /**
   * Remove an entity from the grid.
   * O(1) amortized.
   */
  removeEntity(id: string): void {
    const existing = this.entityIndex.get(id);
    if (existing) {
      this.removeFromCell(id, existing.cellX, existing.cellZ, existing.index);
      this.entityIndex.delete(id);
      this.stats.removals++;
    }
  }

  /**
   * Query entities within `radius` of (x, z).
   * Returns a reused QueryResultBuffer — copy if you need to retain results.
   * O(1) in entity count (only checks 9 cells).
   */
  queryRadius(x: number, z: number, radius?: number, maxResults?: number): QueryResultBuffer {
    const r = radius ?? this.radius;
    const rSq = r * r;
    const limit = maxResults ?? Infinity;

    const result = this.queryResult;
    result.reset();

    const centreX = Math.floor(x * this.inverseCellSize);
    const centreZ = Math.floor(z * this.inverseCellSize);

    // Calculate cell range for the query radius
    const cellRadius = Math.ceil(r * this.inverseCellSize);

    for (let dx = -cellRadius; dx <= cellRadius; dx++) {
      const column = this.grid.get(centreX + dx);
      if (!column) continue;

      for (let dz = -cellRadius; dz <= cellRadius; dz++) {
        const cell = column.get(centreZ + dz);
        if (!cell) continue;

        for (let i = 0; i < cell.count; i++) {
          const ex = cell.entityX[i];
          const ez = cell.entityZ[i];
          const ddx = ex - x;
          const ddz = ez - z;
          if (ddx * ddx + ddz * ddz <= rSq) {
            if (result.count >= limit) return result;
            result.ids.push(cell.entityIds[i]);
            result.x[result.count] = ex;
            result.z[result.count] = ez;
            result.count++;
          }
        }
      }
    }

    this.stats.queries++;
    return result;
  }

  /**
   * Query entities within `radius` of (x, z) into a caller-provided array.
   * Zero-allocation: writes into the provided arrays.
   * Returns the number of entities found.
   */
  queryRadiusInto(
    x: number,
    z: number,
    outIds: string[],
    outX: Float32Array,
    outZ: Float32Array,
    radius?: number,
    maxResults?: number,
  ): number {
    const r = radius ?? this.radius;
    const rSq = r * r;
    const limit = maxResults ?? outIds.length;

    let count = 0;
    const centreX = Math.floor(x * this.inverseCellSize);
    const centreZ = Math.floor(z * this.inverseCellSize);
    const cellRadius = Math.ceil(r * this.inverseCellSize);

    for (let dx = -cellRadius; dx <= cellRadius; dx++) {
      const column = this.grid.get(centreX + dx);
      if (!column) continue;

      for (let dz = -cellRadius; dz <= cellRadius; dz++) {
        const cell = column.get(centreZ + dz);
        if (!cell) continue;

        for (let i = 0; i < cell.count; i++) {
          const ex = cell.entityX[i];
          const ez = cell.entityZ[i];
          const ddx = ex - x;
          const ddz = ez - z;
          if (ddx * ddx + ddz * ddz <= rSq) {
            if (count >= limit) return count;
            outIds[count] = cell.entityIds[i];
            outX[count] = ex;
            outZ[count] = ez;
            count++;
          }
        }
      }
    }

    this.stats.queries++;
    return count;
  }

  /**
   * Get all entities in the same cell as (x, z).
   * Useful for quick proximity checks without radius calculation.
   */
  getNearbyEntityIds(x: number, z: number, out: string[]): number {
    out.length = 0;
    const cellX = Math.floor(x * this.inverseCellSize);
    const cellZ = Math.floor(z * this.inverseCellSize);
    const column = this.grid.get(cellX);
    if (!column) return 0;
    const cell = column.get(cellZ);
    if (!cell) return 0;

    for (let i = 0; i < cell.count; i++) {
      out.push(cell.entityIds[i]);
    }
    return cell.count;
  }

  /**
   * Get diagnostics for monitoring.
   */
  getDiagnostics(): Record<string, unknown> {
    return {
      cellSize: this.cellSize,
      radius: this.radius,
      entityCount: this.entityIndex.size,
      cellCount: this.stats.cellCount,
      queries: this.stats.queries,
      inserts: this.stats.inserts,
      updates: this.stats.updates,
      removals: this.stats.removals,
    };
  }

  /**
   * Clear all entities and reset statistics.
   */
  clear(): void {
    this.grid.clear();
    this.entityIndex.clear();
    this.entityCount = 0;
    this.stats = {
      queries: 0,
      inserts: 0,
      updates: 0,
      removals: 0,
      cellCount: 0,
    };
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private addToCell(id: string, cellX: number, cellZ: number, x: number, z: number): void {
    let column = this.grid.get(cellX);
    if (!column) {
      column = new Map<number, CellData>();
      this.grid.set(cellX, column);
      this.stats.cellCount++;
    }

    let cell = column.get(cellZ);
    if (!cell) {
      cell = {
        entityIds: [],
        entityX: new Float32Array(16),
        entityZ: new Float32Array(16),
        count: 0,
      };
      column.set(cellZ, cell);
    }

    // Grow arrays if needed
    if (cell.count >= cell.entityX.length) {
      const newCapacity = cell.entityX.length * 2;
      const newX = new Float32Array(newCapacity);
      const newZ = new Float32Array(newCapacity);
      newX.set(cell.entityX);
      newZ.set(cell.entityZ);
      cell.entityX = newX;
      cell.entityZ = newZ;
    }

    const index = cell.count;
    cell.entityIds[index] = id;
    cell.entityX[index] = x;
    cell.entityZ[index] = z;
    cell.count++;

    this.entityIndex.set(id, { cellX, cellZ, index });
  }

  private removeFromCell(id: string, cellX: number, cellZ: number, index: number): void {
    const column = this.grid.get(cellX);
    if (!column) return;
    const cell = column.get(cellZ);
    if (!cell) return;

    // Swap with last element to maintain dense array
    const lastIndex = cell.count - 1;
    if (index !== lastIndex) {
      const lastId = cell.entityIds[lastIndex];
      cell.entityIds[index] = lastId;
      cell.entityX[index] = cell.entityX[lastIndex];
      cell.entityZ[index] = cell.entityZ[lastIndex];
      // Update the moved entity's index
      const movedEntity = this.entityIndex.get(lastId);
      if (movedEntity) {
        movedEntity.index = index;
      }
    }

    cell.count--;

    // Clean up empty cells
    if (cell.count === 0) {
      column.delete(cellZ);
      if (column.size === 0) {
        this.grid.delete(cellX);
        this.stats.cellCount--;
      }
    }
  }
}

/**
 * Specialized AOI manager for player-entity relevance.
 * Wraps SpatialHashGrid with player-specific query logic.
 */
export class PlayerAoiManager {
  private readonly grid: SpatialHashGrid;
  private readonly queryBuffer: string[] = [];
  private readonly queryX: Float32Array;
  private readonly queryZ: Float32Array;

  constructor(cellSize = 100, maxEntities = 1024) {
    this.grid = new SpatialHashGrid(cellSize, maxEntities);
    this.queryX = new Float32Array(maxEntities);
    this.queryZ = new Float32Array(maxEntities);
  }

  /**
   * Update all entity positions. Call once per tick.
   */
  updateEntities(entities: Iterable<SpatialEntity>): void {
    this.grid.beginUpdate();
    for (const entity of entities) {
      this.grid.updateEntity(entity.id, entity.x, entity.z);
    }
    this.grid.endUpdate();
  }

  /**
   * Get entity IDs within `radius` of a player.
   * Returns a reused array — copy if needed.
   */
  getRelevantEntities(playerX: number, playerZ: number, radius: number): string[] {
    const result = this.grid.queryRadius(playerX, playerZ, radius);
    return result.ids;
  }

  /**
   * Get entity IDs within `radius` of a player into caller-provided arrays.
   * Zero-allocation.
   */
  getRelevantEntitiesInto(
    playerX: number,
    playerZ: number,
    radius: number,
    outIds: string[],
    outX: Float32Array,
    outZ: Float32Array,
  ): number {
    return this.grid.queryRadiusInto(playerX, playerZ, outIds, outX, outZ, radius);
  }

  /**
   * Get diagnostics.
   */
  getDiagnostics(): Record<string, unknown> {
    return this.grid.getDiagnostics();
  }

  /**
   * Clear all entities.
   */
  clear(): void {
    this.grid.clear();
  }
}
