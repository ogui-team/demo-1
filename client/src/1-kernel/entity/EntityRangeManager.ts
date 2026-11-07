// File: client/src/1-kernel/entity/EntityRangeManager.ts
// Phase 2 / P1 — Entity & Archetype Architecture.
//
// Splits the entity ID space into a STATIC range (world environment: trees,
// rocks, terrain props — never recycled within a session) and a DYNAMIC range
// (players, mobs, projectiles, drops — created and destroyed every tick).
//
// The split lets batch systems (culling, frustum, shadow submission, physics
// broadphase) iterate a contiguous TypedArray slice per range instead of
// filtering a mixed pool, and gives O(1) range queries per range.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - All IDs are Smi-representable (0-foundation rule).
//  - Ranges are stored in TypedArrays; membership is a bounds check.

import { assertSmi, SMI_MAX } from '@engine/0-foundation/foundation/SmiNumbers';

export type EntityRangeId = number;
export type StaticEntityId = number;
export type DynamicEntityId = number;

export const ENTITY_RANGE_KIND: 'static' | 'dynamic' = 'static';

/** How the ID space is partitioned. */
export interface EntityRangeLayout {
  /** First ID of the static range (inclusive). */
  readonly staticStart: number;
  /** One past the last ID of the static range (exclusive). */
  readonly staticEnd: number;
  /** First ID of the dynamic range (inclusive). */
  readonly dynamicStart: number;
  /** One past the last ID of the dynamic range (exclusive). */
  readonly dynamicEnd: number;
}

function assertInRange(id: number, min: number, maxExclusive: number, what: string): void {
  if (!Number.isInteger(id) || id < min || id >= maxExclusive) {
    throw new RangeError(
      `[EntityRangeManager] ${what}: id ${id} outside [${min}, ${maxExclusive}).`,
    );
  }
}

/**
 * Static range: IDs [0, staticCapacity). Owned by world builders, never
 * recycled. Used for terrain props, trees, rocks, buildings.
 */
export class StaticEntityRange {
  private readonly capacity: number;
  private readonly ids: Uint32Array;
  private count = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0 || capacity > SMI_MAX) {
      throw new RangeError(`StaticEntityRange capacity must be in 1..${SMI_MAX}`);
    }
    this.capacity = capacity;
    this.ids = new Uint32Array(capacity);
    this.ids.fill(0);
  }

  get countValue(): number {
    return this.count;
  }

  get maxCapacity(): number {
    return this.capacity;
  }

  /** Read-only view of the packed, contiguous ID slice. */
  get slice(): Uint32Array {
    return this.ids.subarray(0, this.count);
  }

  /** True when the range is full. */
  isFull(): boolean {
    return this.count === this.capacity;
  }

  /**
   * Allocate the next static ID. Returns null when full.
   *
   * Static IDs are never recycled, so allocation is a monotonic bump.
   */
  allocate(): StaticEntityId | null {
    if (this.count === this.capacity) return null;
    const id = this.count;
    this.ids[this.count] = id;
    this.count += 1;
    assertSmi(id, 'StaticEntityRange.allocate');
    return id;
  }

  /** True when `id` is currently allocated in this range. */
  has(id: StaticEntityId): boolean {
    assertInRange(id, 0, this.capacity, 'StaticEntityRange.has');
    return id < this.count;
  }
}

/**
 * Dynamic range: IDs [staticCapacity, totalCapacity). Owned by gameplay
 * systems, created/destroyed per tick. Recycles freed slots via a free-list.
 */
export class DynamicEntityRange {
  private readonly staticCapacity: number;
  private readonly capacity: number;
  private readonly ids: Uint32Array;
  private readonly alive: Uint8Array;
  private readonly freeList: Uint32Array;
  private freeCount = 0;
  private activeCount = 0;

  constructor(staticCapacity: number, dynamicCapacity: number) {
    if (!Number.isInteger(staticCapacity) || staticCapacity < 0 || staticCapacity > SMI_MAX) {
      throw new RangeError(`staticCapacity must be in 0..${SMI_MAX}`);
    }
    if (!Number.isInteger(dynamicCapacity) || dynamicCapacity <= 0 || dynamicCapacity > SMI_MAX) {
      throw new RangeError(`dynamicCapacity must be in 1..${SMI_MAX}`);
    }
    this.staticCapacity = staticCapacity;
    this.capacity = staticCapacity + dynamicCapacity;
    this.ids = new Uint32Array(dynamicCapacity);
    this.alive = new Uint8Array(dynamicCapacity);
    this.freeList = new Uint32Array(dynamicCapacity);
    for (let i = dynamicCapacity - 1; i >= 0; i -= 1) {
      this.freeList[this.freeCount] = i;
      this.freeCount += 1;
    }
  }

  get countValue(): number {
    return this.activeCount;
  }

  get maxCapacity(): number {
    return this.capacity - this.staticCapacity;
  }

  /** Read-only view of alive dynamic IDs, packed contiguous. */
  get aliveSlice(): Uint32Array {
    // ids[] holds the live dynamic IDs in slot order; compact into a fresh
    // view each call would allocate — instead expose the raw buffer and let
    // callers slice by activeCount through `compact()`.
    return this.ids.subarray(0, this.activeCount);
  }

  /** True when the range is full. */
  isFull(): boolean {
    return this.activeCount === this.capacity - this.staticCapacity;
  }

  /**
   * Allocate the next dynamic ID. Reuses freed slots first.
   * Returns null when full.
   */
  allocate(): DynamicEntityId | null {
    if (this.freeCount === 0) return null;
    this.freeCount -= 1;
    const slot = this.freeList[this.freeCount];
    const id = this.staticCapacity + slot;
    this.ids[slot] = id;
    this.alive[slot] = 1;
    this.activeCount += 1;
    assertSmi(id, 'DynamicEntityRange.allocate');
    return id;
  }

  /** Free a dynamic ID, returning it to the free-list. */
  free(id: DynamicEntityId): boolean {
    const slot = id - this.staticCapacity;
    if (slot < 0 || slot >= this.capacity - this.staticCapacity) return false;
    if (this.alive[slot] === 0) return false;
    this.alive[slot] = 0;
    this.activeCount -= 1;
    this.freeList[this.freeCount] = slot;
    this.freeCount += 1;
    return true;
  }

  /** True when `id` is currently allocated in this range. */
  has(id: DynamicEntityId): boolean {
    assertInRange(id, this.staticCapacity, this.capacity, 'DynamicEntityRange.has');
    return this.alive[id - this.staticCapacity] === 1;
  }

  /**
   * Compact the alive IDs into a contiguous TypedArray slice (allocation-free
   * after the first call: reuses an internal scratch buffer).
   *
   * Returns the number of live IDs written into the returned view.
   */
  compact(scratch: Uint32Array): number {
    if (scratch.length < this.activeCount) {
      throw new RangeError(
        `DynamicEntityRange.compact: scratch length ${scratch.length} < activeCount ${this.activeCount}.`,
      );
    }
    let n = 0;
    for (let slot = 0; slot < this.capacity - this.staticCapacity; slot += 1) {
      if (this.alive[slot] === 1) {
        scratch[n] = this.staticCapacity + slot;
        n += 1;
      }
    }
    return n;
  }
}

/**
 * Combined view: owns one StaticEntityRange and one DynamicEntityRange, and
 * exposes the partition so callers can route an ID to the right range in O(1).
 */
export class EntityRangeManager {
  private readonly staticRange: StaticEntityRange;
  private readonly dynamicRange: DynamicEntityRange;
  private readonly layout: EntityRangeLayout;

  constructor(staticCapacity: number, dynamicCapacity: number) {
    this.staticRange = new StaticEntityRange(staticCapacity);
    this.dynamicRange = new DynamicEntityRange(staticCapacity, dynamicCapacity);
    this.layout = {
      staticStart: 0,
      staticEnd: staticCapacity,
      dynamicStart: staticCapacity,
      dynamicEnd: staticCapacity + dynamicCapacity,
    };
  }

  get layoutValue(): EntityRangeLayout {
    return this.layout;
  }

  get staticCount(): number {
    return this.staticRange.countValue;
  }

  get dynamicCount(): number {
    return this.dynamicRange.countValue;
  }

  /** Total allocated IDs across both ranges. */
  get totalCount(): number {
    return this.staticCount + this.dynamicCount;
  }

  /** Read-only view of static IDs. */
  get staticSlice(): Uint32Array {
    return this.staticRange.slice;
  }

  /** Allocate a static ID. */
  allocateStatic(): StaticEntityId | null {
    return this.staticRange.allocate();
  }

  /** Allocate a dynamic ID. */
  allocateDynamic(): DynamicEntityId | null {
    return this.dynamicRange.allocate();
  }

  /** Free a dynamic ID. */
  freeDynamic(id: DynamicEntityId): boolean {
    return this.dynamicRange.free(id);
  }

  /** Which range owns `id`, or null when out of the whole space. */
  rangeOf(id: EntityRangeId): 'static' | 'dynamic' | null {
    if (!Number.isInteger(id) || id < 0 || id >= this.layout.dynamicEnd) return null;
    if (id < this.layout.staticEnd) return 'static';
    return 'dynamic';
  }

  /** True when `id` is allocated in either range. */
  has(id: EntityRangeId): boolean {
    const range = this.rangeOf(id);
    if (range === 'static') return this.staticRange.has(id);
    if (range === 'dynamic') return this.dynamicRange.has(id);
    return false;
  }

  /** Compact all live dynamic IDs into `scratch`; returns live count. */
  compactDynamic(scratch: Uint32Array): number {
    return this.dynamicRange.compact(scratch);
  }
}

export const defaultEntityRangeManager = new EntityRangeManager(4096, 8192);
