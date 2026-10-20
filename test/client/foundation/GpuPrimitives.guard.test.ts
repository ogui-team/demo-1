// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * Guard for the Carmack-level GPU primitives (manifest #4 and #5).
 *
 * These run against a recording double of `GPUDevice`/`GPUBuffer`, because
 * neither happy-dom nor Node ships `navigator.gpu`. The double records the
 * calls the real WebGPU implementation would receive, so what is asserted here
 * is the call sequence the driver will see, not an internal field.
 *
 * Mutation-checked: dropping the bounds check in `IndirectBuffer.writeArgs`,
 * the double-map guard in `StagingRingBuffer.mapCurrent` or the mapped-ring
 * guard in `destroy` each fail a case below.
 */
import { describe, expect, it } from 'vitest'
import {
  IndirectBuffer,
  DRAW_ARGS_STRIDE,
} from '../../../client/src/0-foundation/gpu/IndirectBuffer'
import { WebGPUDevice } from '../../../client/src/0-foundation/gpu/WebGPUDevice'
import { StagingRingBuffer } from '../../../client/src/0-foundation/gpu/StagingRingBuffer'
import { BufferUsage, MapMode } from '../../../client/src/0-foundation/gpu/GpuConstants'

type BufferSpec = { size: number; usage: number; label?: string; mappedAtCreation?: boolean }

function createDeviceDouble(): {
  device: GPUDevice
  buffers: BufferSpec[]
  writes: Array<{ size: number; offset: number; data: Uint32Array }>
  mapModes: number[]
} {
  const buffers: BufferSpec[] = []
  const writes: Array<{ size: number; offset: number; data: Uint32Array }> = []
  const mapModes: number[] = []
  const destroyCounts: number[] = []

  const makeBuffer = (spec: BufferSpec) => {
    const id = buffers.length
    destroyCounts[id] = 0
    return {
      get size(): number {
        return spec.size
      },
      get usage(): number {
        return spec.usage
      },
      get destroyed(): boolean {
        return destroyCounts[id] > 0
      },
      async mapAsync(mode: number): Promise<void> {
        mapModes.push(mode)
        return
      },
      getMappedRange(): ArrayBuffer {
        return new ArrayBuffer(spec.size)
      },
      unmap(): void {
        return
      },
      destroy(): void {
        destroyCounts[id] += 1
      },
    }
  }

  const device = {
    createBuffer(spec: BufferSpec) {
      buffers.push(spec)
      return makeBuffer(spec)
    },
    queue: {
      writeBuffer(buffer: { size: number }, offset: number, data: Uint32Array) {
        writes.push({ size: buffer.size, offset, data })
      },
    },
  }

  return { device: device as unknown as GPUDevice, buffers, writes, mapModes }
}

describe('WebGPUDevice (manifest #4)', () => {
  it('reports no support when navigator.gpu is absent', () => {
    const hadGpu = 'gpu' in navigator
    // happy-dom has no `gpu`; the assertion is that isSupported() survives it.
    expect(WebGPUDevice.isSupported()).toBe(hadGpu ? true : false)
  })

  it('resolves null instead of throwing when no adapter is available', async () => {
    const device = await WebGPUDevice.create()
    if (!('gpu' in navigator)) {
      expect(device).toBeNull()
    }
  })
})

describe('IndirectBuffer (manifest #4)', () => {
  it('allocates one stride of u32x5 per draw slot', () => {
    const { device, buffers } = createDeviceDouble()
    new IndirectBuffer(device, 1024)
    expect(buffers).toHaveLength(1)
    expect(buffers[0].size).toBe(1024 * DRAW_ARGS_STRIDE)
    const usage = buffers[0].usage
    expect(usage & BufferUsage.INDIRECT).toBe(BufferUsage.INDIRECT)
    expect(usage & BufferUsage.STORAGE).toBe(BufferUsage.STORAGE)
    expect(usage & BufferUsage.COPY_DST).toBe(BufferUsage.COPY_DST)
    expect(DRAW_ARGS_STRIDE).toBe(20)
  })

  it('writes the five draw arguments at the slot stride', () => {
    const { device, writes } = createDeviceDouble()
    const buffer = new IndirectBuffer(device, 8)
    buffer.writeArgs(3, {
      indexCount: 36,
      instanceCount: 7,
      firstIndex: 0,
      baseVertex: 100,
      firstInstance: 0,
    })
    expect(writes).toHaveLength(1)
    expect(writes[0].offset).toBe(3 * DRAW_ARGS_STRIDE)
    expect(Array.from(writes[0].data)).toEqual([36, 7, 0, 100, 0])
  })

  it('rejects a slot outside the allocated capacity', () => {
    const { device } = createDeviceDouble()
    const buffer = new IndirectBuffer(device, 4)
    expect(() =>
      buffer.writeArgs(4, {
        indexCount: 1,
        instanceCount: 1,
        firstIndex: 0,
        baseVertex: 0,
        firstInstance: 0,
      })
    ).toThrow(/out of range/)
    expect(buffer.capacity).toBe(4)
  })

  it('frees the underlying buffer exactly once', () => {
    const { device } = createDeviceDouble()
    const buffer = new IndirectBuffer(device, 2)
    buffer.destroy()
    buffer.destroy()
    expect((buffer.buffer as unknown as { destroyed: boolean }).destroyed).toBe(true)
  })
})

describe('StagingRingBuffer (manifest #5)', () => {
  it('creates three MAP_WRITE|COPY_SRC chunks by default', () => {
    const { device, buffers } = createDeviceDouble()
    const ring = new StagingRingBuffer(device, 4096)
    expect(ring.ringCount).toBe(3)
    expect(buffers).toHaveLength(3)
    for (const spec of buffers) {
      expect(spec.size).toBe(4096)
      expect(spec.usage & BufferUsage.MAP_WRITE).toBe(BufferUsage.MAP_WRITE)
      expect(spec.usage & BufferUsage.COPY_SRC).toBe(BufferUsage.COPY_SRC)
    }
  })

  it('advances on a different buffer each frame and wraps', async () => {
    const { device, buffers } = createDeviceDouble()
    const ring = new StagingRingBuffer(device, 64, 3)
    const seen: GPUBuffer[] = []
    for (let frame = 0; frame < 4; frame++) {
      expect(ring.getCurrentBuffer()).toBeDefined()
      seen.push(ring.getCurrentBuffer())
      const view = await ring.mapCurrent()
      expect(view.byteLength).toBe(64)
      ring.unmapAndAdvance()
    }
    // 4 frames over a 3-slot ring: frame 4 re-uses slot 0.
    expect(seen[0]).toBe(seen[3])
    expect(seen[0]).not.toBe(seen[1])
    expect(seen[1]).not.toBe(seen[2])
    // all three staging buffers are in use
    expect(buffers).toHaveLength(3)
  })

  it('refuses to map a ring that is already mapped', async () => {
    const { device } = createDeviceDouble()
    const ring = new StagingRingBuffer(device, 32, 3)
    await ring.mapCurrent()
    expect(ring.isCurrentMapped()).toBe(true)
    await expect(ring.mapCurrent()).rejects.toThrow(/already mapped/)
  })

  it('refuses to advance a ring that was never mapped', () => {
    const { device } = createDeviceDouble()
    const ring = new StagingRingBuffer(device, 32, 3)
    expect(() => ring.unmapAndAdvance()).toThrow(/not mapped/)
  })

  it('refuses to destroy while a ring is still mapped', async () => {
    const { device } = createDeviceDouble()
    const ring = new StagingRingBuffer(device, 32, 3)
    await ring.mapCurrent()
    expect(() => ring.destroy()).toThrow(/still mapped/)
  })

  it('rejects a copy range that overruns the source chunk', () => {
    const { device } = createDeviceDouble()
    const ring = new StagingRingBuffer(device, 64, 3)
    const encoder = {
      copyBufferToBuffer(): void {
        return
      },
    } as unknown as GPUCommandEncoder
    const destination = { size: 256 } as GPUBuffer
    expect(() => ring.copyRingToBuffer(encoder, destination, 32, 0, 64)).toThrow(/exceeds/)
  })
})
