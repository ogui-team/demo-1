// Audit A.1 — GPU device lifecycle & context loss.
//
// Pins the WebGPU/WebGL dual-path device surface so a context loss cannot
// silently produce a black viewport. The device surface degrades gracefully:
// WebGPUDevice.create() resolves null when WebGPU is absent and callers fall
// back to WebGL. This suite pins that contract and the create/dispose pairing
// on GPU resources (IndirectBuffer, StagingRingBuffer), using a fake GPUDevice
// so the assertions run under vitest's node environment.
//
// Gaps flagged in findings (not implemented here, test-only rule):
//  - No renderer.dispose() → texture/buffer release pairing is asserted only
//    at the IndirectBuffer/StagingRingBuffer level; a full device-loss +
//    recovery integration test needs a live WebGL context (headless CI has
//    none).
//  - Shader-compile stall on first frame is not measured (no showcase-stage
//    harness in node).

import { describe, expect, it } from 'vitest'
import { WebGPUDevice } from '../../../client/src/0-foundation/gpu/WebGPUDevice'
import { BufferUsage, MapMode } from '../../../client/src/0-foundation/gpu/GpuConstants'
import { IndirectBuffer } from '../../../client/src/0-foundation/gpu/IndirectBuffer'
import { StagingRingBuffer } from '../../../client/src/0-foundation/gpu/StagingRingBuffer'

const fakeGpuBuffer = (): GPUBuffer => {
  let mapped = false
  const b = {
    destroy: () => undefined,
    mapAsync: async () => {
      mapped = true
    },
    getMappedRange: () => new Uint8Array(256),
    unmap: () => {
      mapped = false
    },
  } as unknown as GPUBuffer
  return b
}

const fakeGpuDevice = (): GPUDevice => {
  return {
    createBuffer: (): GPUBuffer => fakeGpuBuffer(),
    createTexture: (): GPUTexture => ({ destroy: () => undefined } as unknown as GPUTexture),
    createShaderModule: (): GPUShaderModule => ({} as unknown as GPUShaderModule),
    createCommandEncoder: (): GPUCommandEncoder => ({
      copyBufferToBuffer: () => undefined,
      finish: () => ({} as unknown as GPUCommandBuffer),
    }) as unknown as GPUCommandEncoder,
    createComputePipeline: () => ({} as unknown as GPUComputePipeline),
    createRenderPipeline: () => ({} as unknown as GPURenderPipeline),
    queue: { writeBuffer: () => undefined } as unknown as GPUQueue,
    destroy: () => undefined,
    lost: Promise.resolve({} as GPUDeviceLostInfo),
    features: new Set() as unknown as GPUDevice['features'],
    limits: {} as unknown as GPUDevice['limits'],
    pushErrorScope: () => Promise.resolve() as unknown as GPUDevice['pushErrorScope'],
    popErrorScope: () => Promise.resolve() as unknown as GPUError,
    [Symbol.for('nodejs.util.inspect.custom')]: () => 'GPUDevice(fake)',
  } as unknown as GPUDevice
}

describe('WebGPUDevice graceful degradation (no GPU in node)', () => {
  it('create() resolves null when WebGPU is absent — never throws', async () => {
    const device = await WebGPUDevice.create()
    expect(device).toBeNull()
  })

  it('isSupported() is false when navigator.gpu is absent', () => {
    expect(WebGPUDevice.isSupported()).toBe(false)
  })
})

describe('GpuConstants are normative WebGPU bitflags', () => {
  it('exposes the buffer-usage and map-mode flags', () => {
    expect(BufferUsage.MAP_WRITE).toBe(0x0002)
    expect(BufferUsage.COPY_SRC).toBe(0x0004)
    expect(BufferUsage.INDIRECT).toBe(0x0100)
    expect(MapMode.WRITE).toBe(0x0002)
    expect(MapMode.READ).toBe(0x0001)
  })
})

describe('IndirectBuffer create/dispose pairing', () => {
  it('creates a buffer and destroy() releases it', () => {
    const device = fakeGpuDevice()
    const buffer = new IndirectBuffer(device, 4)
    expect(buffer.capacity).toBe(4)
    expect(typeof buffer.buffer.destroy).toBe('function')

    let destroyCalls = 0
    const b = buffer.buffer as { destroy?: () => void }
    const originalDestroy = b.destroy
    b.destroy = () => {
      destroyCalls += 1
      originalDestroy?.call(b)
    }

    buffer.destroy()
    expect(destroyCalls).toBe(1) // one destroy() → one buffer.destroy()
  })

  it('writeArgs rejects out-of-range index', () => {
    const device = fakeGpuDevice()
    const buffer = new IndirectBuffer(device, 2)
    expect(() =>
      buffer.writeArgs(2, { indexCount: 1, instanceCount: 1, firstIndex: 0, baseVertex: 0, firstInstance: 0 }),
    ).toThrow(/out of range/)
  })
})

describe('StagingRingBuffer create/dispose + map/unmap pairing', () => {
  it('maps, unmaps, advances, and destroys every ring exactly once', async () => {
    const device = fakeGpuDevice()
    const ring = new StagingRingBuffer(device, 256, 3)

    expect(ring.ringCount).toBe(3)
    expect(ring.chunkSize).toBe(256)
    expect(ring.isCurrentMapped()).toBe(false)

    const view = await ring.mapCurrent()
    expect(view.length).toBe(256)
    expect(ring.isCurrentMapped()).toBe(true)

    ring.unmapAndAdvance()
    expect(ring.isCurrentMapped()).toBe(false)
    // advanced to next ring
    expect(ring.getCurrentBuffer()).not.toBe(undefined)

    const mappedFlags = (ring as unknown as { mappedFlags: boolean[] }).mappedFlags
    expect(mappedFlags.every((f) => f === false)).toBe(true)

    // destroy with no mapped rings is safe; every ring destroyed once
    const destroyCalls: number[] = []
    for (const r of (ring as unknown as { rings: GPUBuffer[] }).rings) {
      const b = r as { destroy?: () => void }
      const original = b.destroy
      b.destroy = () => {
        destroyCalls.push(1)
        original?.call(b)
      }
    }
    ring.destroy()
    expect(destroyCalls.length).toBe(3)
  })

  it('destroy throws when a ring is still mapped (caller bug, not silent stall)', async () => {
    const device = fakeGpuDevice()
    const ring = new StagingRingBuffer(device, 256, 3)
    await ring.mapCurrent()
    expect(() => ring.destroy()).toThrow(/still mapped/)
  })
})
