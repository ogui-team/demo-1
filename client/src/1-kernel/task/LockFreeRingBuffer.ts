// File: client/src/1-kernel/task/LockFreeRingBuffer.ts
// Phase 4 — Deterministic Time & Task Scheduler Core.
//
// Lock-free Single-Producer / Single-Consumer (SPSC) ring buffer on a
// `Uint8Array`. Designed for allocation-free data transfers across threads
// (e.g. Web Worker terrain-chunk computations → main thread upload).
//
// Framing: every message is stored as [length: int32 LE][payload bytes],
// so the consumer knows exactly how many bytes to read. Wrap-around is
// handled internally via power-of-two capacity masking; the producer and
// consumer positions are monotonic counters masked by (capacity - 1).
//
// Design rules:
//  - Single producer, single consumer only. No locks, no atomics needed in
//    single-threaded JS; safe across workers when each side touches only its
//    own position.
//  - Allocation-free on the hot write path (writes into the pre-allocated
//    buffer). `read()` returns a fresh copy of the payload so the producer
//    can never corrupt a message the consumer is still reading.
//  - Non-blocking: `write` returns false when there is not enough contiguous
//    free space instead of throwing or spinning.
//  - Capacity must be a power of two (for the bitmask wrap). Minimum 64 bytes.

const HEADER_BYTES = 4; // int32 length prefix

function isPowerOfTwo(n: number): boolean {
  return (n & (n - 1)) === 0;
}

export interface LockFreeRingBufferStats {
  readonly capacityBytes: number;
  readonly availableReadBytes: number;
  readonly availableWriteBytes: number;
  readonly readPos: number;
  readonly writePos: number;
  readonly isEmpty: boolean;
  readonly isFull: boolean;
}

/**
 * SPSC lock-free ring buffer with length-prefixed framing.
 *
 * @param capacityBytes Buffer size in bytes. Must be a power of two >= 64.
 */
export class LockFreeRingBuffer {
  private readonly capacity: number;
  private readonly mask: number;
  private readonly buffer: Uint8Array;

  // Monotonic positions (not masked). The physical index is pos & mask.
  private writePos = 0;
  private readPos = 0;

  constructor(capacityBytes: number) {
    const cap = Math.trunc(capacityBytes);
    if (!isPowerOfTwo(cap) || cap < 64) {
      throw new RangeError(
        `LockFreeRingBuffer: capacity must be a power of two >= 64 (got ${cap})`,
      );
    }
    this.capacity = cap;
    this.mask = cap - 1;
    this.buffer = new Uint8Array(cap);
  }

  /** Buffer capacity in bytes. */
  get capacityBytes(): number {
    return this.capacity;
  }

  /** Bytes available to read (complete framed messages). */
  get availableReadBytes(): number {
    return this.writePos - this.readPos;
  }

  /** Bytes free for writing. */
  get availableWriteBytes(): number {
    return this.capacity - this.availableReadBytes;
  }

  /** Whether there is nothing to read. */
  get isEmpty(): boolean {
    return this.writePos === this.readPos;
  }

  /** Whether there is not enough room for even a 1-byte message. */
  get isFull(): boolean {
    return this.availableWriteBytes < HEADER_BYTES + 1;
  }

  /** Physical buffer index for a monotonic position. */
  private _index(pos: number): number {
    return pos & this.mask;
  }

  /**
   * Write a message into the buffer.
   *
   * Returns `true` on success, `false` when there is not enough free space
   * (non-blocking; caller may retry later or drop).
   *
   * The write is contiguous in the logical ring: if it wraps past the end of
   * the underlying `Uint8Array`, the bytes are stored in two physical
   * segments transparently.
   */
  write(data: Uint8Array): boolean {
    const len = data.byteLength;
    const total = HEADER_BYTES + len;
    if (total > this.availableWriteBytes) return false;
    if (len > this.capacity - HEADER_BYTES) return false; // single message larger than buffer

    // Write length prefix (may wrap).
    this._writeInt32At(this.writePos, len);
    // Write payload (may wrap).
    this._writeBytesAt(this.writePos + HEADER_BYTES, data);

    this.writePos += total;
    return true;
  }

  /**
   * Read the next message from the buffer.
   *
   * Returns a fresh `Uint8Array` copy of the payload, or `null` when empty.
   * The returned copy is independent of the buffer, so the producer may
   * overwrite the slot immediately after `read` returns.
   */
  read(): Uint8Array | null {
    if (this.isEmpty) return null;

    const len = this._readInt32At(this.readPos);
    if (len < 0 || len > this.availableReadBytes - HEADER_BYTES) {
      // Corrupt length (should not happen with a single well-behaved
      // producer). Skip the header to avoid stalling.
      this.readPos += HEADER_BYTES;
      return this.read();
    }

    const total = HEADER_BYTES + len;
    const out = new Uint8Array(len);
    this._readBytesAt(this.readPos + HEADER_BYTES, out);
    this.readPos += total;
    return out;
  }

  /** Peek at the next message length without consuming it. */
  peekLength(): number | null {
    if (this.isEmpty) return null;
    return this._readInt32At(this.readPos);
  }

  /** Drop the next message without reading it. Returns true when something was dropped. */
  drop(): boolean {
    if (this.isEmpty) return false;
    const len = this._readInt32At(this.readPos);
    const total = HEADER_BYTES + Math.max(0, len);
    this.readPos += total;
    return true;
  }

  /** Clear the buffer (discard all unread messages). */
  clear(): void {
    this.writePos = 0;
    this.readPos = 0;
  }

  /** Snapshot of current stats. */
  stats(): LockFreeRingBufferStats {
    return {
      capacityBytes: this.capacity,
      availableReadBytes: this.availableReadBytes,
      availableWriteBytes: this.availableWriteBytes,
      readPos: this.readPos,
      writePos: this.writePos,
      isEmpty: this.isEmpty,
      isFull: this.isFull,
    };
  }

  // ─── physical read/write with wrap ───────────────────────────────────

  private _writeInt32At(pos: number, value: number): void {
    const b = this.buffer;
    const v0 = value & 0xff;
    const v1 = (value >>> 8) & 0xff;
    const v2 = (value >>> 16) & 0xff;
    const v3 = (value >>> 24) & 0xff;
    const i0 = this._index(pos);
    const i1 = this._index(pos + 1);
    const i2 = this._index(pos + 2);
    const i3 = this._index(pos + 3);
    b[i0] = v0;
    b[i1] = v1;
    b[i2] = v2;
    b[i3] = v3;
  }

  private _readInt32At(pos: number): number {
    const b = this.buffer;
    const i0 = this._index(pos);
    const i1 = this._index(pos + 1);
    const i2 = this._index(pos + 2);
    const i3 = this._index(pos + 3);
    return b[i0] | (b[i1] << 8) | (b[i2] << 16) | (b[i3] << 24);
  }

  private _writeBytesAt(pos: number, data: Uint8Array): void {
    const n = data.byteLength;
    const start = this._index(pos);
    const end = start + n;
    if (end <= this.capacity) {
      this.buffer.set(data, start);
    } else {
      const first = this.capacity - start;
      this.buffer.set(data.subarray(0, first), start);
      this.buffer.set(data.subarray(first), 0);
    }
  }

  private _readBytesAt(pos: number, out: Uint8Array): void {
    const n = out.byteLength;
    const start = this._index(pos);
    const end = start + n;
    if (end <= this.capacity) {
      out.set(this.buffer.subarray(start, end));
    } else {
      const first = this.capacity - start;
      out.set(this.buffer.subarray(start, this.capacity), 0);
      out.set(this.buffer.subarray(0, n - first), first);
    }
  }
}

export const defaultLockFreeRingBuffer = new LockFreeRingBuffer(65536);
