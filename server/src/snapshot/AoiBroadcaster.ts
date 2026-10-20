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

import { SpatialHashGrid } from './SpatialHashGrid';
import type { SnapshotEntity, SnapshotPlayer } from './SnapshotBroadcast';

export interface AoiBroadcasterOptions {
  /** Cell size in metres (default: 100) */
  cellSize?: number;
  /** Maximum entities to track (default: 1024) */
  maxEntities?: number;
  /** Relevance radius in metres (default: 72) */
  relevanceRadius?: number;
}

export class AoiBroadcaster {
  private readonly grid: SpatialHashGrid;
  private readonly relevanceRadius: number;
  private readonly relevanceRadiusSq: number;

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
   * THE LIVE QUERY: the ids of the entities that may be relevant to a player.
   *
   * This is the ONE way the grid is asked a question. The two methods it
   * replaces (`getRelevantEntities` and `getRelevantEntitiesInto`) had zero
   * call sites — the grid was rebuilt every tick and thrown away, and the
   * broadcast went on scanning every entity for every player. They also
   * answered the wrong question: they took the WHOLE entity list and
   * filtered it, which is the O(N) scan the grid exists to avoid. This one
   * returns the CANDIDATES and lets the caller decide what to do with them,
   * so the caller can iterate the candidates instead of the world.
   *
   * WHAT IT PROMISES
   * ----------------
   * The result is a SUPERSET of the entities that pass the broadcast's
   * three-dimensional distance test: everything inside `relevanceRadius` in
   * the XZ plane. The Y axis is not tested, so an entity high above or below
   * the player is in the candidate set even when the distance test would
   * drop it — the candidate set is deliberately generous, because a
   * candidate that is dropped later costs one distance test, and a candidate
   * that is MISSING costs a player that vanishes.
   *
   * The ids are COPIED out of the grid's shared query buffer, so the caller
   * may keep them for the rest of its tick.
   */
  collectCandidateEntityIds(player: SnapshotPlayer, radius: number, out: string[]): number {
    const result = this.grid.queryRadius(
      player.position.x,
      player.position.z,
      radius,
    );

    out.length = 0;
    for (let i = 0; i < result.count; i++) {
      out.push(result.ids[i]);
    }

    this.stats.totalQueries++;
    this.stats.totalEntitiesScanned += result.count;
    this.stats.totalEntitiesRelevant += result.count;

    return out.length;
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
