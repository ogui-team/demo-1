// File: client/src/1-kernel/core/world/ProceduralEntitySuppression.ts
// Phase 2 / P1 — World Data & Persistence.
//
// Suppression registry for procedural entities. When a player destroys a
// procedural tree/rock/mob or replaces it with a building, the generator must
// not respawn a procedural entity at that coordinate on the next chunk pass.
// This registry owns that suppression so procedural generation and manual
// placement never fight over the same spot.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - Deterministic suppression tokens via WorldSeed.
//  - Grid-cell spatial index (8 m) so lookups are O(1) per cell.

import { WorldSeed, type WorldSeedKind } from '@engine/0-foundation/public-api';

export const SUPPRESSION_KIND: WorldSeedKind = 'suppression';

export interface SuppressionRecord {
  readonly token: string;
  readonly x: number;
  readonly z: number;
  readonly entityType: string | undefined;
  readonly ts: number;
}

interface SuppressionIndex {
  byToken: Map<string, SuppressionRecord>;
  byCell: Map<string, SuppressionRecord[]>;
  byEntityId: Map<string, string>;
}

function suppressionCellKey(x: number, z: number): string {
  return `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
}

let _suppressionCounter = 0;

function allocateSuppressionToken(x: number, z: number): string {
  const derived = WorldSeed.derive(SUPPRESSION_KIND, _suppressionCounter);
  _suppressionCounter += 1;
  return `supp_${derived >>> 0}_${Math.floor(x)}_${Math.floor(z)}`;
}

export class ProceduralEntitySuppression {
  private readonly index: SuppressionIndex = {
    byToken: new Map(),
    byCell: new Map(),
    byEntityId: new Map(),
  };

  /** Number of active suppressions. */
  get count(): number {
    return this.index.byToken.size;
  }

  /**
   * Suppress procedural generation at a world coordinate.
   *
   * Called when a procedural entity is destroyed or replaced by a building at
   * (x, z). Returns the suppression token.
   */
  suppressAt(x: number, z: number, entityType?: string): string {
    const token = allocateSuppressionToken(x, z);
    const record: SuppressionRecord = {
      token,
      x,
      z,
      entityType,
      ts: Date.now(),
    };
    this.index.byToken.set(token, record);
    const cell = suppressionCellKey(x, z);
    const bucket = this.index.byCell.get(cell);
    if (bucket) bucket.push(record);
    else this.index.byCell.set(cell, [record]);
    return token;
  }

  /** Suppress a procedural entity by id, anchoring it at (x, z). */
  suppressEntity(entityId: string, x: number, z: number, entityType?: string): string {
    const token = this.suppressAt(x, z, entityType);
    this.index.byEntityId.set(entityId, token);
    return token;
  }

  /** True if procedural generation at (x, z) is suppressed. */
  isSuppressedAt(x: number, z: number): boolean {
    const bucket = this.index.byCell.get(suppressionCellKey(x, z));
    if (!bucket) return false;
    return bucket.some((record) => record.x === x && record.z === z);
  }

  /** True if the entity id is suppressed. */
  isEntitySuppressed(entityId: string): boolean {
    return this.index.byEntityId.has(entityId);
  }

  /** The suppression record for a coordinate, if any. */
  getSuppressionAt(x: number, z: number): SuppressionRecord | undefined {
    const bucket = this.index.byCell.get(suppressionCellKey(x, z));
    if (!bucket) return undefined;
    return bucket.find((record) => record.x === x && record.z === z);
  }

  /** Remove suppression at a coordinate. Returns true if something was removed. */
  unsuppressAt(x: number, z: number): boolean {
    const cell = suppressionCellKey(x, z);
    const bucket = this.index.byCell.get(cell);
    if (!bucket) return false;
    const idx = bucket.findIndex((record) => record.x === x && record.z === z);
    if (idx === -1) return false;
    const record = bucket[idx];
    bucket.splice(idx, 1);
    if (bucket.length === 0) this.index.byCell.delete(cell);
    this.index.byToken.delete(record.token);
    return true;
  }

  /** Remove suppression for an entity id. Returns true if something was removed. */
  unsuppressEntity(entityId: string): boolean {
    const token = this.index.byEntityId.get(entityId);
    if (!token) return false;
    this.index.byEntityId.delete(entityId);
    const record = this.index.byToken.get(token);
    if (record) {
      this.index.byToken.delete(token);
      const bucket = this.index.byCell.get(suppressionCellKey(record.x, record.z));
      if (bucket) {
        bucket.splice(bucket.findIndex((r) => r.token === token), 1);
        if (bucket.length === 0) this.index.byCell.delete(suppressionCellKey(record.x, record.z));
      }
    }
    return true;
  }

  /** All suppression records. */
  getSuppressions(): SuppressionRecord[] {
    return [...this.index.byToken.values()];
  }

  /** Clear all suppressions (world reset / new seed). */
  clear(): void {
    this.index.byToken.clear();
    this.index.byCell.clear();
    this.index.byEntityId.clear();
    _suppressionCounter = 0;
  }
}

export const proceduralEntitySuppression = new ProceduralEntitySuppression();
