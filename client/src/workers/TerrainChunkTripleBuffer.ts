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
}

export class TerrainChunkTripleBuffer {
  private readonly buffers: ChunkPayload[][];
  private readonly writeIndex = new Int32Array(1);
  private readonly head = new Int32Array(1);
  private readonly capacity: number;

  constructor(payloadCount: number, options: ChunkTripleBufferOptions = {}) {
    const count = options.bufferCount ?? 3;
    if (!Number.isInteger(payloadCount) || payloadCount <= 0) throw new Error('capacity must be positive');
    this.capacity = payloadCount;
    const empty = (): ChunkPayload => ({
      positions: new Float32Array(0),
      colors: new Float32Array(0),
      uvs: new Float32Array(0),
      indices: new Uint16Array(0),
    });
    this.buffers = [];
    for (let i = 0; i < count; i += 1) this.buffers.push([empty()]);
    Atomics.store(this.writeIndex, 0, 0);
    Atomics.store(this.head, 0, 0);
  }

  get bufferCount(): number {
    return this.buffers.length;
  }

  /**
   * Producer side: begin a write slot. Returns the slot index to fill, or -1 if
   * all slots are in flight (caller should back off rather than tear a chunk).
   */
  beginWrite(): number {
    let slot = Atomics.add(this.writeIndex, 0, 1) % this.bufferCount;
    // Never overwrite the buffer the reader holds.
    if (slot === Atomics.load(this.head, 0)) slot = (slot + 1) % this.bufferCount;
    if (this.buffers[slot] === undefined) return -1;
    return slot;
  }

  /** Producer side: publish a fully-built payload into an open slot. */
  write(slot: number, payload: ChunkPayload): void {
    const buf = this.buffers[slot];
    if (!buf) return;
    // Replace the slot's payload with the transferred one (ownership moved).
    buf[0] = payload;
    Atomics.store(this.head, 0, slot);
    Atomics.notify(this.head, 0);
  }

  /** Consumer side: the latest complete, stable payload (or null). */
  read(): ChunkPayload | null {
    const slot = Atomics.load(this.head, 0);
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
