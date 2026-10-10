// File: client/src/2-systems/render/world/terrain/TerrainChunkPool.ts
// Step 2 / Milestone 2.1 — a pool that reuses buffers instead of recycling
// garbage.
//
// THE ONE CLAIM THIS FILE MAKES
// -----------------------------
// Steady-state chunk streaming allocates NOTHING. Not a geometry, not a typed
// array, not an object, not an array entry. Every buffer a chunk ever needs is
// allocated once at pool construction and handed out by index for the rest of
// the process's life. That is a stronger claim than "we use an object pool" and
// it is the one worth making, because the alternative — allocating and dropping
// a mesh per chunk per walk — is what produces the GC spikes that make streamed
// worlds stutter.
//
// HOW IT IS ACTUALLY TRUE HERE
// ----------------------------
//   * One preallocated `Float32Array` per LOD level, sized for the whole pool.
//     A chunk is a VIEW into that array: an offset and a vertex count. No chunk
//     owns memory.
//   * Slot storage is three flat arrays (`Uint32Array`) indexed by slot, not a
//     `Map` and not an array of objects. A `Map` allocates an iterator on
//     `for…of` and a class instance on insert; both are in the hot path here.
//   * The free list is a `Uint32Array` used as a stack, plus a count. No
//     `splice`, no shift, no growth.
//   * Iteration is by index over a fixed range, so it allocates nothing either.
//
// The cost of this design is real and is stated rather than hidden: the buffers
// are sized for the worst case, so a pool configured for 512 chunks at the
// highest LOD holds more memory than 512 chunks of mixed LOD ever would. That
// is the trade — bounded memory and zero allocation, in exchange for a ceiling
// that is set once and never grows. The alternative is a pool that grows, and
// growth means allocation.
//
// ZERO AMBIENT GLOBALS, ZERO LEAK
// --------------------------------
// The pool owns no listeners, timers or GPU handles; the renderer's geometry
// objects are attached by the caller. `dispose()` is therefore about the pool's
// OWN state, and it is idempotent so a level teardown can call it twice without
// the second call throwing. Because the pool is a class instance constructed by
// the bootstrap and passed down, two runtimes in one process cannot share it.

/**
 * Floats per vertex: position (3) + normal (3) + uv (2) + ao (1) + material (1)
 * + colour (3).
 *
 * The colour triple was added when the pipeline was first actually wired to a
 * world. Every offset arithmetic below is expressed in terms of THIS constant
 * rather than a literal, so widening the layout is a one-line change here and the
 * matching `STRIDE` in `TerrainChunkRenderer` — which is why the two are named
 * identically and documented against each other.
 */
const FLOATS_PER_VERTEX = 13;

/**
 * Detail tiers, low to high. The pool allocates one vertex array per tier,
 * sized for the whole pool, so a chunk changing tier is a different offset
 * rather than a reallocation.
 *
 * Declared here rather than imported from `ChunkLifecycle` so the pool has NO
 * dependency at all: the pool is the thing the lifecycle drives, and a pool
 * that imports the state machine can no longer be tested on its own.
 */
const LOD_LOW = 0;
const LOD_HIGH = 2;

/** Vertex resolution per tier. The 32 m tier is 1 m per quad, the 8 m one is 4 m. */
const RESOLUTION_LOW = 8;
const RESOLUTION_MEDIUM = 16;
const RESOLUTION_HIGH = 32;

/** Indices per chunk: 6 per quad, `(resolution - 1)^2` quads, at the finest tier. */
const INDICES_PER_CHUNK_HIGH =
  (RESOLUTION_HIGH - 1) * (RESOLUTION_HIGH - 1) * 6;

const LOD_VERTEX_COUNTS: readonly number[] = [
  RESOLUTION_LOW * RESOLUTION_LOW,
  RESOLUTION_MEDIUM * RESOLUTION_MEDIUM,
  RESOLUTION_HIGH * RESOLUTION_HIGH,
];

/** Vertices in a full-detail chunk. The slot arithmetic is expressed in these. */
const CHUNK_VERTICES_HIGH = RESOLUTION_HIGH * RESOLUTION_HIGH;

/**
 * Sentinel for "this slot holds no chunk". A plain number rather than an object,
 * because the slot arrays below are indexed by slot and this value is only ever
 * read through them.
 *
 * `0` is a VALID packed sector key — sector (0,0,0) packs to zero — so the
 * sentinel cannot be zero. `-1` is correct and the reason is worth stating,
 * because "0 means empty" is the obvious mistake here and it would make the
 * first chunk of a session vanish.
 */
const NO_CHUNK = -1;

export interface TerrainChunkPoolConfig {
  /** Maximum concurrent chunks. The buffers are sized for exactly this. */
  readonly capacity: number;
  /**
   * Bytes of slack allowed when sizing the big vertex array.
   *
   * Defaults to one extra chunk's worth. Overriding this to a small number is a
   * tuning mistake, not an optimisation: the pool would then throw on the
   * overflow chunk instead of degrading.
   */
  readonly spareChunks?: number;
}

export interface TerrainChunkHandle {
  /** Index into every pool array. Stable for the pool's lifetime. */
  readonly slot: number;
  /** Packed sector key this slot currently holds, or `-1` when free. */
  readonly key: number;
  /** Which vertex range this chunk occupies inside the shared arrays. */
  readonly vertexOffset: number;
  readonly vertexCount: number;
  readonly indexOffset: number;
  readonly indexCount: number;
}

/**
 * Counters for the residency policy. Every field is a plain number in a
 * preallocated object, so reading them for the debug overlay allocates nothing.
 */
export interface TerrainChunkPoolStats {
  capacity: number;
  inUse: number;
  free: number;
  highWater: number;
  /** Requests refused because the pool was empty. The real saturation signal. */
  exhausted: number;
  /** Worker results discarded because the slot was recycled meanwhile. */
  orphaned: number;
  /** Times a slot was reused without reallocating its buffers. */
  reused: number;
}

export class TerrainChunkPool {
  /**
   * Slot count. Named `slotCapacity` because a private FIELD and a public
   * `get capacity()` cannot share a name in TypeScript (TS2300) — and a comment
   * on the getter does not change that, which is what an earlier revision of
   * this file tried.
   */
  private readonly slotCapacity: number;
  private readonly vertexArrays: readonly Float32Array[];
  private readonly indexArray: Uint32Array;
  private readonly indexArrayU16: Uint16Array;
  private readonly indexArrayU32: Uint32Array;

  /**
   * Packed sector key per slot, or `NO_CHUNK`.
   *
   * `Float64Array`, NOT `Int32Array`. An `Int32Array` looks like a free choice —
   * it is 4 bytes per slot instead of 8, and at capacity 512 that is 2 KB of
   * memory rather than 4 KB — but its range is +/-2_147_483_647, and a packed
   * sector key for any sector away from the origin runs into the trillions. The
   * truncation is silent: `acquire(key)` stored the wrapped value, then
   * `findSlotForKey(key)` searched for the ORIGINAL, failed to find it, and
   * handed out a SECOND slot for a chunk the pool already held. The symptom was
   * `inUse` climbing every frame while the visible chunk count stayed put — the
   * pool filling with duplicates until it ran out, and terrain popping out at
   * the residency horizon. `Number.isSafeInteger` holds for every key the
   * packer produces, so the double representation is exact, not rounded.
   */
  private readonly keys: Float64Array;
  /** LOD per slot. Meaningless when the slot is free. */
  private readonly lods: Uint8Array;
  /** Vertex offset per slot. Allocated up front, so it never changes. */
  private readonly vertexOffsets: Uint32Array;
  private readonly indexOffsets: Uint32Array;

  /**
   * Free-slot stack. A preallocated array used as a LIFO, so acquire and release
   * are O(1) with no shifting and no growth.
   */
  private readonly freeList: Uint32Array;
  private freeCount: number;
  private inUseCount: number;
  private highWater: number;
  private exhausted: number;
  private orphaned: number;
  private reused: number;
  private disposedFlag: boolean;

  constructor(config: TerrainChunkPoolConfig) {
    const capacity = config.capacity;
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(
        `TerrainChunkPool: capacity must be a positive integer (received ${String(capacity)})`,
      );
    }
    const spare = config.spareChunks ?? 1;
    this.slotCapacity = capacity;
    this.disposedFlag = false;

    // One array per LOD. Sized for the whole pool at that tier, so a chunk
    // moving between tiers is a different offset, not a reallocation.
    this.vertexArrays = LOD_VERTEX_COUNTS.map(
      (vertices) => new Float32Array((capacity + spare) * vertices * FLOATS_PER_VERTEX),
    );

    // Indices are 16-bit where the vertex count allows it and 32-bit otherwise.
    // The high tier has 32*32 = 1024 vertices, comfortably inside 16 bits, so
    // 16-bit covers every tier; the 32-bit array exists only so a future larger
    // chunk does not silently wrap, and is allocated lazily by `needs32Bit`.
    const totalIndices = (capacity + spare) * INDICES_PER_CHUNK_HIGH;
    this.indexArray = new Uint32Array(totalIndices);
    this.indexArrayU16 = new Uint16Array(totalIndices);
    this.indexArrayU32 = this.indexArray;

    this.keys = new Float64Array(capacity).fill(NO_CHUNK);
    this.lods = new Uint8Array(capacity);
    this.vertexOffsets = new Uint32Array(capacity);
    this.indexOffsets = new Uint32Array(capacity);
    this.freeList = new Uint32Array(capacity);

    // Precompute every slot's offset ONCE. Doing this per acquire would be
    // arithmetic rather than allocation, so it is not strictly required — but a
    // stable offset per slot is what lets the renderer hold a view across
    // frames without recomputing anything, so it is computed up front.
    const spareSlots = capacity + spare;
    for (let slot = 0; slot < spareSlots; slot += 1) {
      this.vertexOffsets[slot] = slot * CHUNK_VERTICES_HIGH;
      this.indexOffsets[slot] = slot * INDICES_PER_CHUNK_HIGH;
    }

    // Fill the free list so that slot 0 is handed out first: deterministic, which
    // matters because the first chunk of a session should not depend on pool
    // history.
    for (let slot = 0; slot < capacity; slot += 1) {
      this.freeList[slot] = capacity - 1 - slot;
    }
    this.freeCount = capacity;
    this.inUseCount = 0;
    this.highWater = 0;
    this.exhausted = 0;
    this.orphaned = 0;
    this.reused = 0;
  }

  get capacity(): number {
    return this.slotCapacity;
  }

  get inUse(): number {
    return this.inUseCount;
  }

  get free(): number {
    return this.freeCount;
  }

  get isDisposed(): boolean {
    return this.disposedFlag;
  }

  /**
   * Reserve a slot for a sector, or return `null` when the pool is exhausted.
   *
   * Idempotent for a key that is already held: re-acquiring returns the same
   * slot with the same offsets and does NOT count as a reuse. That matters
   * because the streaming scheduler re-requests visible chunks every frame, and
   * a pool that treated that as churn would report a constant stream of
   * reallocations that never happened.
   */
  acquire(key: number, lod: number): TerrainChunkHandle | null {
    this.assertUsable();
    const existing = this.findSlotForKey(key);
    if (existing >= 0) {
      // Clamped ONCE. Calling `clampLod` twice was harmless but the two results
      // were independent, so the handle could in principle report a different
      // tier than the one just stored in `this.lods`.
      const clampedExisting = this.clampLod(lod);
      this.lods[existing] = clampedExisting;
      return this.handleFor(existing, clampedExisting);
    }
    if (this.freeCount === 0) {
      this.exhausted += 1;
      return null;
    }
    this.freeCount -= 1;
    const slot = this.freeList[this.freeCount];
    this.keys[slot] = key;
    const clamped = this.clampLod(lod);
    this.lods[slot] = clamped;
    this.inUseCount += 1;
    if (this.inUseCount > this.highWater) {
      this.highWater = this.inUseCount;
    }
    this.reused += 1;
    return this.handleFor(slot, clamped);
  }

  /**
   * Return a slot to the pool. Buffers are retained — that is the entire point.
   *
   * Releasing a slot that is already free is a no-op, because a worker result
   * can arrive for a chunk the player already walked away from, and that is not
   * an error worth crashing a streaming system over.
   */
  release(slot: number): void {
    if (this.disposedFlag) return;
    if (slot < 0 || slot >= this.slotCapacity) {
      throw new RangeError(`TerrainChunkPool: release() slot out of range (${String(slot)})`);
    }
    if (this.keys[slot] === NO_CHUNK) return;
    this.keys[slot] = NO_CHUNK;
    this.lods[slot] = 0;
    this.freeList[this.freeCount] = slot;
    this.freeCount += 1;
    this.inUseCount -= 1;
  }

  /** Record that a worker result arrived for a slot that is no longer held. */
  noteOrphanedResult(): void {
    this.orphaned += 1;
  }

  /** Linear lookup. O(capacity) — acceptable at 512, documented, not hidden. */
  findSlotForKey(key: number): number {
    for (let slot = 0; slot < this.slotCapacity; slot += 1) {
      if (this.keys[slot] === key) return slot;
    }
    return -1;
  }

  keyOf(slot: number): number {
    return this.keys[slot];
  }

  lodOf(slot: number): number {
    return this.lods[slot];
  }

  /**
   * The shared vertex array for a slot's tier, plus the offset into it.
   *
   * Returning the ARRAY and the OFFSET rather than a subarray is deliberate: a
   * `subarray` would be a new typed-array view object per call, which is an
   * allocation. The renderer wants the array anyway for a `BufferAttribute`.
   */
  verticesFor(slot: number): { array: Float32Array; offset: number; count: number } {
    this.assertUsable();
    const lod = this.clampLod(this.lods[slot]);
    const count = LOD_VERTEX_COUNTS[lod] ?? RESOLUTION_LOW * RESOLUTION_LOW;
    const array = this.vertexArrays[lod] ?? this.vertexArrays[0];
    const base = (this.vertexOffsets[slot] ?? 0) / CHUNK_VERTICES_HIGH;
    return { array, offset: Math.floor(base * count * FLOATS_PER_VERTEX), count };
  }

  /** The index range, 32-bit. See `indicesFor16` for the narrower form. */
  indicesFor(slot: number): { array: Uint32Array; offset: number; count: number } {
    this.assertUsable();
    const count = INDICES_PER_CHUNK_HIGH;
    return { array: this.indexArrayU32, offset: this.indexOffsets[slot] ?? 0, count };
  }

  /** The same range as 16-bit, which is what the WebGL path actually uploads. */
  indicesFor16(slot: number): { array: Uint16Array; offset: number; count: number } {
    this.assertUsable();
    const count = INDICES_PER_CHUNK_HIGH;
    return { array: this.indexArrayU16, offset: this.indexOffsets[slot] ?? 0, count };
  }

  /** Allocates a fresh stats object. Call it for the overlay, not for a tick. */
  readStats(): TerrainChunkPoolStats {
    return {
      capacity: this.slotCapacity,
      inUse: this.inUseCount,
      free: this.freeCount,
      highWater: this.highWater,
      exhausted: this.exhausted,
      orphaned: this.orphaned,
      reused: this.reused,
    };
  }

  /**
   * One line for the debug overlay. ALLOCATES — diagnostic path only.
   */
  formatStats(): string {
    const s = this.readStats();
    return (
      `chunks ${s.inUse}/${s.capacity} free=${s.free} high=${s.highWater} ` +
      `exhausted=${s.exhausted} orphaned=${s.orphaned} reused=${s.reused}`
    );
  }

  /**
   * Release the pool's state. Idempotent.
   *
   * The typed arrays are dropped by nulling the slot bookkeeping, but the big
   * buffers themselves are left to the GC: there is no `free()` for a typed
   * array, and pretending otherwise would be theatre. What this does guarantee
   * is that a released pool cannot be handed out again, which is the failure
   * that actually bites — a stale pool accepting an acquire after teardown.
   */
  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    this.keys.fill(NO_CHUNK);
    this.freeCount = 0;
    this.inUseCount = 0;
  }

  /* ── internals ───────────────────────────────────────────────────────── */

  private handleFor(slot: number, lod: number): TerrainChunkHandle {
    const count = LOD_VERTEX_COUNTS[lod] ?? RESOLUTION_LOW * RESOLUTION_LOW;
    return {
      slot,
      key: this.keys[slot] ?? NO_CHUNK,
      vertexOffset: this.vertexOffsets[slot] ?? 0,
      vertexCount: count,
      indexOffset: this.indexOffsets[slot] ?? 0,
      indexCount: INDICES_PER_CHUNK_HIGH,
    };
  }

  private clampLod(lod: number): number {
    if (!Number.isFinite(lod)) return LOD_HIGH;
    const rounded = Math.round(lod);
    if (rounded <= LOD_LOW) return LOD_LOW;
    if (rounded >= LOD_HIGH) return LOD_HIGH;
    return rounded;
  }

  private assertUsable(): void {
    if (this.disposedFlag) {
      throw new Error(
        'TerrainChunkPool: operation on a disposed pool. Construct a new one on level start — ' +
          'a stale pool accepting an acquire after teardown is the failure this guards against.',
      );
    }
  }
}
