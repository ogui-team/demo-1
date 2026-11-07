// File: client/src/1-kernel/ecs/EntityLifecycleManager.ts
// Phase 3 — ECS Component Pool Manager & High-Performance Archetype Core.
//
// Entity index generator with generational indices: each entity id packs an
// index and a generation into a single SMI (`id = index | generation << 20`).
// When an entity is destroyed and its index recycled, the generation bumps, so
// stale ids (dangling references) are detected and rejected by `isAlive`. A
// deferred destruction queue separates "mark dead" from "remove from pools",
// so systems can safely iterate entities during a tick without invalidation.
//
// Design rules:
//  - Data-driven only: numbers + callback, no DOM / UI imports.
//  - Deterministic: same create/destroy sequence → same ids & generations.
//  - 20-bit index (0..1,048,575) + 10-bit generation (0..1023) = 30-bit
//    SMI-safe id. No doubles, no floats.
//  - Destruction is deferred: `destroyEntity` marks the id stale immediately
//    (so `isAlive` returns false) and bumps the generation; indices are
//    recycled only when `processDeferredDestructions` runs at end of tick.
//    The queued id passed to `onDestroyed` is the id being removed, so
//    component pools can purge it by that id.

import { assertSmi } from '@engine/0-foundation/foundation/SmiNumbers';

export type EntityId = number;

// 20 bits index (0..1,048,575) + 10 bits generation (0..1023) = 30 bits total.
const INDEX_SHIFT = 20;
const INDEX_MASK = (1 << INDEX_SHIFT) - 1; // 0xFFFFF
const GENERATION_MASK = (1 << 10) - 1; // 0x3FF

function packId(index: number, generation: number): EntityId {
  return index | (generation << INDEX_SHIFT);
}

function indexOf(id: EntityId): number {
  return id & INDEX_MASK;
}

function generationOf(id: EntityId): number {
  return (id >> INDEX_SHIFT) & GENERATION_MASK;
}

// ─── Lifecycle manager ──────────────────────────────────────────────────────

export interface EntityLifecycleManagerOptions {
  /** Maximum number of simultaneously alive entities. Default 65536. */
  maxEntities?: number;
}

/**
 * Owns entity id generation, generational validity, and deferred destruction.
 *
 * The manager does NOT store component data; it owns the id space and notifies
 * a caller-provided `onDestroyed` callback when deferred entities are removed,
 * so the callback can purge them from component pools / archetype indexer.
 */
export class EntityLifecycleManager {
  private readonly capacity: number;
  private readonly generations: Uint32Array; // generation per index
  private readonly allocated: Uint8Array; // 1 when index is currently alive
  private readonly freeList: number[] = []; // recycled indices awaiting reuse
  private readonly destructionQueue: EntityId[] = []; // ids pending pool removal
  private nextIndex = 0;
  private aliveCount = 0;

  /** Id of the most recently created entity, or 0 when none. */
  private lastId: EntityId = 0;

  constructor(options: EntityLifecycleManagerOptions = {}) {
    this.capacity = options.maxEntities ?? 65536;
    if (!Number.isInteger(this.capacity) || this.capacity <= 0 || this.capacity > 1 << INDEX_SHIFT) {
      throw new RangeError(
        `EntityLifecycleManager: maxEntities must be in 1..${1 << INDEX_SHIFT}.`,
      );
    }
    this.generations = new Uint32Array(this.capacity);
    this.allocated = new Uint8Array(this.capacity);
  }

  /** Maximum number of simultaneously alive entities. */
  get maxEntities(): number {
    return this.capacity;
  }

  /** Number of currently alive entities. */
  get aliveCountValue(): number {
    return this.aliveCount;
  }

  /** Number of entities pending deferred destruction. */
  get pendingDestructionCount(): number {
    return this.destructionQueue.length;
  }

  /** Index component of an id. */
  static indexOf(id: EntityId): number {
    return indexOf(id);
  }

  /** Generation component of an id. */
  static generationOf(id: EntityId): number {
    return generationOf(id);
  }

  /** True when `id` refers to a currently alive entity. */
  isAlive(id: EntityId): boolean {
    assertSmi(id, 'EntityLifecycleManager.isAlive id');
    const index = indexOf(id);
    if (index >= this.capacity || !this.allocated[index]) return false;
    return this.generations[index] === generationOf(id);
  }

  /** Index portion of `id` (valid only when `isAlive(id)`). */
  getIndex(id: EntityId): number {
    return indexOf(id);
  }

  /** Generation portion of `id` (valid only when `isAlive(id)`). */
  getGeneration(id: EntityId): number {
    return generationOf(id);
  }

  /**
   * Create a new entity. Recycles a freed index when available, otherwise
   * allocates a fresh one. Returns the packed generational id.
   */
  createEntity(): EntityId {
    let index: number;
    if (this.freeList.length > 0) {
      index = this.freeList.pop()!;
    } else {
      if (this.nextIndex >= this.capacity) {
        throw new Error('EntityLifecycleManager: entity capacity exhausted.');
      }
      index = this.nextIndex++;
    }
    this.allocated[index] = 1;
    this.aliveCount += 1;
    const id = packId(index, this.generations[index]);
    this.lastId = id;
    return id;
  }

  /**
   * Mark `id` dead. Its generation bumps immediately (stale ids are rejected
   * by `isAlive`), and its index is queued for deferred pool removal via
   * `processDeferredDestructions`. Returns true when something was destroyed,
   * false when `id` was already dead or unknown.
   */
  destroyEntity(id: EntityId): boolean {
    assertSmi(id, 'EntityLifecycleManager.destroyEntity id');
    const index = indexOf(id);
    if (index >= this.capacity || !this.allocated[index]) return false;
    if (this.generations[index] !== generationOf(id)) return false; // already stale
    // Bump generation so every previously handed-out id becomes dangling.
    this.generations[index] = (this.generations[index] + 1) & GENERATION_MASK;
    this.aliveCount -= 1;
    this.destructionQueue.push(id);
    return true;
  }

  /**
   * Process the deferred destruction queue: invoke `onDestroyed(oldId)` for
   * each queued id (so the caller can remove it from component pools), then
   * recycle the indices. Returns the number processed.
   */
  processDeferredDestructions(onDestroyed: (entityId: EntityId) => void): number {
    let count = 0;
    for (const oldId of this.destructionQueue) {
      const index = indexOf(oldId);
      onDestroyed(oldId);
      this.freeList.push(index);
      this.allocated[index] = 0;
      count += 1;
    }
    this.destructionQueue.length = 0;
    return count;
  }

  /** Alias for destroyEntity. */
  retireEntity(id: EntityId): boolean {
    return this.destroyEntity(id);
  }

  /** Alias for createEntity. */
  spawnEntity(): EntityId {
    return this.createEntity();
  }

  /** Clear all entities (new session / level reset). Ids from before the clear
   * are permanently stale (generations keep advancing). */
  clear(): void {
    this.generations.fill(0);
    this.allocated.fill(0);
    this.freeList.length = 0;
    this.destructionQueue.length = 0;
    this.nextIndex = 0;
    this.aliveCount = 0;
    this.lastId = 0;
  }
}

export const entityLifecycleManager = new EntityLifecycleManager();
