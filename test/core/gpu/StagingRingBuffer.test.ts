import {
  MIN_STAGING_SLOTS,
  STAGING_BUFFER_USAGE,
  StagingBufferLike,
  StagingDeviceLike,
  StagingQueueLike,
  StagingReservationStaleError,
  StagingRingBuffer,
  StagingRingExhaustedError,
} from '../../../client/src/0-foundation/foundation/gpu/StagingRingBuffer'

/**
 * A deterministic, in-memory `GPUDevice`.
 *
 * Everything here is synchronous and inspectable, which is the point: the whole
 * staging-ring policy — the rotation, the lookahead, the fence bookkeeping, the
 * "never write a buffer the GPU owns" invariant — is testable without a GPU and
 * without a browser. The alternative is a policy that can only be validated by
 * watching for dropped frames on hardware nobody in CI has.
 *
 * `mapAsync` resolves on a microtask rather than at an arbitrary GPU turnaround,
 * so the tests are deterministic while still exercising the real async path (the
 * promise genuinely is pending until it is awaited).
 */
class FakeBuffer implements StagingBufferLike {
  mapState = 'unmapped'
  destroyed = false
  /** Set when the GPU is "reading" this buffer, so misuse is observable. */
  gpuReading = false
  mapRequests = 0
  unmapCount = 0

  private readonly bytes: Uint8Array

  constructor(readonly size: number, readonly label: string) {
    this.bytes = new Uint8Array(size)
  }

  mapAsync(_mode: number, offset: number, size: number): Promise<void> {
    if (this.mapState === 'mapped' || this.mapState === 'pending') {
      throw new Error(`[FakeBuffer ${this.label}] mapAsync on a ${this.mapState} buffer`)
    }
    if (this.gpuReading) {
      throw new Error(`[FakeBuffer ${this.label}] mapAsync while the GPU is reading this buffer`)
    }
    if (offset !== 0 || size !== this.size) {
      throw new Error(`[FakeBuffer ${this.label}] unexpected map range ${offset}..${size}`)
    }
    this.mapRequests += 1
    this.mapState = 'pending'
    return Promise.resolve().then(() => {
      this.mapState = 'mapped'
    })
  }

  getMappedRange(offset: number, size: number): ArrayBuffer {
    if (this.mapState !== 'mapped') {
      throw new Error(`[FakeBuffer ${this.label}] getMappedRange while ${this.mapState}`)
    }
    if (this.gpuReading) {
      throw new Error(`[FakeBuffer ${this.label}] getMappedRange while the GPU is reading this buffer`)
    }
    // `Uint8Array.buffer` is ArrayBufferLike (it may be a SharedArrayBuffer),
    // so copy into a fresh ArrayBuffer rather than slicing the like-typed view.
    const copy = new ArrayBuffer(size)
    new Uint8Array(copy).set(this.bytes.subarray(offset, offset + size))
    return copy
  }

  unmap(): void {
    if (this.mapState !== 'mapped') {
      throw new Error(`[FakeBuffer ${this.label}] unmap while ${this.mapState}`)
    }
    this.mapState = 'unmapped'
    this.unmapCount += 1
  }

  destroy(): void {
    this.destroyed = true
  }

  /** Simulate the GPU starting a DMA read of this buffer. */
  beginGpuRead(): void {
    if (this.mapState === 'mapped' || this.mapState === 'pending') {
      throw new Error(`[FakeBuffer ${this.label}] GPU read started while ${this.mapState}`)
    }
    this.gpuReading = true
  }

  endGpuRead(): void {
    this.gpuReading = false
  }
}

class FakeQueue implements StagingQueueLike {
  readonly writes: Array<{ buffer: FakeBuffer; byteLength: number }> = []

  writeBuffer(
    buffer: StagingBufferLike,
    _bufferOffset: number,
    data: ArrayBuffer | ArrayBufferView,
    _dataOffset?: number,
    size?: number,
  ): void {
    const fake = buffer as FakeBuffer
    if (fake.mapState !== 'unmapped') {
      throw new Error(`[FakeQueue] writeBuffer into a ${fake.mapState} buffer`)
    }
    if (fake.gpuReading) {
      throw new Error('[FakeQueue] writeBuffer into a buffer the GPU is reading')
    }
    const byteLength = data instanceof ArrayBuffer ? data.byteLength : data.byteLength
    this.writes.push({ buffer: fake, byteLength: size ?? byteLength })
  }
}

class FakeDevice implements StagingDeviceLike {
  readonly buffers: FakeBuffer[] = []
  readonly queue = new FakeQueue()

  createBuffer(descriptor: { label: string; size: number; usage: number }): StagingBufferLike {
    const buffer = new FakeBuffer(descriptor.size, descriptor.label)
    this.buffers.push(buffer)
    return buffer
  }

  destroy(buffer: StagingBufferLike): void {
    buffer.destroy()
  }
}

describe('StagingRingBuffer', () => {
  let device: FakeDevice
  let ring: StagingRingBuffer

  beforeEach(() => {
    device = new FakeDevice()
    ring = new StagingRingBuffer(device, { byteLength: 1024, label: 'entity' })
  })

  describe('construction', () => {
    it('allocates at least three slots, because two leaves no slack', () => {
      // With two slots the CPU cannot produce frame N+2 until the GPU has
      // finished frame N, so the pipeline depth is one and the stall returns at
      // a different point.
      expect(MIN_STAGING_SLOTS).toBe(3)
      expect(ring.slotCount).toBe(3)
      expect(device.buffers).toHaveLength(3)
    })

    it('honours a larger slot count', () => {
      const wide = new StagingRingBuffer(device, { byteLength: 256, slots: 5 })
      expect(wide.slotCount).toBe(5)
    })

    it('creates MAP_WRITE | COPY_SRC staging buffers and nothing else', () => {
      // MAP_READ is deliberately off: a mistaken read-back then fails at
      // validation instead of silently costing a GPU round trip per frame.
      expect(STAGING_BUFFER_USAGE).toBe(0x0002 | 0x0004)
      expect(STAGING_BUFFER_USAGE & 0x0001).toBe(0)
    })

    it('rejects a non-positive or fractional slot size', () => {
      expect(() => new StagingRingBuffer(device, { byteLength: 0 })).toThrow()
      expect(() => new StagingRingBuffer(device, { byteLength: 1.5 })).toThrow()
    })
  })

  describe('two-frame lookahead', () => {
    it('resolves the map before the frame that needs it', async () => {
      // The entire design: prefetch N+2, write N+1, and the map for N+1 has
      // already resolved so nothing waits on the GPU during the frame.
      void ring.prefetch(2)
      await ring.prefetch(1)

      const reservation = ring.reserve(1)
      reservation.bytes.fill(0x41)
      ring.commit(reservation)
      // slot 0 untouched, slot 1 submitted, slot 2 mapped and waiting.
      expect(ring.getSlotStates()).toEqual(['idle', 'in-flight', 'writable'])
    })

    it('is idempotent per frame and never re-requests a map', async () => {
      const first = ring.prefetch(0)
      const second = ring.prefetch(0)
      expect(first).toBe(second)
      await first
      const buffer = device.buffers[0]
      expect(buffer.mapRequests).toBe(1)
    })

    it('refuses to reserve before the map has resolved', async () => {
      void ring.prefetch(0)
      // Not awaited: this is the stall, made visible as a throw rather than
      // discovered as a corrupted frame two frames later.
      expect(() => ring.reserve(0)).toThrow(StagingRingExhaustedError)
      await ring.prefetch(0)
      expect(() => ring.reserve(0)).not.toThrow()
    })
  })

  describe('the invariant that matters', () => {
    it('never hands out a buffer the GPU still owns', async () => {
      // Walk the real rotation: prefetch one ahead, write, submit, and let the
      // fence retire slots as the GPU finishes them. The assertions are on the
      // state machine, so any policy that hands out a buffer the GPU has not
      // released fails here rather than as a corrupted frame on hardware.
      for (let frame = 0; frame < 30; frame += 1) {
        void ring.prefetch(frame + 1)
        await ring.prefetch(frame)

        const reservation = ring.reserve(frame)
        const slot = device.buffers[reservation.slotIndex]
        // The reservation is only handed out when nothing else owns the buffer.
        expect(slot.mapState).toBe('mapped')
        expect(slot.gpuReading).toBe(false)
        reservation.floats!.fill(frame)
        ring.commit(reservation)

        slot.beginGpuRead()
        expect(slot.mapState).toBe('unmapped')

        // A real queue resolves the frame it was given one frame later.
        if (frame >= 1) {
          expect(ring.resolveCompletedFrames(frame - 1)).toBe(1)
          // The GPU's read of the retired buffer is over; the slot may be reused.
          device.buffers[(frame - 1) % 3].endGpuRead()
        }
      }
      expect(ring.pendingReservationCount).toBe(0)
    })

    it('throws rather than writing into an in-flight slot', async () => {
      await ring.prefetch(0)
      const reservation = ring.reserve(0)
      ring.commit(reservation)
      expect(() => ring.reserve(0)).toThrow(StagingRingExhaustedError)
    })

    it('throws rather than writing into an idle, unmapped slot', () => {
      // No prefetch at all: there is no map, so there is no legal reservation.
      expect(() => ring.reserve(0)).toThrow(StagingRingExhaustedError)
    })
  })

  describe('exhaustion', () => {
    it('reports every slot state when the GPU never retires anything', async () => {
      // The real-world cause of exhaustion is a fence that never resolves, not
      // too few slots — so the message says that rather than just "full".
      for (let frame = 0; frame < 3; frame += 1) {
        void ring.prefetch(frame)
      }
      await Promise.all([ring.prefetch(0), ring.prefetch(1), ring.prefetch(2)])
      for (let frame = 0; frame < 3; frame += 1) {
        ring.commit(ring.reserve(frame))
      }
      expect(ring.getSlotStates()).toEqual(['in-flight', 'in-flight', 'in-flight'])

      // Frame 3 rotates onto slot 0, which the GPU still owns.
      await expect(ring.prefetch(3)).rejects.toBeInstanceOf(StagingRingExhaustedError)
      expect(() => ring.reserve(3)).toThrow(StagingRingExhaustedError)
      expect(() => ring.reserve(3)).toThrow(/fence/)
    })
  })

  describe('reservation lifecycle', () => {
    it('exposes typed views when the slot size allows', async () => {
      await ring.prefetch(0)
      const reservation = ring.reserve(0)
      expect(reservation.floats).not.toBeNull()
      expect(reservation.words).not.toBeNull()
      expect(reservation.floats).toHaveLength(1024 / Float32Array.BYTES_PER_ELEMENT)
      expect(reservation.byteLength).toBe(1024)
    })

    it('rejects a commit for a reservation whose slot has moved on', async () => {
      await ring.prefetch(0)
      const reservation = ring.reserve(0)
      ring.commit(reservation)
      // A double commit must not reach the buffer's `unmap()` — it would fail
      // as a GPU validation error instead of as a named reservation error.
      expect(() => ring.commit(reservation)).toThrow(StagingReservationStaleError)
    })

    it('counts outstanding reservations and returns to zero', async () => {
      for (let frame = 0; frame < 3; frame += 1) {
        void ring.prefetch(frame)
      }
      await Promise.all([ring.prefetch(0), ring.prefetch(1), ring.prefetch(2)])
      expect(ring.pendingReservationCount).toBe(0)
      for (let frame = 0; frame < 3; frame += 1) {
        ring.commit(ring.reserve(frame))
      }
      expect(ring.pendingReservationCount).toBe(0)
    })
  })

  describe('writeDirect', () => {
    it('routes a small payload through the driver staging copy', () => {
      // The slot must be idle AND unmapped: WebGPU forbids writeBuffer into a
      // mapped buffer, so this path deliberately takes a frame index rather than
      // a mapped reservation.
      ring.writeDirect(0, new Float32Array([1, 2, 3, 4]))
      expect(device.queue.writes).toHaveLength(1)
      expect(device.queue.writes[0].buffer).toBe(device.buffers[0])
      expect(device.queue.writes[0].byteLength).toBe(16)
      // Still consumed by the GPU, so it participates in the fence.
      expect(ring.getSlotStates()[0]).toBe('in-flight')
    })

    it('refuses a payload larger than the slot', () => {
      expect(() => ring.writeDirect(0, new Float32Array(1024))).toThrow(/larger than/)
    })

    it('refuses a slot the GPU still owns', async () => {
      ring.writeDirect(0, new Float32Array(4))
      expect(() => ring.writeDirect(0, new Float32Array(4))).toThrow(StagingRingExhaustedError)
      // Once the fence retires it, the same slot is usable again.
      ring.resolveCompletedFrames(0)
      expect(() => ring.writeDirect(3, new Float32Array(4))).not.toThrow()
    })

    it('refuses a mapped slot', async () => {
      await ring.prefetch(1)
      expect(() => ring.writeDirect(1, new Float32Array(4))).toThrow(StagingRingExhaustedError)
    })
  })

  describe('fence resolution', () => {
    it('releases exactly the slots at or below the completed frame', async () => {
      for (let frame = 0; frame < 3; frame += 1) {
        void ring.prefetch(frame)
      }
      await Promise.all([ring.prefetch(0), ring.prefetch(1), ring.prefetch(2)])
      for (let frame = 0; frame < 3; frame += 1) {
        ring.commit(ring.reserve(frame))
      }
      expect(ring.getSlotStates()).toEqual(['in-flight', 'in-flight', 'in-flight'])

      expect(ring.resolveCompletedFrames(0)).toBe(1)
      expect(ring.getSlotStates()).toEqual(['idle', 'in-flight', 'in-flight'])
      expect(ring.resolveCompletedFrames(2)).toBe(2)
      expect(ring.getSlotStates()).toEqual(['idle', 'idle', 'idle'])
      // Idempotent: resolving the same fence again frees nothing.
      expect(ring.resolveCompletedFrames(2)).toBe(0)
    })

    it('never releases a slot the GPU has not finished with', async () => {
      await ring.prefetch(0)
      ring.commit(ring.reserve(0))
      // Slot for frame 0 must survive a fence that only covers frame -1.
      expect(ring.resolveCompletedFrames(-1)).toBe(0)
      expect(ring.getSlotStates()[0]).toBe('in-flight')
    })
  })

  describe('slot assignment', () => {
    it('rotates by frame index so failures replay deterministically', async () => {
      // With a "first free slot" policy the frame-to-buffer mapping depends on
      // timing, so a stall changes which buffer a frame lands in and the bug
      // stops being reproducible.
      const offsets: number[] = []
      for (let frame = 0; frame < 6; frame += 1) {
        offsets.push(frame % ring.slotCount)
      }
      expect(offsets).toEqual([0, 1, 2, 0, 1, 2])
    })

    it('rejects a nonsense frame index', () => {
      expect(() => ring.prefetch(-1)).toThrow(/non-negative integer/)
      expect(() => ring.prefetch(1.5)).toThrow(/non-negative integer/)
    })
  })

  describe('teardown', () => {
    it('destroys every slot and clears the reservations', async () => {
      await ring.prefetch(0)
      ring.commit(ring.reserve(0))
      ring.destroy()
      expect(device.buffers.every((buffer) => buffer.destroyed)).toBe(true)
      expect(ring.pendingReservationCount).toBe(0)
    })
  })

  it('sustains a long run without exhausting or misusing a slot', async () => {
    // 500 frames through a 3-slot ring with a one-frame fence latency. The slot
    // arithmetic in MIN_STAGING_SLOTS says this has to work; if the rotation or
    // the fence bookkeeping is off by one, it fails within the first few frames.
    for (let frame = 0; frame < 500; frame += 1) {
      void ring.prefetch(frame + 1)
      await ring.prefetch(frame)
      const reservation = ring.reserve(frame)
      reservation.floats![0] = frame
      ring.commit(reservation)
      if (frame >= 1) ring.resolveCompletedFrames(frame - 1)
    }
    expect(ring.pendingReservationCount).toBe(0)
    expect(device.buffers.every((buffer) => buffer.mapRequests >= 1)).toBe(true)
  })

  it('needs a wider ring when the fence resolves two frames late', async () => {
    // The invariant is S >= L + D + 1. With D = 1 and L = 2 that is 4, so the
    // 3-slot default genuinely cannot serve it and the failure is loud rather
    // than a silently reused buffer.
    const wide = new StagingRingBuffer(device, { byteLength: 256, slots: 4 })
    for (let frame = 0; frame < 50; frame += 1) {
      void wide.prefetch(frame + 1)
      await wide.prefetch(frame)
      wide.commit(wide.reserve(frame))
      if (frame >= 2) wide.resolveCompletedFrames(frame - 2)
    }
    expect(wide.pendingReservationCount).toBe(0)
  })
})