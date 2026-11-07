// File: client/src/1-kernel/ecs/ArchetypeBitmaskIndexer.ts
// Phase 3 — ECS Component Pool Manager & High-Performance Archetype Core.
//
// Fast-query engine using bitmasks for O(1) entity filtering. Each component
// type is assigned a bit position (0..31); an entity's archetype is the
// 32-bit mask of the components it carries. Entities are grouped by mask, so
// archetypal queries are a single Map lookup, and superset/subset queries scan
// only the (small) set of distinct archetypes — never every entity.
//
// Design rules:
//  - Data-driven only: numbers + entity ids, no DOM / UI imports.
//  - Deterministic: same add/remove sequence → same masks & query results.
//  - Max 32 component types (uint32 bitmask); type ids are bit positions.
//  - O(1) add/remove/has; O(1) exact-archetype query; O(distinct archetypes)
//    for superset/subset queries (independent of total entity count).

import { assertSmi } from '@engine/0-foundation/foundation/SmiNumbers';

export type ComponentTypeId = number;
export type EntityId = number;

const MAX_COMPONENTS = 32;
const MASK_ALL = 0xffffffff;

function bit(typeId: ComponentTypeId): number {
  return 1 << typeId;
}

/**
 * Validates and clamps a component type id to a bit position.
 */
function typeIdToBit(typeId: ComponentTypeId): number {
  assertSmi(typeId, 'ArchetypeBitmaskIndexer typeId');
  if (!Number.isInteger(typeId) || typeId < 0 || typeId >= MAX_COMPONENTS) {
    throw new RangeError(
      `ArchetypeBitmaskIndexer: typeId ${typeId} out of range [0, ${MAX_COMPONENTS}).`,
    );
  }
  return bit(typeId);
}

/**
 * Bitmask indexer over entity archetypes.
 *
 * `entityMask` maps entity -> current mask. `entitiesByMask` maps mask -> set
 * of entities carrying exactly that mask. Both stay in lockstep on every
 * add/remove, so queries never need to scan all entities.
 */
export class ArchetypeBitmaskIndexer {
  private readonly entityMask = new Map<EntityId, number>();
  private readonly entitiesByMask = new Map<number, Set<EntityId>>();

  /** Number of tracked entities. */
  get entityCount(): number {
    return this.entityMask.size;
  }

  /** Number of distinct archetypes (masks) currently in use. */
  get archetypeCount(): number {
    return this.entitiesByMask.size;
  }

  /** All masks currently in use. */
  get masks(): number[] {
    return [...this.entitiesByMask.keys()];
  }

  /** True when the entity is tracked. */
  has(entityId: EntityId): boolean {
    return this.entityMask.has(entityId);
  }

  /** The archetype mask of `entityId`, or 0 when untracked. */
  getMask(entityId: EntityId): number {
    return this.entityMask.get(entityId) ?? 0;
  }

  private _entitiesFor(mask: number): Set<EntityId> | undefined {
    return this.entitiesByMask.get(mask);
  }

  private _addToMask(entityId: EntityId, mask: number): void {
    let set = this.entitiesByMask.get(mask);
    if (!set) {
      set = new Set();
      this.entitiesByMask.set(mask, set);
    }
    set.add(entityId);
  }

  private _removeFromMask(entityId: EntityId, mask: number): void {
    const set = this.entitiesByMask.get(mask);
    if (!set) return;
    set.delete(entityId);
    if (set.size === 0) this.entitiesByMask.delete(mask);
  }

  /**
   * Add component `typeId` to `entityId` (set its bit).
   */
  addComponent(entityId: EntityId, typeId: ComponentTypeId): void {
    assertSmi(entityId, 'ArchetypeBitmaskIndexer.addComponent entityId');
    const b = typeIdToBit(typeId);
    const prev = this.entityMask.get(entityId) ?? 0;
    const next = prev | b;
    if (next === prev) return; // already has it
    this._removeFromMask(entityId, prev);
    this._addToMask(entityId, next);
    this.entityMask.set(entityId, next);
  }

  /** Remove component `typeId` from `entityId` (clear its bit). */
  removeComponent(entityId: EntityId, typeId: ComponentTypeId): void {
    assertSmi(entityId, 'ArchetypeBitmaskIndexer.removeComponent entityId');
    const b = typeIdToBit(typeId);
    const prev = this.entityMask.get(entityId) ?? 0;
    const next = prev & ~b;
    if (next === prev) return; // didn't have it
    this._removeFromMask(entityId, prev);
    this._addToMask(entityId, next);
    this.entityMask.set(entityId, next);
  }

  /**
   * Replace `entityId`'s whole archetype mask. Useful for bulk archetype
   * switches (e.g. morphing a unit).
   */
  setMask(entityId: EntityId, mask: number): void {
    assertSmi(entityId, 'ArchetypeBitmaskIndexer.setMask entityId');
    if (!Number.isInteger(mask) || mask < 0 || mask > MASK_ALL) {
      throw new RangeError(`ArchetypeBitmaskIndexer: mask out of uint32 range.`);
    }
    const prev = this.entityMask.get(entityId) ?? 0;
    const next = mask;
    if (next === prev) return;
    this._removeFromMask(entityId, prev);
    this._addToMask(entityId, next);
    this.entityMask.set(entityId, next);
  }

  /** Remove `entityId` entirely (untrack it). */
  removeEntity(entityId: EntityId): boolean {
    const prev = this.entityMask.get(entityId);
    if (prev === undefined) return false;
    this._removeFromMask(entityId, prev);
    this.entityMask.delete(entityId);
    return true;
  }

  /** True when `entityId` carries every bit in `mask`. */
  hasAll(entityId: EntityId, mask: ComponentTypeId | number): boolean {
    const m = typeof mask === 'number' ? mask : bit(mask);
    return (this.getMask(entityId) & m) === m;
  }

  /** True when `entityId` carries at least one bit in `mask`. */
  hasAny(entityId: EntityId, mask: ComponentTypeId | number): boolean {
    const m = typeof mask === 'number' ? mask : bit(mask);
    return (this.getMask(entityId) & m) !== 0;
  }

  /**
   * Entities carrying exactly `mask` (exact archetype match). O(1).
   */
  entitiesWithMask(mask: number): Set<EntityId> {
    return this.entitiesByMask.get(mask) ?? new Set();
  }

  /**
   * Entities whose archetype includes ALL bits of `mask` (superset query).
   * Exact match is O(1); superset scans distinct archetypes (not all entities).
   */
  queryEntitiesWithAll(mask: ComponentTypeId | number): Set<EntityId> {
    const m = typeof mask === 'number' ? mask : bit(mask);
    const result = new Set<EntityId>();
    for (const [archMask, entities] of this.entitiesByMask) {
      if ((archMask & m) === m) {
        for (const e of entities) result.add(e);
      }
    }
    return result;
  }

  /**
   * Entities whose archetype includes AT LEAST ONE bit of `mask`.
   * Scans distinct archetypes (not all entities).
   */
  queryEntitiesWithAny(mask: ComponentTypeId | number): Set<EntityId> {
    const m = typeof mask === 'number' ? mask : bit(mask);
    const result = new Set<EntityId>();
    for (const [archMask, entities] of this.entitiesByMask) {
      if ((archMask & m) !== 0) {
        for (const e of entities) result.add(e);
      }
    }
    return result;
  }

  /** Entities carrying NONE of the bits in `mask`. */
  queryEntitiesWithNone(mask: ComponentTypeId | number): Set<EntityId> {
    const m = typeof mask === 'number' ? mask : bit(mask);
    const result = new Set<EntityId>();
    for (const [archMask, entities] of this.entitiesByMask) {
      if ((archMask & m) === 0) {
        for (const e of entities) result.add(e);
      }
    }
    return result;
  }

  /** Clear all tracked entities and masks. */
  clear(): void {
    this.entityMask.clear();
    this.entitiesByMask.clear();
  }
}

export const archetypeBitmaskIndexer = new ArchetypeBitmaskIndexer();
