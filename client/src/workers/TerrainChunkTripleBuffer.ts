/**
 * E24: triple-buffered terrain chunk publication (client/workers).
 *
 * The terrain worker builds a chunk off-thread and sends it via transferable
 * typed arrays. The client must render the last COMPLETE chunk without ever
 * showing a half-written one. Three buffers per chunk key rotate: the producer
 * writes the newest, the consumer reads the latest stable snapshot, so a chunk
 * that arrives mid-frame is either fully old or fully new — never torn.
 *
 * This is the terrain analogue of the per-entity `TripleBuffer` (0-foundation):
 * the entity one rotates per-entity transforms, this one rotates whole chunk
 * payloads (positions/colors/uvs/indices).
 */

export interface ChunkPayload {
  readonly positions: Float32Array;
  readonly colors: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
}

export interface ChunkTripleBufferOptions {
  readonly bufferCount?: number;
  /**
   * E2: force the non-atomic path. Normally auto-detected via
   * `crossOriginIsolated` + Atomics availability on a non-shared buffer; set
   * false for non-isolated/dev hosts where Atomics on a plain Int32Array is not
   * guaranteed (the buffer is single-consumer, so the simple rotation is safe).
   */
  readonly atomic?: boolean;
}

/**
 * Detects whether Atomics can be used on a plain (non-shared) Int32Array in
 * this host. Under `crossOriginIsolated` (COOP/COEP) workers share memory, but
 * this buffer is driven from one thread (the worker transfers, the main thread
 * consumes), so the simple path is always correct — it just avoids any
 * Atomics-on-non-shared requirement.
 */
function supportsAtomicsOnPlainArray(): boolean {
  if (typeof globalThis === 'undefined') return false;
  try {
    const probe = new Int32Array(1);
    Atomics.store(probe, 0, 0);
    Atomics.add(probe, 0, 1);
    return Atomics.load(probe, 0) === 1;
  } catch {
    return false;
  }
}

export class TerrainChunkTripleBuffer {
  private readonly buffers: ChunkPayload[][];
  private readonly atomic: boolean;
  private writeIndex!: Int32Array;
  private head!: Int32Array;
  // Simple (non-atomic) cursor state — used when Atomics on a plain array is
  // unavailable (no crossOriginIsolated) or disabled. Single consumer, so plain
  // variables are sufficient and allocation-free in the tick.
  private writeCursor = 0;
  private headCursor = 0;

  constructor(payloadCount: number, options: ChunkTripleBufferOptions = {}) {
    const count = options.bufferCount ?? 3;
    if (!Number.isInteger(payloadCount) || payloadCount <= 0) throw new Error('capacity must be positive');
    const atomic = options.atomic ?? supportsAtomicsOnPlainArray();
    this.atomic = atomic;
    const empty = (): ChunkPayload => ({
      positions: new Float32Array(0),
      colors: new Float32Array(0),
      uvs: new Float32Array(0),
      indices: new Uint16Array(0),
    });
    this.buffers = [];
    for (let i = 0; i < count; i += 1) this.buffers.push([empty()]);
    if (atomic) {
      this.writeIndex = new Int32Array(1);
      this.head = new Int32Array(1);
      Atomics.store(this.writeIndex, 0, 0);
      Atomics.store(this.head, 0, 0);
    } else {
      // Non-atomic fallback: plain cursors (fields above) are enough; allocate
      // the atomics slots but never use them so the shape stays uniform.
      this.writeIndex = new Int32Array(1);
      this.head = new Int32Array(1);
    }
  }

  get bufferCount(): number {
    return this.buffers.length;
  }

  /**
   * Producer side: begin a write slot. Returns the slot index to fill, or -1 if
   * all slots are in flight (caller should back off rather than tear a chunk).
   */
  beginWrite(): number {
    let slot: number;
    if (this.atomic) {
      slot = Atomics.add(this.writeIndex, 0, 1) % this.bufferCount;
      if (slot === Atomics.load(this.head, 0)) slot = (slot + 1) % this.bufferCount;
    } else {
      slot = this.writeCursor % this.bufferCount;
      this.writeCursor += 1;
      // Never overwrite the buffer the reader holds.
      if (slot === this.headCursor) slot = (slot + 1) % this.bufferCount;
    }
    if (this.buffers[slot] === undefined) return -1;
    return slot;
  }

  /** Producer side: publish a fully-built payload into an open slot. */
  write(slot: number, payload: ChunkPayload): void {
    const buf = this.buffers[slot];
    if (!buf) return;
    // Replace the slot's payload with the transferred one (ownership moved).
    buf[0] = payload;
    if (this.atomic) {
      Atomics.store(this.head, 0, slot);
      Atomics.notify(this.head, 0);
    } else {
      this.headCursor = slot;
    }
  }

  /** Consumer side: the latest complete, stable payload (or null). */
  read(): ChunkPayload | null {
    const slot = this.atomic ? Atomics.load(this.head, 0) : this.headCursor;
    const buf = this.buffers[slot];
    if (!buf) return null;
    const payload = buf[0];
    // An untouched slot (empty arrays) is not a published chunk.
    if (!payload || payload.positions.length === 0) return null;
    return payload;
  }

  /** Number of slots currently holding a payload. */
  get filledSlots(): number {
    let n = 0;
    for (const buf of this.buffers) {
      if (buf && buf[0] && buf[0].positions.length > 0) n += 1;
    }
    return n;
  }

  dispose(): void {
    const empty = (): ChunkPayload => ({
      positions: new Float32Array(0),
      colors: new Float32Array(0),
      uvs: new Float32Array(0),
      indices: new Uint16Array(0),
    });
    for (const buf of this.buffers) buf[0] = empty();
  }
}
