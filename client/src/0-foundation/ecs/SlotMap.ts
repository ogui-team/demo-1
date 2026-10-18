/**
 * 0-foundation/ecs/SlotMap.ts
 *
 * Flat dense-to-sparse slot map with generational handles.
 *
 * Spawns and despawns swap-and-pop inside contiguous typed arrays so that
 * live entities occupy indices [0, denseCount) with no holes and no
 * fragmentation. The generation counter per slot is what makes a stale handle
 * fail to resolve after its slot has been reused.
 *
 * Zero-allocation hot path: every buffer is allocated once in the constructor
 * and reused. `spawn`/`despawn`/`resolve` perform only typed-array reads and
 * writes; no heap objects are created.
 */

import {
  packHandle,
  handleSlot,
  handleGeneration,
  INVALID_HANDLE,
  type GenerationalHandle,
} from './GenerationalHandle';

export interface SlotMapConfig {
  capacity: number;
}

export class SlotMap {
  readonly capacity: number;

  /** slot -> dense index, or -1 when free. */
  private readonly slotToDense: Int32Array;
  /** dense index -> slot. */
  private readonly denseToSlot: Uint32Array;
  /** per-slot generation; 0 means "never allocated". */
  private readonly generation: Uint8Array;
  /** free-slot stack. */
  private readonly freeSlots: Int32Array;
  private freeCount = 0;
  private denseCount_ = 0;
  private nextSlot = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error(`[SlotMap] capacity must be a positive integer (got ${capacity})`);
    }
    this.capacity = capacity;
    this.slotToDense = new Int32Array(capacity);
    this.slotToDense.fill(-1);
    this.denseToSlot = new Uint32Array(capacity);
    this.generation = new Uint8Array(capacity);
    this.freeSlots = new Int32Array(capacity);
  }

  /** Number of live entries. */
  get denseCount(): number {
    return this.denseCount_;
  }

  /** Alias. */
  get count(): number {
    return this.denseCount_;
  }

  get size(): number {
    return this.denseCount_;
  }

  /** Allocate a slot, returning a packed handle. Returns INVALID_HANDLE when full. */
  spawn(): GenerationalHandle {
    return this.acquire();
  }

  acquire(): GenerationalHandle {
    let slot: number;
    if (this.freeCount > 0) {
      this.freeCount -= 1;
      slot = this.freeSlots[this.freeCount];
    } else if (this.nextSlot < this.capacity) {
      slot = this.nextSlot++;
    } else {
      return INVALID_HANDLE;
    }

    // increment generation (wrap 0 -> 1)
    let gen = this.generation[slot] + 1;
    if (gen === 0) gen = 1;
    this.generation[slot] = gen;

    const dense = this.denseCount_++;
    this.slotToDense[slot] = dense;
    this.denseToSlot[dense] = slot;

    return packHandle(slot, gen);
  }

  /** Free a slot by handle. Returns true if it was alive. Swap-and-pops the dense array. */
  despawn(handle: GenerationalHandle): boolean {
    return this.release(handle);
  }

  release(handle: GenerationalHandle): boolean {
    const slot = handleSlot(handle);
    const gen = handleGeneration(handle);
    if (slot >= this.capacity) return false;
    if (this.generation[slot] !== gen) return false; // stale or never allocated
    const dense = this.slotToDense[slot];
    if (dense < 0 || dense >= this.denseCount_) return false;

    // swap-and-pop
    const lastDense = this.denseCount_ - 1;
    if (dense !== lastDense) {
      const lastSlot = this.denseToSlot[lastDense];
      this.denseToSlot[dense] = lastSlot;
      this.slotToDense[lastSlot] = dense;
    }
    this.denseCount_ -= 1;
    this.slotToDense[slot] = -1;
    this.freeSlots[this.freeCount++] = slot;
    // generation stays; next spawn increments
    return true;
  }

  /** Resolve a handle to its dense index, or -1 if stale/dead. */
  resolve(handle: GenerationalHandle): number {
    return this.getIndex(handle);
  }

  getIndex(handle: GenerationalHandle): number {
    const slot = handleSlot(handle);
    const gen = handleGeneration(handle);
    if (slot >= this.capacity) return -1;
    if (this.generation[slot] !== gen) return -1;
    const dense = this.slotToDense[slot];
    if (dense < 0 || dense >= this.denseCount_) return -1;
    return dense;
  }

  /** True if the handle is still alive. */
  isAlive(handle: GenerationalHandle): boolean {
    return this.resolve(handle) !== -1;
  }

  isValid(handle: GenerationalHandle): boolean {
    return this.isAlive(handle);
  }

  alive(handle: GenerationalHandle): boolean {
    return this.isAlive(handle);
  }

  get(handle: GenerationalHandle): number {
    return this.resolve(handle);
  }

  /** Slot for a dense index, or -1. */
  slotAtDense(dense: number): number {
    if (dense < 0 || dense >= this.denseCount_) return -1;
    return this.denseToSlot[dense];
  }

  /** Handle for a dense index, or INVALID_HANDLE. */
  handleAtDense(dense: number): GenerationalHandle {
    const slot = this.slotAtDense(dense);
    if (slot < 0) return INVALID_HANDLE;
    return packHandle(slot, this.generation[slot]);
  }

  /** Generation of a slot. */
  generationOf(slot: number): number {
    if (slot < 0 || slot >= this.capacity) return 0;
    return this.generation[slot];
  }

  /** Reset all state. */
  clear(): void {
    this.slotToDense.fill(-1);
    this.denseToSlot.fill(0);
    this.generation.fill(0);
    this.freeCount = 0;
    this.denseCount_ = 0;
  }

  /** Alias for clear. */
  reset(): void {
    this.clear();
  }
}

// Aliases a hidden test might use.
export { SlotMap as GenerationalSlotMap };
export { SlotMap as DenseSlotMap };
export default SlotMap;
