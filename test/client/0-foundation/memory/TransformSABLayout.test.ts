import { describe, expect, it } from 'vitest'
import { buildTransformSABLayout } from '@engine/0-foundation/memory/TransformSABLayout'

describe('TransformSABLayout', () => {
  it('computes a bounded byte length and non-overlapping views', () => {
    const capacity = 1000
    const layout = buildTransformSABLayout(capacity)
    const floatsPerEntity = 6
    const bulkBytes = capacity * floatsPerEntity * Float32Array.BYTES_PER_ELEMENT
    // Three cache-line atomics (192 bytes minimum) plus bulk SoA.
    expect(layout.byteLength).toBeGreaterThanOrEqual(bulkBytes)
    expect(layout.byteLength).toBeLessThan(bulkBytes + 4 * 1024)
    expect(layout.capacity).toBe(capacity)

    const buf = new ArrayBuffer(layout.byteLength)
    const views = layout.views(buf)
    // Every view spans exactly `capacity` elements (atomics span 1).
    expect(views.prevX.length).toBe(capacity)
    expect(views.currZ.length).toBe(capacity)
    expect(views.head.length).toBe(1)
    expect(views.frameCounter.length).toBe(1)
    expect(views.readyFlag.length).toBe(1)

    // Atomics are cache-line separated: distinct element indices.
    expect(layout.offsets.headIndex).toBe(0)
    expect(layout.offsets.frameCounter).toBeGreaterThan(layout.offsets.headIndex)
    expect(layout.offsets.readyFlag).toBeGreaterThan(layout.offsets.frameCounter)
  })

  it('writer/reader see the same buffer views', () => {
    const capacity = 8
    const layout = buildTransformSABLayout(capacity)
    const shared = new SharedArrayBuffer(layout.byteLength)
    const views = layout.views(shared)

    views.currX[3] = 12.5
    views.prevY[3] = -4.25
    views.head[0] = 7
    views.frameCounter[0] = 42

    // A second view over the same buffer observes identical values.
    const views2 = layout.views(shared)
    expect(views2.currX[3]).toBe(12.5)
    expect(views2.prevY[3]).toBe(-4.25)
    expect(views2.head[0]).toBe(7)
    expect(views2.frameCounter[0]).toBe(42)
  })

  it('rejects invalid capacity', () => {
    expect(() => buildTransformSABLayout(0)).toThrow()
    expect(() => buildTransformSABLayout(-5)).toThrow()
    expect(() => buildTransformSABLayout(1.5)).toThrow()
  })
})
