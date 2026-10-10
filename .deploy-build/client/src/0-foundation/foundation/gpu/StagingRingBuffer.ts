/**
 * 0-foundation/foundation/gpu/StagingRingBuffer.ts
 *
 * Triple-buffered, zero-copy GPU upload ring.
 *
 * THE STALL THIS EXISTS TO PREVENT
 * --------------------------------
 * The obvious way to get per-frame data to the GPU is:
 *
 *     queue.writeBuffer(vertexBuffer, 0, cpuTypedArray);
 *     // ... render ...
 *
 * and it is correct, and it is the reason frame times have a fat tail. A
 * `writeBuffer` from the render thread has to be ordered against work the GPU
 * has already been given, and the browser's implementation is entitled to block
 * until that ordering is settled. When the GPU is behind — which is exactly
 * when you are trying to catch up — the CPU stops. The pipeline drains in the
 * wrong direction: instead of the CPU racing ahead to queue frames, the GPU
 * holds the CPU still, and the frame budget is spent on a copy that a different
 * thread could have been doing in parallel.
 *
 * THE ACTUAL SHAPE OF THE PROBLEM
 * -------------------------------
 * A GPU buffer can be written directly. It cannot, however, be *read* by the
 * CPU while the GPU is reading it, and it cannot be written by the CPU while
 * the GPU might read it. So a single buffer forces one of two bad patterns:
 * double-buffering the destination (two copies of everything, and you still
 * stall when the GPU is two frames behind), or stalling to hand the CPU the
 * bytes back.
 *
 * WHAT THIS DOES INSTEAD
 * ----------------------
 * N independent staging buffers, used in rotation, with `mapAsync` issued a
 * frame or two *ahead* of the frame that will need it:
 *
 *     frame N     GPU is drawing from slot 0
 *     frame N+1   GPU is DMA-ing from slot 1
 *     frame N+2   CPU is writing into slot 2, no fence outstanding
 *
 * Three slots is the minimum that decouples the two sides: with two, the CPU
 * cannot write frame N+2 until the GPU has finished frame N, so the pipeline
 * depth is one and the stall comes back. Three gives each side a full frame of
 * slack on the other.
 *
 * `mapAsync` IS THE WHOLE TRICK, and its name is the warning
 * ---------------------------------------------------------
 * Mapping is asynchronous by specification, and it resolves only once the queue
 * has drained past the buffer. Calling it during the render tick means waiting
 * on a promise whose resolution depends on the GPU finishing — which is a
 * stall, spelled differently. Calling it *early*, for a buffer nobody will read
 * for another frame, means the resolution has already happened by the time the
 * buffer is wanted. Same API, opposite behaviour, entirely determined by when
 * you ask.
 *
 * This class therefore separates the two phases: {@link StagingRingBuffer.reserve}
 * marks a slot and returns a handle to its writable range, and the *map* for
 * that slot was started by {@link StagingRingBuffer.prefetch} on an earlier
 * frame. A slot is never returned for writing unless its map has already
 * resolved, and a slot is never reused until its fence says the GPU is done
 * with it. Both are enforced by state, not by convention — see
 * {@link StagingSlotState}.
 *
 * THE RENDERER IS NOT PART OF THIS
 * -------------------------------
 * `StagingDeviceLike` is the four WebGPU methods this needs, and nothing else.
 * Three structural interfaces stand between this module and the GPU: no
 * `GPUDevice` type appears anywhere, so the whole thing is unit-testable
 * against a deterministic in-memory device (see
 * `test/core/gpu/StagingRingBuffer.test.ts`) and the WebGPU adapter is a
 * separate file that can be wrong without taking the policy with it.
 */

/**
 * The minimum number of slots that actually decouples CPU and GPU.
 *
 * Two slots leave no slack: the CPU must wait for the GPU before it can produce
 * frame N+2, which reintroduces the original stall at a different point.
 *
 * THE ACTUAL INVARIANT, since "three" is only the answer for one fence latency
 * ---------------------------------------------------------------------------
 * Prefetch depth `D` and fence latency `L` together need `S >= L + D + 1` slots.
 * The lookahead at frame `N` targets the slot that frame `N + D` will use, which
 * last held frame `N + D - S`; that frame is retired at iteration
 * `N + D - S + L`. For the prefetch to find a free slot we need
 * `N + D - S + L <= N`, i.e. `S >= L + D + 1`.
 *
 * With `D = 1` and `L = 1` that is `S >= 3` — the configuration below, and the
 * shape the class documents. A caller whose fence resolves two frames late
 * (a deeper queue, or a `onSubmittedWorkDone` that waits a full frame) needs
 * `S >= 4`, and should pass it. Guessing wrong here does not degrade: the next
 * `prefetch` for a busy slot rejects, which is why that path is loud.
 */
export const MIN_STAGING_SLOTS = 3;

export type StagingSlotState =
  /** Map requested, promise unresolved. Not touchable. */
  | 'mapping'
  /** Mapped and writable by the CPU. */
  | 'writable'
  /** Unmapped and submitted; the GPU owns it until the fence resolves. */
  | 'in-flight'
  /** Unmapped, unsubmitted, map not requested. Idle. */
  | 'idle';

/**
 * The slice of `GPUBuffer` this module uses.
 *
 * Declared structurally, on purpose: the project pins `three@0.152`, which is
 * WebGL2 and predates `@webgpu/types`. Depending on WebGPU ambient types would
 * mean either adding a dependency or sprinkling `any` through the policy code.
 * One narrow interface here keeps the `any` in a single adapter file.
 */
export interface StagingBufferLike {
  readonly size: number;
  /** `'unmapped' | 'pending' | 'mapped'`. */
  readonly mapState: string;
  mapAsync(mode: number, offset: number, size: number): Promise<void>;
  getMappedRange(offset: number, size: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

/** The slice of `GPUQueue` this module uses. */
export interface StagingQueueLike {
  writeBuffer(
    buffer: StagingBufferLike,
    bufferOffset: number,
    data: ArrayBuffer | ArrayBufferView,
    dataOffset?: number,
    size?: number,
  ): void;
}

/** The slice of `GPUDevice` this module uses. */
export interface StagingDeviceLike {
  createBuffer(descriptor: { label: string; size: number; usage: number }): StagingBufferLike;
  destroy?(buffer: StagingBufferLike): void;
  readonly queue: StagingQueueLike;
}

/**
 * WebGPU `GPUBufferUsage` bits, restated.
 *
 * Restated rather than imported so the policy code carries no dependency on a
 * WebGPU type package. Values are fixed by the spec and cannot drift.
 */
export const GpuBufferUsage = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
} as const;

/**
 * Usage for a staging buffer.
 *
 * `MAP_WRITE` because the CPU fills it; `COPY_SRC` because the command encoder
 * copies out of it. `MAP_READ` is deliberately absent: reading a staging buffer
 * back is a debugging tool, and leaving it off means a mistaken read fails at
 * validation instead of silently costing a full GPU round trip on the frame
 * path.
 */
export const STAGING_BUFFER_USAGE =
  GpuBufferUsage.MAP_WRITE | GpuBufferUsage.COPY_SRC;

/** One slot's lifecycle. */
interface Slot {
  readonly index: number;
  readonly buffer: StagingBufferLike;
  state: StagingSlotState;
  /** Frame index whose data this slot currently holds, or -1. */
  frameIndex: number;
  /** Resolver for the outstanding `mapAsync` promise, or null. */
  mapPending: Promise<void> | null;
  /** True while the GPU may still be reading this slot. */
  fenced: boolean;
}

/** A reserved slot plus the typed views over its writable range. */
export interface StagingReservation {
  readonly slotIndex: number;
  /** The frame this reservation is for. */
  readonly frameIndex: number;
  /** Bytes addressable by the caller. */
  readonly byteLength: number;
  /** `Uint8Array` over the mapped range. */
  readonly bytes: Uint8Array;
  /** `Float32Array` over the mapped range, when the byte length allows it. */
  readonly floats: Float32Array | null;
  /** `Uint32Array` over the mapped range, when the byte length allows it. */
  readonly words: Uint32Array | null;
}

export interface StagingRingBufferOptions {
  /** Bytes per slot. All slots are the same size — see the class docs. */
  readonly byteLength: number;
  /** Slot count. Clamped up to {@link MIN_STAGING_SLOTS}. */
  readonly slots?: number;
  /** Label prefix for created buffers; shows up in GPU captures. */
  readonly label?: string;
}

/** Thrown when the ring cannot satisfy a request without a stall. */
export class StagingRingExhaustedError extends Error {
  readonly slotStates: readonly StagingSlotState[];

  constructor(slotStates: readonly StagingSlotState[]) {
    super(
      `[StagingRingBuffer] no free slot. States: ${slotStates.join(', ')}. `
        + `Every slot is either unmapped-by-the-GPU or map-pending. That means the `
        + `GPU is more than ${slotStates.length} frames behind, or fences are not `
        + `being resolved. Raising the slot count widens the window; it does not `
        + `fix a fence that never resolves.`,
    );
    this.name = 'StagingRingExhaustedError';
    this.slotStates = slotStates.slice();
  }
}

/** Thrown when a reservation is committed after its slot has been reused. */
export class StagingReservationStaleError extends Error {
  constructor(slotIndex: number) {
    super(
      `[StagingRingBuffer] reservation for slot ${slotIndex} is stale: the slot `
        + `was recycled by a later frame. Reserve and commit within one frame.`,
    );
    this.name = 'StagingReservationStaleError';
  }
}

/**
 * A rotation of map-able staging buffers for per-frame GPU uploads.
 *
 * Usage per frame — note the lookahead, which is the entire design:
 *
 *     // one frame ahead: ask for the map so it resolves before the frame that
 *     // needs the bytes. Awaiting it HERE is the stall; awaiting it here is not.
 *     void ring.prefetch(frame + 1);
 *
 *     // this frame: the map is already resolved
 *     await ring.prefetch(frame);
 *     const r = ring.reserve(frame);
 *     r.floats!.set(cpuPositions, 0);
 *     ring.commit(r);                                  // unmap, GPU owns it now
 *
 *     // from the GPU completion callback, not from the render tick
 *     ring.resolveCompletedFrames(frame - 1);
 *
 * The ordering matters and is not decorative: `prefetch` is what puts the
 * `mapAsync` resolution *before* the frame that needs the bytes, and
 * `resolveCompletedFrames` is what lets a slot be reused. Omitting the first
 * turns this back into a stall; omitting the second exhausts the ring.
 */
export class StagingRingBuffer {
  private readonly device: StagingDeviceLike;
  private readonly slotBytes: number;
  private readonly slots: Slot[];
  private readonly label: string;

  /** Number of reservations handed out and not yet committed or rejected. */
  private inFlightReservations = 0;

  constructor(device: StagingDeviceLike, options: StagingRingBufferOptions) {
    if (!Number.isInteger(options.byteLength) || options.byteLength <= 0) {
      throw new Error(
        `[StagingRingBuffer] byteLength must be a positive integer (got ${options.byteLength})`,
      );
    }
    const slotCount = Math.max(MIN_STAGING_SLOTS, options.slots ?? MIN_STAGING_SLOTS);
    this.device = device;
    this.slotBytes = options.byteLength;
    this.label = options.label ?? 'staging';
    this.slots = [];
    for (let index = 0; index < slotCount; index += 1) {
      const buffer = device.createBuffer({
        label: `${this.label}[${index}]`,
        size: options.byteLength,
        usage: STAGING_BUFFER_USAGE,
      });
      this.slots.push({
        index,
        buffer,
        state: 'idle',
        frameIndex: -1,
        mapPending: null,
        fenced: false,
      });
    }
  }

  get slotCount(): number {
    return this.slots.length;
  }

  get byteLengthPerSlot(): number {
    return this.slotBytes;
  }

  /** Current state of every slot. For diagnostics and assertions. */
  getSlotStates(): StagingSlotState[] {
    return this.slots.map((slot) => slot.state);
  }

  /** How many reservations are outstanding. Should never exceed the slot count. */
  get pendingReservationCount(): number {
    return this.inFlightReservations;
  }

  /**
   * Start (or reuse) the map for the slot that will serve `frameIndex`.
   *
   * Idempotent per frame: calling it twice for the same frame returns the same
   * promise and does not re-request the map, because `mapAsync` on an
   * already-mapping buffer is a validation error.
   *
   * Returns a promise that resolves when the slot is writable. Awaiting it
   * inside the render tick is a stall; awaiting it for a frame that is not on
   * screen yet is the whole point.
   */
  prefetch(frameIndex: number): Promise<void> {
    const slot = this.findSlotFor(frameIndex);
    if (!slot) {
      return Promise.reject(new StagingRingExhaustedError(this.getSlotStates()));
    }
    if (slot.mapPending) {
      return slot.mapPending;
    }
    if (slot.state === 'writable') {
      return Promise.resolve();
    }
    if (slot.state !== 'idle') {
      return Promise.reject(new StagingRingExhaustedError(this.getSlotStates()));
    }

    slot.state = 'mapping';
    slot.frameIndex = frameIndex;
    const pending = slot.buffer
      .mapAsync(GpuBufferUsage.MAP_WRITE, 0, this.slotBytes)
      .then(() => {
        // Only promote to writable if nobody has already reused the slot, which
        // can happen if a consumer resolved the fence early.
        if (slot.state === 'mapping') {
          slot.state = 'writable';
        }
      });
    slot.mapPending = pending;
    return pending;
  }

  /**
   * Hand out a writable view over the slot mapped for `frameIndex`.
   *
   * Throws if the map has not resolved. That is deliberate: the alternative is
   * returning a reservation the caller fills into a buffer the GPU may still
   * own, and the resulting corruption is a rendering artefact that appears one
   * or two frames later. Call {@link prefetch} first — typically two frames
   * ahead.
   */
  reserve(frameIndex: number): StagingReservation {
    const slot = this.findSlotFor(frameIndex);
    if (!slot) {
      throw new StagingRingExhaustedError(this.getSlotStates());
    }
    if (slot.state !== 'writable') {
      throw new StagingRingExhaustedError(this.getSlotStates());
    }

    const range = slot.buffer.getMappedRange(0, this.slotBytes);
    this.inFlightReservations += 1;
    return {
      slotIndex: slot.index,
      frameIndex,
      byteLength: this.slotBytes,
      bytes: new Uint8Array(range),
      floats: this.slotBytes % Float32Array.BYTES_PER_ELEMENT === 0
        ? new Float32Array(range)
        : null,
      words: this.slotBytes % Int32Array.BYTES_PER_ELEMENT === 0
        ? new Uint32Array(range)
        : null,
    };
  }

  /**
   * Publish a reservation: unmap the slot and mark it in flight for the GPU.
   *
   * The unmap is what makes the mapped bytes visible to the command encoder, so
   * it must happen after the caller has finished writing and before any
   * `copyBufferToBuffer` referencing the slot is submitted.
   */
  commit(reservation: StagingReservation): void {
    const slot = this.slots[reservation.slotIndex];
    if (!slot || slot.frameIndex !== reservation.frameIndex || slot.state !== 'writable') {
      throw new StagingReservationStaleError(reservation.slotIndex);
    }
    slot.buffer.unmap();
    slot.state = 'in-flight';
    slot.fenced = true;
    slot.mapPending = null;
    if (this.inFlightReservations > 0) {
      this.inFlightReservations -= 1;
    }
  }

  /**
   * Write straight through with `queue.writeBuffer`, skipping the mapped
   * round trip.
   *
   * The slot must be `idle` — and it must NOT be mapped, because WebGPU forbids
   * `writeBuffer` into a mapped buffer. That constraint is the whole reason the
   * mapped path exists at all, so this method deliberately does not accept a
   * {@link StagingReservation}: if it did, the only legal call would be one that
   * had already unmapped, which is the staging path wearing a different name.
   *
   * For small payloads the driver's own staging copy genuinely is faster than a
   * `mapAsync` round trip, and having both paths is what makes that measurable
   * rather than assumed.
   *
   * The slot is marked `in-flight` afterwards: the submitted copy still reads
   * these bytes, so the same fence bookkeeping applies and the slot must not be
   * handed to another frame until the GPU has finished with it.
   */
  writeDirect(frameIndex: number, data: ArrayBufferView): void {
    const slot = this.findSlotFor(frameIndex);
    if (!slot || slot.state !== 'idle') {
      throw new StagingRingExhaustedError(this.getSlotStates());
    }
    if (data.byteLength > this.slotBytes) {
      throw new Error(
        `[StagingRingBuffer] writeDirect payload is ${data.byteLength} B, `
          + `larger than the ${this.slotBytes} B slot.`,
      );
    }
    this.device.queue.writeBuffer(
      slot.buffer,
      0,
      data.buffer as ArrayBuffer,
      data.byteOffset,
      data.byteLength,
    );
    slot.frameIndex = frameIndex;
    slot.state = 'in-flight';
    slot.fenced = true;
  }

  /**
   * Release every slot the GPU has finished with.
   *
   * `completedFrameIndex` is the highest frame the GPU is finished reading.
   * Slots holding an older or equal frame go back to `idle`.
   *
   * Called from the device's completion callback (`queue.onSubmittedWorkDone()`
   * for WebGPU). Calling it with a value the GPU has not reached is the one
   * way to get this wrong, and the consequence is a read of bytes the GPU is
   * still using — so the check below is on the caller's honesty, and the
   * alternative (a queue-read callback per slot) is a round trip per frame.
   */
  resolveCompletedFrames(completedFrameIndex: number): number {
    let released = 0;
    for (const slot of this.slots) {
      if (slot.fenced && slot.frameIndex !== -1 && slot.frameIndex <= completedFrameIndex) {
        slot.state = 'idle';
        slot.fenced = false;
        slot.frameIndex = -1;
        slot.mapPending = null;
        released += 1;
      }
    }
    return released;
  }

  /** Tear down every slot. The ring is unusable afterwards. */
  destroy(): void {
    for (const slot of this.slots) {
      if (this.device.destroy) {
        this.device.destroy(slot.buffer);
      } else {
        slot.buffer.destroy();
      }
      slot.state = 'idle';
      slot.fenced = false;
      slot.mapPending = null;
    }
    this.inFlightReservations = 0;
  }

  /**
   * Deterministic slot assignment: `frameIndex % slotCount`.
   *
   * A modulo rotation rather than "first free slot", deliberately. With
   * first-free the mapping from frame to slot depends on timing, so a stall
   * changes which buffer a frame lands in and the timing bug becomes
   * non-reproducible. The rotation makes every failure deterministic and
   * replayable from the frame index alone.
   */
  private findSlotFor(frameIndex: number): Slot | null {
    if (!Number.isInteger(frameIndex) || frameIndex < 0) {
      throw new Error(
        `[StagingRingBuffer] frameIndex must be a non-negative integer (got ${frameIndex})`,
      );
    }
    return this.slots[frameIndex % this.slots.length];
  }
}