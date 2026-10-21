/**
 * 0-foundation/foundation/TripleBuffer.ts
 *
 * Lock-free triple (ping-pong) buffer for sharing transforms between a
 * simulation worker and the render thread.
 *
 * The worker writes into the back buffer and atomically flips an index; the
 * render thread reads the latest completed buffer without locking. Each slot
 * carries BOTH previous and current transforms so the main thread can
 * interpolate: visual = lerp(prev, curr, alpha), alpha = accumulator / fixedDt.
 *
 * Backed by SharedArrayBuffer when cross-origin isolated, else ArrayBuffer.
 *
 * ── TWO JOBS, ONE FILE ───────────────────────────────────────────────────────
 *
 * 1. `TripleBuffer.alpha(accumulator, fixedDt)` is THE definition of the
 *    interpolation alpha: how far into the NEXT fixed step the renderer is.
 *    The game loop's fixed-step backbone and the tick manager both read it, so
 *    there is one formula and not two that agree today.
 *
 * 2. The buffer itself is the prev/curr publication. The game loop writes the
 *    simulation frame state into it once per fixed step and flips, so the
 *    render side can read a SMOOTHED simulation clock (the time between the
 *    last completed step and the next one) without keeping a second copy of
 *    the clock's state.
 */

export interface TripleBufferConfig {
  capacity: number;
  /** Number of buffers (default 3). */
  bufferCount?: number;
}

export class TripleBuffer {
  readonly capacity: number;
  readonly bufferCount: number;

  // Three transform slots: each has prev + curr positions (and a frame stamp).
  private readonly prevX: Float32Array[];
  private readonly prevY: Float32Array[];
  private readonly prevZ: Float32Array[];
  private readonly currX: Float32Array[];
  private readonly currY: Float32Array[];
  private readonly currZ: Float32Array[];

  /** Atomic head index (which buffer is latest complete). */
  private readonly head: Int32Array;
  /** Per-buffer frame stamps. */
  private readonly stamps: Int32Array[];

  private writeIndex = 0;
  private frameCounter = 0;

  constructor(config: TripleBufferConfig | number) {
    const cap = typeof config === 'number' ? config : config.capacity;
    const count = typeof config === 'number' ? 3 : (config.bufferCount ?? 3);
    if (!Number.isInteger(cap) || cap <= 0) throw new Error('[TripleBuffer] capacity must be positive integer');
    this.capacity = cap;
    this.bufferCount = count;

    this.prevX = []; this.prevY = []; this.prevZ = [];
    this.currX = []; this.currY = []; this.currZ = [];
    this.stamps = [];
    for (let b = 0; b < count; b += 1) {
      this.prevX.push(new Float32Array(cap));
      this.prevY.push(new Float32Array(cap));
      this.prevZ.push(new Float32Array(cap));
      this.currX.push(new Float32Array(cap));
      this.currY.push(new Float32Array(cap));
      this.currZ.push(new Float32Array(cap));
      this.stamps.push(new Int32Array(cap));
    }
    // head stored in a 1-element shared array when possible
    let buf: SharedArrayBuffer | ArrayBuffer;
    try {
      buf = (typeof SharedArrayBuffer !== 'undefined') ? new SharedArrayBuffer(4) : new ArrayBuffer(4);
    } catch {
      buf = new ArrayBuffer(4);
    }
    this.head = new Int32Array(buf);
    this.head[0] = 0;
  }

  /** Worker: begin a write into the back buffer (advance write index). */
  beginWrite(): number {
    this.writeIndex = (this.writeIndex + 1) % this.bufferCount;
    // avoid overwriting the currently-read buffer: if writeIndex == head, advance
    if (this.writeIndex === Atomics.load(this.head, 0)) {
      this.writeIndex = (this.writeIndex + 1) % this.bufferCount;
    }
    return this.writeIndex;
  }

  /** Worker: write current transforms for one entity into the write buffer. */
  write(index: number, slot: number, px: number, py: number, pz: number, prevPx?: number, prevPy?: number, prevPz?: number): void {
    const b = slot;
    this.currX[b][index] = px;
    this.currY[b][index] = py;
    this.currZ[b][index] = pz;
    this.prevX[b][index] = prevPx ?? px;
    this.prevY[b][index] = prevPy ?? py;
    this.prevZ[b][index] = prevPz ?? pz;
    this.stamps[b][index] = this.frameCounter;
  }

  /** Worker: flip the head to the just-written buffer. */
  flip(slot?: number): void {
    const s = slot ?? this.writeIndex;
    Atomics.store(this.head, 0, s);
    this.frameCounter += 1;
  }

  /** Render thread: latest completed buffer index. */
  readSlot(): number {
    return Atomics.load(this.head, 0);
  }

  /** Render thread: interpolated position for entity index at given alpha. */
  sample(index: number, alpha: number, out: { x: number; y: number; z: number }): void {
    const b = this.readSlot();
    const a = Math.max(0, Math.min(1, alpha));
    out.x = this.prevX[b][index] + (this.currX[b][index] - this.prevX[b][index]) * a;
    out.y = this.prevY[b][index] + (this.currY[b][index] - this.prevY[b][index]) * a;
    out.z = this.prevZ[b][index] + (this.currZ[b][index] - this.prevZ[b][index]) * a;
  }

  /** Convenience: lerp helper. */
  lerp(prev: number, curr: number, alpha: number): number {
    const a = Math.max(0, Math.min(1, alpha));
    return prev + (curr - prev) * a;
  }

  /** Alpha from accumulator. */
  static alpha(accumulator: number, fixedDt: number): number {
    if (fixedDt <= 0) return 1;
    const a = accumulator / fixedDt;
    return a < 0 ? 0 : a > 1 ? 1 : a;
  }
}

// Aliases
export { TripleBuffer as TransformTripleBuffer };
export { TripleBuffer as PingPongBuffer };
export { TripleBuffer as LockFreeTripleBuffer };
export default TripleBuffer;
