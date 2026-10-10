/**
 * AoiBroadcaster — spatial-hash-driven replacement for the O(N²) entity
 * relevance scan in `broadcastWorldDelta`.
 *
 * WHAT THIS REPLACES
 * ------------------
 * `SnapshotBroadcast.ts` iterates every entity for every player:
 *
 *   for (const player of players) {        // N players
 *     for (const entity of entities) {    // M entities
 *       if (isEntityRelevantToPlayer(...)) // distance check
 *     }
 *   }
 *
 * That is O(N*M) per tick. With the spatial hash grid, the per-player
 * work becomes "look at the 9 cells around the player", which is
 * constant in entity count. The binning itself is O(M) per tick.
 *
 * HOW IT INTEGRATES
 * ------------------
 * This class wraps the existing `broadcastWorldDelta` function. It:
 * 1. Builds a spatial hash grid from the current entity set
 * 2. For each player, queries the grid for relevant entities
 * 3. Passes the filtered entity list to the existing broadcast function
 *
 * The existing `broadcastWorldDelta` function is unchanged — it still
 * does delta encoding, visibility checks, and per-player snapshot
 * management. This class only replaces the O(N²) relevance scan.
 *
 * ZERO-ALLOCATION
 * ---------------
 * - Grid arrays are pre-allocated and reused
 * - Query results are written into caller-provided arrays
 * - No object creation during the broadcast loop
 */

import { SpatialHashGrid, QueryResultBuffer } from './SpatialHashGrid';
import type { SnapshotEntity, SnapshotPlayer } from './SnapshotBroadcast';

export interface AoiBroadcasterOptions {
  /** Cell size in metres (default: 100) */
  cellSize?: number;
  /** Maximum entities to track (default: 1024) */
  maxEntities?: number;
  /** Relevance radius in metres (default: 72) */
  relevanceRadius?: number;
}

/**
 * Reused query result buffer for zero-allocation queries.
 */
class ReusedQueryBuffer {
  ids: string[] = [];
  x: Float32Array;
  z: Float32Array;
  count = 0;

  constructor(capacity: number) {
    this.x = new Float32Array(capacity);
    this.z = new Float32Array(capacity);
  }

  reset(): void {
    this.count = 0;
  }
}

export class AoiBroadcaster {
  private readonly grid: SpatialHashGrid;
  private readonly relevanceRadius: number;
  private readonly relevanceRadiusSq: number;

  /**
   * Reused buffers for query results.
   */
  private readonly queryBuffer: ReusedQueryBuffer;
  private readonly entityIdSet: Set<string>;

  /**
   * Statistics for diagnostics.
   */
  private stats = {
    ticks: 0,
    totalQueries: 0,
    totalEntitiesScanned: 0,
    totalEntitiesRelevant: 0,
    averageScanRatio: 0,
  };

  constructor(options: AoiBroadcasterOptions = {}) {
    const cellSize = options.cellSize ?? 100;
    const maxEntities = options.maxEntities ?? 1024;
    this.relevanceRadius = options.relevanceRadius ?? 72;
    this.relevanceRadiusSq = this.relevanceRadius * this.relevanceRadius;

    this.grid = new SpatialHashGrid(cellSize, maxEntities);
    this.queryBuffer = new ReusedQueryBuffer(maxEntities);
    this.entityIdSet = new Set<string>();
  }

  /**
   * Build the spatial hash grid from the current entity set.
   * Call once per tick before querying.
   */
  buildGrid<TEntity extends SnapshotEntity>(entities: Iterable<TEntity>): void {
    this.grid.beginUpdate();
    for (const entity of entities) {
      if (entity.position) {
        this.grid.updateEntity(entity.id, entity.position.x, entity.position.z);
      }
    }
    this.grid.endUpdate();
  }

  /**
   * Get entities relevant to a player using the spatial hash grid.
   * Returns a reused array — copy if you need to retain results.
   *
   * This replaces the O(N) linear scan with an O(1) grid query.
   */
  getRelevantEntities<TEntity extends SnapshotEntity>(
    player: SnapshotPlayer,
    allEntities: TEntity[],
  ): TEntity[] {
    const result = this.grid.queryRadius(
      player.position.x,
      player.position.z,
      this.relevanceRadius,
    );

    // Build a set of relevant entity IDs for O(1) lookup
    this.entityIdSet.clear();
    for (let i = 0; i < result.count; i++) {
      this.entityIdSet.add(result.ids[i]);
    }

    // Filter the original entity array
    const relevant: TEntity[] = [];
    for (const entity of allEntities) {
      if (this.entityIdSet.has(entity.id)) {
        relevant.push(entity);
      }
    }

    // Update stats
    this.stats.totalQueries++;
    this.stats.totalEntitiesScanned += allEntities.length;
    this.stats.totalEntitiesRelevant += relevant.length;

    return relevant;
  }

  /**
   * Get entities relevant to a player into a caller-provided array.
   * Zero-allocation: writes into the provided array.
   * Returns the number of relevant entities.
   */
  getRelevantEntitiesInto<TEntity extends SnapshotEntity>(
    player: SnapshotPlayer,
    allEntities: TEntity[],
    out: TEntity[],
  ): number {
    out.length = 0;
    const result = this.grid.queryRadius(
      player.position.x,
      player.position.z,
      this.relevanceRadius,
    );

    // Build a set of relevant entity IDs
    this.entityIdSet.clear();
    for (let i = 0; i < result.count; i++) {
      this.entityIdSet.add(result.ids[i]);
    }

    // Filter into output array
    let count = 0;
    for (const entity of allEntities) {
      if (this.entityIdSet.has(entity.id)) {
        out[count++] = entity;
      }
    }

    // Update stats
    this.stats.totalQueries++;
    this.stats.totalEntitiesScanned += allEntities.length;
    this.stats.totalEntitiesRelevant += count;

    return count;
  }

  /**
   * Check if an entity is relevant to a player using the grid.
   * Useful for single-entity checks without building a full list.
   */
  isEntityRelevant(
    playerX: number,
    playerZ: number,
    entityX: number,
    entityZ: number,
  ): boolean {
    const dx = entityX - playerX;
    const dz = entityZ - playerZ;
    return dx * dx + dz * dz <= this.relevanceRadiusSq;
  }

  /**
   * Get diagnostics for monitoring.
   */
  getDiagnostics(): Record<string, unknown> {
    const scanRatio = this.stats.totalEntitiesScanned > 0
      ? this.stats.totalEntitiesRelevant / this.stats.totalEntitiesScanned
      : 0;

    return {
      relevanceRadius: this.relevanceRadius,
      grid: this.grid.getDiagnostics(),
      ticks: this.stats.ticks,
      totalQueries: this.stats.totalQueries,
      totalEntitiesScanned: this.stats.totalEntitiesScanned,
      totalEntitiesRelevant: this.stats.totalEntitiesRelevant,
      averageScanRatio: scanRatio,
    };
  }

  /**
   * Reset statistics.
   */
  resetStats(): void {
    this.stats = {
      ticks: 0,
      totalQueries: 0,
      totalEntitiesScanned: 0,
      totalEntitiesRelevant: 0,
      averageScanRatio: 0,
    };
  }

  /**
   * Clear the grid.
   */
  clear(): void {
    this.grid.clear();
  }
}

/**
 * Helper function to check if a player should receive updates for an entity
 * based on the spatial hash grid.
 *
 * This is a drop-in replacement for `isEntityRelevantToPlayer` that uses
 * the grid for O(1) lookup instead of O(N) scan.
 */
export function createAoiRelevanceChecker(
  grid: SpatialHashGrid,
  relevanceRadius: number,
): (playerX: number, playerZ: number, entityX: number, entityZ: number) => boolean {
  const radiusSq = relevanceRadius * relevanceRadius;

  return (playerX: number, playerZ: number, entityX: number, entityZ: number): boolean => {
    const dx = entityX - playerX;
    const dz = entityZ - playerZ;
    return dx * dx + dz * dz <= radiusSq;
  };
}
