// File: client/src/1-kernel/ecs/ComponentPoolManager.ts
// Phase 3 — ECS Component Pool Manager & High-Performance Archetype Core.
//
// Cache-friendly, contiguous-memory component pools using the sparse-set
// pattern on TypedArray-backed storage. Each component type owns a dense
// array of live entities plus parallel TypedArrays per field, so iterating
// all entities of one component type touches memory linearly — ideal for
// systems that transform Position, Velocity, CombatStats, RenderFlags, … in
// batches.
//
// Design rules:
//  - Data-driven only: pure TypedArrays + entity ids, no DOM / UI imports.
//  - Allocation-free on the hot paths (set/get/remove/forEach); only
//    `get()` copies values into a plain object.
//  - Sparse-set gives O(1) add/remove/has and O(n) linear iteration over
//    live entities with perfect cache locality.
//  - Entity ids are SMI integers; pools are capacity-bounded and grow on
//    demand.

import { assertSmi, SMI_MAX } from '@engine/0-foundation/foundation/SmiNumbers';

export type ComponentTypeId = number;
export type EntityId = number;

export interface ComponentField {
  readonly name: string;
  /** Storage type. 'f32'/'i32'/'u32' map to Float32Array/Int32Array/Uint32Array. */
  readonly type: 'f32' | 'i32' | 'u32';
}

function typedArrayFor(fieldType: ComponentField['type'], length: number): Float32Array | Int32Array | Uint32Array {
  switch (fieldType) {
    case 'f32': return new Float32Array(length);
    case 'i32': return new Int32Array(length);
    case 'u32': return new Uint32Array(length);
  }
}

// ─── Sparse set ─────────────────────────────────────────────────────────────

/**
 * Dense↔sparse mapping: `dense[count]` holds live entity ids; `sparse[entity]`
 * holds the index into `dense`, or -1 when absent. Both directions O(1).
 */
class SparseSet {
  private dense: Uint32Array;
  private sparse: Int32Array;
  private count = 0;

  constructor(capacity: number, maxEntityId: number) {
    this.dense = new Uint32Array(capacity);
    this.sparse = new Int32Array(maxEntityId + 1);
    this.sparse.fill(-1);
  }

  get size(): number {
    return this.count;
  }

  has(entityId: EntityId): boolean {
    const idx = this.sparse[entityId];
    return idx !== -1 && idx < this.count && this.dense[idx] === entityId;
  }

  getIndex(entityId: EntityId): number | undefined {
    const idx = this.sparse[entityId];
    if (idx === -1 || idx >= this.count || this.dense[idx] !== entityId) return undefined;
    return idx;
  }

  /** Add `entityId`. No-op when already present. */
  add(entityId: EntityId): void {
    if (this.has(entityId)) return;
    const idx = this.count;
    this.dense[idx] = entityId;
    this.sparse[entityId] = idx;
    this.count += 1;
  }

  /** Remove `entityId`. Returns true when something was removed. Swap-with-last
   * keeps `dense` packed without shifting (order not preserved). */
  remove(entityId: EntityId): boolean {
    const idx = this.getIndex(entityId);
    if (idx === undefined) return false;
    this.count -= 1;
    const last = this.dense[this.count];
    this.dense[idx] = last;
    this.sparse[last] = idx;
    this.sparse[entityId] = -1;
    return true;
  }

  /** Read-only view of live entity ids: `dense.subarray(0, count)`. */
  get denseSlice(): Uint32Array {
    return this.dense.subarray(0, this.count);
  }

  /** Iterate live entity ids. */
  forEach(cb: (entityId: EntityId) => void): void {
    const dense = this.dense;
    for (let i = 0; i < this.count; i += 1) cb(dense[i]);
  }

  /** Reset (keep capacity). */
  clear(): void {
    for (let i = 0; i < this.count; i += 1) {
      this.sparse[this.dense[i]] = -1;
    }
    this.count = 0;
  }

  grow(newCapacity: number, newMaxEntityId: number): void {
    const oldDense = this.dense;
    const oldSparse = this.sparse;
    this.dense = new Uint32Array(newCapacity);
    this.dense.set(oldDense.subarray(0, this.count));
    this.sparse = new Int32Array(newMaxEntityId + 1);
    this.sparse.fill(-1);
    for (let i = 0; i < this.count; i += 1) {
      this.sparse[oldDense[i]] = i;
    }
  }
}

// ─── Component pool ─────────────────────────────────────────────────────────

/**
 * One component type's storage: a sparse set (entity -> dense index) plus one
 * TypedArray per field, laid out contiguously and indexed by dense position.
 */
export class ComponentPool {
  readonly typeId: ComponentTypeId;
  readonly fields: ReadonlyArray<ComponentField>;
  private readonly sparse: SparseSet;
  private readonly storage: Map<string, Float32Array | Int32Array | Uint32Array>;
  private capacity: number;
  private maxEntityId: number;

  constructor(typeId: ComponentTypeId, fields: ComponentField[], capacity = 1024, maxEntityId = 4096) {
    this.typeId = typeId;
    this.fields = fields;
    this.capacity = capacity;
    this.maxEntityId = maxEntityId;
    this.sparse = new SparseSet(capacity, maxEntityId);
    this.storage = new Map();
    for (const field of fields) {
      this.storage.set(field.name, typedArrayFor(field.type, capacity));
    }
  }

  get size(): number {
    return this.sparse.size;
  }

  /** Read-only view of entities carrying this component. */
  get entities(): Uint32Array {
    return this.sparse.denseSlice;
  }

  private fieldArray(name: string): Float32Array | Int32Array | Uint32Array {
    const arr = this.storage.get(name);
    if (!arr) throw new Error(`ComponentPool: field '${name}' not registered on type ${this.typeId}.`);
    return arr;
  }

  private growIfNeeded(entityId: EntityId): void {
    if (entityId > this.maxEntityId) {
      this.sparse.grow(this.capacity, entityId);
      this.maxEntityId = entityId;
    }
    if (this.sparse.size >= this.capacity) {
      this.capacity *= 2;
      this.sparse.grow(this.capacity, this.maxEntityId);
      for (const field of this.fields) {
        const old = this.fieldArray(field.name);
        const neu = typedArrayFor(field.type, this.capacity);
        neu.set(old);
        this.storage.set(field.name, neu);
      }
    }
  }

  /** Set (or create) component values for `entityId`. Returns true on success. */
  set(entityId: EntityId, values: Partial<Record<string, number>>): boolean {
    assertSmi(entityId, 'ComponentPool.set entityId');
    this.growIfNeeded(entityId);
    const wasPresent = this.sparse.has(entityId);
    if (!wasPresent) this.sparse.add(entityId);
    const idx = this.sparse.getIndex(entityId)!;
    for (const field of this.fields) {
      const value = values[field.name];
      if (value === undefined) continue;
      const arr = this.fieldArray(field.name);
      if (field.type === 'f32') (arr as Float32Array)[idx] = value;
      else if (field.type === 'i32') (arr as Int32Array)[idx] = value | 0;
      else (arr as Uint32Array)[idx] = value >>> 0;
    }
    return true;
  }

  /** Get component values as a plain object, or undefined when absent. */
  get(entityId: EntityId): Record<string, number> | undefined {
    const idx = this.sparse.getIndex(entityId);
    if (idx === undefined) return undefined;
    const out: Record<string, number> = {};
    for (const field of this.fields) {
      const arr = this.fieldArray(field.name);
      out[field.name] = arr[idx];
    }
    return out;
  }

  /** Read component values into a supplied object (allocation-free read). */
  getInto(entityId: EntityId, out: Record<string, number>): boolean {
    const idx = this.sparse.getIndex(entityId);
    if (idx === undefined) return false;
    for (const field of this.fields) {
      out[field.name] = this.fieldArray(field.name)[idx];
    }
    return true;
  }

  has(entityId: EntityId): boolean {
    return this.sparse.has(entityId);
  }

  /** Remove `entityId` from this pool. Returns true when something was removed. */
  remove(entityId: EntityId): boolean {
    return this.sparse.remove(entityId);
  }

  /** Invoke `cb(entityId, values)` for every live entity (allocation-free). */
  forEach(cb: (entityId: EntityId, values: Record<string, number>) => void): void {
    const out: Record<string, number> = {};
    this.sparse.forEach((entityId) => {
      for (const field of this.fields) {
        out[field.name] = this.fieldArray(field.name)[this.sparse.getIndex(entityId)!];
      }
      cb(entityId, out);
    });
  }

  /** Remove `entityId` from this pool (used by lifecycle manager). */
  removeEntity(entityId: EntityId): void {
    this.sparse.remove(entityId);
  }

  clear(): void {
    this.sparse.clear();
  }
}

// ─── Manager ────────────────────────────────────────────────────────────────

/**
 * Owns all component pools. The ECS' single source of truth for
 * contiguous component storage.
 */
export class ComponentPoolManager {
  private readonly pools = new Map<ComponentTypeId, ComponentPool>();
  private defaultCapacity = 1024;
  private maxEntityId = 4096;

  /** Register a component type with its field layout. Returns the pool. */
  registerComponent(typeId: ComponentTypeId, fields: ComponentField[], capacity?: number): ComponentPool {
    if (this.pools.has(typeId)) {
      throw new Error(`ComponentPoolManager: type ${typeId} already registered.`);
    }
    const pool = new ComponentPool(typeId, fields, capacity ?? this.defaultCapacity, this.maxEntityId);
    this.pools.set(typeId, pool);
    return pool;
  }

  /** Get the pool for a type, or undefined. */
  getPool(typeId: ComponentTypeId): ComponentPool | undefined {
    return this.pools.get(typeId);
  }

  /** Convenience: set component on a pool (creates the pool lazily if pre-registered fields exist). */
  set<T extends Record<string, number>>(
    typeId: ComponentTypeId,
    entityId: EntityId,
    values: T,
  ): boolean {
    const pool = this.pools.get(typeId);
    if (!pool) return false;
    return pool.set(entityId, values);
  }

  get(typeId: ComponentTypeId, entityId: EntityId): Record<string, number> | undefined {
    const pool = this.pools.get(typeId);
    return pool ? pool.get(entityId) : undefined;
  }

  has(typeId: ComponentTypeId, entityId: EntityId): boolean {
    const pool = this.pools.get(typeId);
    return pool ? pool.has(entityId) : false;
  }

  remove(typeId: ComponentTypeId, entityId: EntityId): boolean {
    const pool = this.pools.get(typeId);
    return pool ? pool.remove(entityId) : false;
  }

  /** Read-only view of all entities carrying `typeId`. */
  entitiesWith(typeId: ComponentTypeId): Uint32Array {
    const pool = this.pools.get(typeId);
    return pool ? pool.entities : new Uint32Array(0);
  }

  /** Invoke `cb(entityId, values)` for every entity carrying `typeId`. */
  forEach(
    typeId: ComponentTypeId,
    cb: (entityId: EntityId, values: Record<string, number>) => void,
  ): boolean {
    const pool = this.pools.get(typeId);
    if (!pool) return false;
    pool.forEach(cb);
    return true;
  }

  /** Remove `entityId` from every pool (called by lifecycle manager on destroy). */
  removeEntityFromAllPools(entityId: EntityId): number {
    let removed = 0;
    for (const pool of this.pools.values()) {
      if (pool.remove(entityId)) removed += 1;
    }
    return removed;
  }

  /** Maximum entity id seen so far (for capacity planning). */
  get maxEntityIdValue(): number {
    return this.maxEntityId;
  }

  /** Set expected max entity id (call before bulk creation). */
  setMaxEntityId(maxEntityId: number): void {
    assertSmi(maxEntityId, 'ComponentPoolManager.setMaxEntityId');
    this.maxEntityId = maxEntityId;
    for (const pool of this.pools.values()) {
      // Pools grow lazily; just record the bound.
    }
  }

  clear(): void {
    for (const pool of this.pools.values()) pool.clear();
  }
}

export const componentPoolManager = new ComponentPoolManager();
