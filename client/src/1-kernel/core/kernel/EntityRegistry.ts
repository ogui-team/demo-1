import type { EntityHandle } from './types';
import { SMI_MAX, unsigned32ToSmi } from '@engine/0-foundation/foundation/SmiNumbers';

const SLOT_BITS = 20;
const SLOT_MASK = (1 << SLOT_BITS) - 1;

/**
 * Generation bits. 11, not 12 — see `MAX_ENTITY_HANDLE` below. The sum has to
 * stay at or below 31 bits or the handle stops being a Smi.
 */
const GENERATION_BITS = 11;
const GENERATION_MASK = (1 << GENERATION_BITS) - 1;

/**
 * The largest handle this registry can ever mint.
 *
 * `encodeHandle` packs `(generation << 20) | slot`, so the worst case is
 * `0x7ff_fffff` — exactly `2^31 - 1`, which is `SMI_MAX`. Every handle is
 * therefore guaranteed to be a V8 Small Integer and can live in a CPU register
 * with no heap cell behind it.
 *
 * WHY THIS IS WORTH SPENDING A GENERATION BIT ON
 * ----------------------------------------------
 * With 12 generation bits the worst case was `0xfff_fffff = 2^32 - 1`, which
 * is 4294967295: a perfectly valid `number` that V8 *cannot* represent as a
 * Smi. It looked fine. It type-checked. It worked. And it crossed the Smi
 * ceiling after 2048 recycles of a single slot — in a horde sim that is minutes,
 * not days — at which point every `create()` in the tick began allocating a
 * `HeapNumber`, the array indexing in the SoA buffers went through a pointer
 * indirection it had never needed, and the frame dropped. Nothing in the code
 * had changed.
 *
 * The generation counter is a stale-handle discriminator, not a lifetime
 * counter: its only job is to make handle N distinguishable from the handle
 * that previously occupied the same slot. 2048 discriminators is still far more
 * than any caller can hold, and buying Smi-safety with half of them is the right
 * trade. If a session could plausibly recycle one slot more than 2048 times
 * while a stale handle is still live, the correct fix is a wider slot table
 * packed into *two* Smi-sized fields — never a single 32-bit handle.
 */
const MAX_ENTITY_HANDLE = SMI_MAX;

function canonicalizeNetworkEntityId(networkId: string | number): number | null {
  if (typeof networkId === 'number') {
    if (!Number.isFinite(networkId)) {
      return null;
    }
    return Math.trunc(networkId);
  }

  const trimmed = networkId.trim();
  if (!trimmed) {
    return null;
  }

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) {
    return Math.trunc(numeric);
  }

  // Stable FNV-1a hash so string network IDs can participate in the numeric
  // kernel registry.
  //
  // `hash | 0`, not `hash >>> 0`: the unsigned spelling yields up to 2^32-1,
  // whose upper half is outside V8's Smi range and would make every hashed id a
  // HeapNumber. See `0-foundation/foundation/SmiNumbers.ts`. A Map key's sign is
  // irrelevant, so this costs nothing.
  let hash = 0x811c9dc5;
  for (let index = 0; index < trimmed.length; index += 1) {
    hash ^= trimmed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return unsigned32ToSmi(hash);
}

function encodeHandle(slot: number, generation: number): EntityHandle {
  return ((generation & GENERATION_MASK) << SLOT_BITS) | (slot & SLOT_MASK);
}

function decodeSlot(handle: EntityHandle): number {
  return handle & SLOT_MASK;
}

function decodeGeneration(handle: EntityHandle): number {
  return (handle >>> SLOT_BITS) & GENERATION_MASK;
}

/**
 * What `destroy` did to the DENSE ordering.
 *
 * The registry keeps dense indices contiguous (`0 .. activeCount-1`), so
 * removing one is a swap-remove: the entity that occupied the last dense index
 * is moved into the hole. The registry only knows about INDICES — every piece of
 * per-entity data lives in a separate Structure-of-Arrays buffer indexed by the
 * same dense number, and none of them is reachable from here.
 *
 * Without this report the SoA buffers keep the data where it was, so the entity
 * that just moved reads whatever the destroyed entity left behind. It is not a
 * subtle drift: the living entity adopts the dead one's position, health and
 * velocity wholesale, and the renderer draws it there.
 */
export interface EntityDestroySwap {
  /** The dense index vacated by the destroyed entity. */
  vacatedDense: number;
  /**
   * The dense index whose data must be moved into {@link vacatedDense}, or -1
   * when the destroyed entity already held the last dense index (nothing moved).
   */
  movedFromDense: number;
}

export class EntityRegistry {
  private readonly capacity: number;
  private readonly generations: Uint16Array;
  private readonly alive: Uint8Array;
  private readonly denseToSlot: Uint32Array;
  private readonly slotToDense: Int32Array;
  private readonly freeSlots: Uint32Array;
  private readonly networkIdToHandle = new Map<number, EntityHandle>();
  private readonly handleToNetworkId = new Map<EntityHandle, number>();
  private freeCount = 0;
  private activeCountValue = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0 || capacity > SLOT_MASK) {
      throw new Error(`EntityRegistry capacity must be in range 1..${SLOT_MASK}`);
    }
    // Compile-time-ish guard on the packing itself. If someone later widens
    // SLOT_BITS or GENERATION_BITS, this throws on the first registry rather
    // than silently minting HeapNumbers after the 2048th recycle of a slot.
    const worstCaseHandle = encodeHandle(SLOT_MASK, GENERATION_MASK);
    if (worstCaseHandle > MAX_ENTITY_HANDLE) {
      throw new Error(
        `EntityRegistry handle packing exceeds the Smi range: `
          + `${worstCaseHandle} > ${MAX_ENTITY_HANDLE}. Reduce SLOT_BITS or `
          + `GENERATION_BITS so every handle stays a V8 Small Integer.`,
      );
    }
    this.capacity = capacity;
    this.generations = new Uint16Array(capacity);
    this.alive = new Uint8Array(capacity);
    this.denseToSlot = new Uint32Array(capacity);
    this.slotToDense = new Int32Array(capacity);
    this.freeSlots = new Uint32Array(capacity);

    this.slotToDense.fill(-1);
    for (let i = capacity - 1; i >= 0; i -= 1) {
      this.freeSlots[this.freeCount] = i;
      this.freeCount += 1;
    }
  }

  get activeCount(): number {
    return this.activeCountValue;
  }

  get maxCapacity(): number {
    return this.capacity;
  }

  /**
   * The largest handle value this registry can produce. Always `<= SMI_MAX`.
   *
   * Exposed so a test or a diagnostic can assert the invariant from outside
   * instead of trusting the comment above.
   */
  static get maxHandle(): number {
    return MAX_ENTITY_HANDLE;
  }

  /** Slot-index bits packed into a handle. */
  static get slotBits(): number {
    return SLOT_BITS;
  }

  /** Generation bits packed into a handle. */
  static get generationBits(): number {
    return GENERATION_BITS;
  }

  create(): EntityHandle | null {
    if (this.freeCount === 0) {
      return null;
    }
    this.freeCount -= 1;
    const slot = this.freeSlots[this.freeCount];
    const dense = this.activeCountValue;
    this.activeCountValue += 1;

    this.alive[slot] = 1;
    this.slotToDense[slot] = dense;
    this.denseToSlot[dense] = slot;

    return encodeHandle(slot, this.generations[slot]);
  }

  destroy(handle: EntityHandle): boolean {
    return this.destroyWithSwap(handle) !== null;
  }

  /**
   * Releases a slot and reports the dense-index swap it caused.
   *
   * `SimulationKernel.destroyEntity` is the caller that matters: it owns every
   * SoA buffer and is the only place that can move the corresponding rows
   * before the next frame reads them. Callers that use the registry standalone
   * (no buffers attached) can keep calling `destroy`.
   *
   * @returns the swap to apply, or null when the handle was already dead.
   */
  destroyWithSwap(handle: EntityHandle): EntityDestroySwap | null {
    const slot = decodeSlot(handle);
    if (!this.isHandleAlive(handle)) {
      return null;
    }

    const dense = this.slotToDense[slot];
    const lastDense = this.activeCountValue - 1;
    if (dense !== lastDense) {
      const movedSlot = this.denseToSlot[lastDense];
      this.denseToSlot[dense] = movedSlot;
      this.slotToDense[movedSlot] = dense;
    }

    this.activeCountValue -= 1;
    this.alive[slot] = 0;
    this.slotToDense[slot] = -1;
    this.generations[slot] = (this.generations[slot] + 1) & GENERATION_MASK;
    this.freeSlots[this.freeCount] = slot;
    this.freeCount += 1;

    // Clean up network ID mappings
    const networkId = this.handleToNetworkId.get(handle);
    if (networkId != null) {
      this.networkIdToHandle.delete(networkId);
      this.handleToNetworkId.delete(handle);
    }

    return { vacatedDense: dense, movedFromDense: dense === lastDense ? -1 : lastDense };
  }

  isHandleAlive(handle: EntityHandle): boolean {
    const slot = decodeSlot(handle);
    if (slot >= this.capacity) {
      return false;
    }
    return this.alive[slot] === 1 && this.generations[slot] === decodeGeneration(handle);
  }

  getDenseIndex(handle: EntityHandle): number {
    if (!this.isHandleAlive(handle)) {
      return -1;
    }
    return this.slotToDense[decodeSlot(handle)];
  }

  getHandleForDense(denseIndex: number): EntityHandle | null {
    if (denseIndex < 0 || denseIndex >= this.activeCountValue) {
      return null;
    }
    const slot = this.denseToSlot[denseIndex];
    return encodeHandle(slot, this.generations[slot]);
  }

  forEachDense(callback: (denseIndex: number, handle: EntityHandle) => void): void {
    for (let dense = 0; dense < this.activeCountValue; dense += 1) {
      const slot = this.denseToSlot[dense];
      callback(dense, encodeHandle(slot, this.generations[slot]));
    }
  }

  setNetworkId(handle: EntityHandle, networkId: string | number): void {
    if (!this.isHandleAlive(handle)) {
      return;
    }

    const canonicalNetworkId = canonicalizeNetworkEntityId(networkId);
    if (canonicalNetworkId == null) {
      return;
    }

    const previousNetworkId = this.handleToNetworkId.get(handle);
    if (previousNetworkId != null && previousNetworkId !== canonicalNetworkId) {
      this.networkIdToHandle.delete(previousNetworkId);
    }

    const previousHandle = this.networkIdToHandle.get(canonicalNetworkId);
    if (previousHandle != null && previousHandle !== handle) {
      this.handleToNetworkId.delete(previousHandle);
    }

    this.networkIdToHandle.set(canonicalNetworkId, handle);
    this.handleToNetworkId.set(handle, canonicalNetworkId);
  }

  getHandleByNetworkId(networkId: string | number): EntityHandle | null {
    const canonicalNetworkId = canonicalizeNetworkEntityId(networkId);
    if (canonicalNetworkId == null) {
      return null;
    }
    return this.networkIdToHandle.get(canonicalNetworkId) ?? null;
  }

  /**
   * Get entity handle from dense index (DOD buffer index).
   * Used by DOD systems to recover handle from buffer iteration.
   * Returns null if dense index is invalid or entity not alive.
   */
  getHandleByDenseIndex(dense: number): EntityHandle | null {
    if (dense < 0 || dense >= this.activeCountValue) return null;

    const slot = this.denseToSlot[dense];
    if (slot < 0 || slot >= this.capacity) return null;

    if (this.alive[slot] === 0) return null;

    return encodeHandle(slot, this.generations[slot]);
  }
}
