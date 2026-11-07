// File: client/src/1-kernel/core/world/WorldDeltaManager.ts
// Phase 2 / P1 — World Data & Persistence.
//
// Delta layer that sits over the procedural generation seeded by WorldSeed.
// A delta is a durable record of a manual world modification: terrain edits,
// placed entities, or deleted entities. Every delta receives a deterministic
// deltaId derived from (seed, kind, index) via WorldSeed, so the same world
// seed produces the same delta sequence on every client and the server.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - All allocation is deterministic via WorldSeed; no Math.random.
//  - DeltaIds are stable across sessions for the same seed.

import { WorldSeed, type WorldSeedKind } from '@engine/0-foundation/public-api';
import type { Vector3 } from '@engine/1-kernel/core/public-api';

export const DELTA_KIND: WorldSeedKind = 'delta';

export interface DeltaEntry {
  readonly deltaId: string;
  readonly kind: DeltaKind;
  readonly ts: number;
}

export type DeltaKind = 'terrain_edit' | 'entity_placed' | 'entity_deleted';

export interface TerrainDelta extends DeltaEntry {
  readonly kind: 'terrain_edit';
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly radius: number;
}

export interface EntityPlacedDelta extends DeltaEntry {
  readonly kind: 'entity_placed';
  readonly entityId: string;
  readonly type: string;
  readonly position: Vector3;
  readonly rotation: Vector3;
  readonly scale: Vector3;
}

export interface EntityDeletedDelta extends DeltaEntry {
  readonly kind: 'entity_deleted';
  readonly entityId: string;
  readonly type: string;
  readonly position: Vector3;
}

export type AnyDelta = TerrainDelta | EntityPlacedDelta | EntityDeletedDelta;

interface DeltaIndex {
  byId: Map<string, AnyDelta>;
  byTerrainCell: Map<string, TerrainDelta[]>;
  byEntityId: Map<string, AnyDelta[]>;
}

function terrainCellKey(x: number, z: number): string {
  return `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
}

let _counter = 0;

function allocateDeltaId(kind: DeltaKind): string {
  const base = WorldSeed.derive(DELTA_KIND, _counter);
  _counter += 1;
  return `delta_${base >>> 0}_${kind}`;
}

export class WorldDeltaManager {
  private readonly index: DeltaIndex = {
    byId: new Map(),
    byTerrainCell: new Map(),
    byEntityId: new Map(),
  };

  /** Number of deltas currently recorded. */
  get count(): number {
    return this.index.byId.size;
  }

  /** Record a terrain edit delta. Returns the allocated deltaId. */
  recordTerrainEdit(x: number, z: number, height: number, radius: number): string {
    const deltaId = allocateDeltaId('terrain_edit');
    const delta: TerrainDelta = {
      deltaId,
      kind: 'terrain_edit',
      ts: Date.now(),
      x,
      z,
      height,
      radius,
    };
    this.index.byId.set(deltaId, delta);
    const cell = terrainCellKey(x, z);
    const bucket = this.index.byTerrainCell.get(cell);
    if (bucket) bucket.push(delta);
    else this.index.byTerrainCell.set(cell, [delta]);
    return deltaId;
  }

  /** Record a manual entity placement delta. Returns the allocated deltaId. */
  recordEntityPlaced(
    entityId: string,
    type: string,
    position: Vector3,
    rotation: Vector3,
    scale: Vector3,
  ): string {
    const deltaId = allocateDeltaId('entity_placed');
    const delta: EntityPlacedDelta = {
      deltaId,
      kind: 'entity_placed',
      ts: Date.now(),
      entityId,
      type,
      position: { ...position },
      rotation: { ...rotation },
      scale: { ...scale },
    };
    this.index.byId.set(deltaId, delta);
    const byEntity = this.index.byEntityId.get(entityId);
    if (byEntity) byEntity.push(delta);
    else this.index.byEntityId.set(entityId, [delta]);
    return deltaId;
  }

  /** Record a manual entity deletion delta. Returns the allocated deltaId. */
  recordEntityDeleted(entityId: string, type: string, position: Vector3): string {
    const deltaId = allocateDeltaId('entity_deleted');
    const delta: EntityDeletedDelta = {
      deltaId,
      kind: 'entity_deleted',
      ts: Date.now(),
      entityId,
      type,
      position: { ...position },
    };
    this.index.byId.set(deltaId, delta);
    const byEntity = this.index.byEntityId.get(entityId);
    if (byEntity) byEntity.push(delta);
    else this.index.byEntityId.set(entityId, [delta]);
    return deltaId;
  }

  /** Get a delta by id. */
  getDelta(deltaId: string): AnyDelta | undefined {
    return this.index.byId.get(deltaId);
  }

  /** All terrain deltas whose cell contains (x, z). */
  terrainDeltasAt(x: number, z: number): TerrainDelta[] {
    const cell = terrainCellKey(x, z);
    return [...(this.index.byTerrainCell.get(cell) ?? [])];
  }

  /** All deltas touching a given entity id. */
  entityDeltas(entityId: string): AnyDelta[] {
    return [...(this.index.byEntityId.get(entityId) ?? [])];
  }

  /** All terrain deltas. */
  getTerrainDeltas(): TerrainDelta[] {
    return [...this.index.byId.values()].filter(
      (delta): delta is TerrainDelta => delta.kind === 'terrain_edit',
    );
  }

  /** All entity placement deltas. */
  getPlacedEntities(): EntityPlacedDelta[] {
    return [...this.index.byId.values()].filter(
      (delta): delta is EntityPlacedDelta => delta.kind === 'entity_placed',
    );
  }

  /** All entity deletion deltas. */
  getDeletedEntities(): EntityDeletedDelta[] {
    return [...this.index.byId.values()].filter(
      (delta): delta is EntityDeletedDelta => delta.kind === 'entity_deleted',
    );
  }

  /** Clear all deltas (world reset / new seed). */
  clear(): void {
    this.index.byId.clear();
    this.index.byTerrainCell.clear();
    this.index.byEntityId.clear();
    _counter = 0;
  }
}

export const worldDeltaManager = new WorldDeltaManager();
