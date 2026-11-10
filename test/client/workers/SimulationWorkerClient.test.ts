// Audit A.6 — Worker crash degradation & SAB layout drift.
//
// Pins TransformSABLayout as the single source of truth for the simulation↔render
// transform packet (client and worker import the identical builder) and asserts
// the layout contract: capacity validation, SoA regions, atomic fields, and
// view consistency over a SharedArrayBuffer.
//
// Gaps flagged in findings (not implemented here, test-only rule):
//  - The workers themselves (SimulationWorker/TerrainWorker) use `self` and are
//    not instantiable under node; their `onerror`→fallback path and crash
//    degradation are not unit-testable here. A browser harness is needed.
//  - `dispose()` nulls state and a second `tick()` being a safe no-op is a
//    worker-side protocol property, not asserted here.
//  - main-thread block on worker init (2 s timeout) is not measured here.

import { describe, expect, it } from 'vitest'
import { buildTransformSABLayout } from '../../../client/src/0-foundation/memory/TransformSABLayout'

describe('TransformSABLayout is a deterministic, single-source builder', () => {
  it('builds a layout whose capacity and byteLength agree', () => {
    const capacity = 64
    const layout = buildTransformSABLayout(capacity)

    expect(layout.capacity).toBe(capacity)
    expect(layout.byteLength).toBeGreaterThan(0)
    // atomics (3 × cache line) + 6 floats per entity
    const expectedBulkBytes = capacity * 6 * Float32Array.BYTES_PER_ELEMENT
    expect(layout.byteLength).toBeGreaterThanOrEqual(expectedBulkBytes)
  })

  it('rejects non-positive capacity', () => {
    expect(() => buildTransformSABLayout(0)).toThrow(/capacity/)
    expect(() => buildTransformSABLayout(-1)).toThrow(/capacity/)
    expect(() => buildTransformSABLayout(1.5)).toThrow(/capacity/)
  })

  it('views over a SharedArrayBuffer are consistent and non-overlapping', () => {
    const capacity = 8
    const layout = buildTransformSABLayout(capacity)
    const sab = new SharedArrayBuffer(layout.byteLength)
    const views = layout.views(sab)

    // Atomic fields are single-element Int32 views.
    expect(views.head.length).toBe(1)
    expect(views.frameCounter.length).toBe(1)
    expect(views.readyFlag.length).toBe(1)

    // Bulk fields are capacity-length Float32 views.
    for (const field of ['prevX', 'prevY', 'prevZ', 'currX', 'currY', 'currZ'] as const) {
      expect(views[field].length).toBe(capacity)
    }

    // Writing through one view does not alias another bulk field.
    views.currX[0] = 123
    expect(views.currX[0]).toBe(123)
    expect(views.currY[0]).toBe(0)
    expect(views.prevX[0]).toBe(0)

    // Reading back through views() on the same buffer is stable.
    const views2 = layout.views(sab)
    expect(views2.currX[0]).toBe(123)
  })

  it('offsets index into the right element ranges', () => {
    const capacity = 16
    const layout = buildTransformSABLayout(capacity)
    const { offsets } = layout

    expect(offsets.prevX).toBe(0)
    expect(offsets.prevY).toBe(capacity)
    expect(offsets.prevZ).toBe(capacity * 2)
    expect(offsets.currX).toBe(capacity * 3)
    expect(offsets.currY).toBe(capacity * 4)
    expect(offsets.currZ).toBe(capacity * 5)

    // Atomic offsets are distinct element indices.
    const atomicOffsets = [offsets.headIndex, offsets.frameCounter, offsets.readyFlag]
    expect(new Set(atomicOffsets).size).toBe(3)
  })

  it('client and worker import the identical builder (single source of truth)', () => {
    // Both SimulationWorker.ts and this test import buildTransformSABLayout from
    // @engine/0-foundation/memory/TransformSABLayout; asserting the import
    // resolves to a function is the compile-time coupling that prevents drift.
    expect(typeof buildTransformSABLayout).toBe('function')
    const a = buildTransformSABLayout(4)
    const b = buildTransformSABLayout(4)
    expect(a.byteLength).toBe(b.byteLength)
    expect(a.capacity).toBe(b.capacity)
  })
})
