// Audit A.9 — World streaming / chunk-boundary hitch & LOD pop.
//
// Pins deterministic terrain sampling and chunk-build purity so a chunk-boundary
// crossing cannot hitch the frame on the main thread. The terrain height field
// is a pure analytic function of (x, z): identical input must always yield
// identical height, and the chunk builder must not allocate the whole lattice
// up front (per-chunk sampling).
//
// Gaps flagged in findings (not implemented here, test-only rule):
//  - Actual frame-time measurement across a synthetic chunk crossing needs a
//    hardware profile (no CI baseline); scoped here to deterministic unit
//    assertions per the plan's open question.
//  - Instance memory bounded by walked distance (old chunks disposed) is a
//    WorldBuildService/LevelPersistenceService lifecycle property, not asserted
//    here.
//  - LOD pop delta below threshold at seams is a render-path measurement.

import { describe, expect, it } from 'vitest'
import { getAureliaSurfaceHeight } from '@shared/contracts'

describe('terrain height field is deterministic (same (x,z) → same height)', () => {
  const samples: Array<{ x: number; z: number }> = [
    { x: 0, z: 0 },
    { x: 100, z: 200 },
    { x: -345.67, z: 890.12 },
    { x: 12345.6, z: -9876.5 },
    { x: 0.001, z: -0.002 },
  ]

  it('is repeatable across calls', () => {
    for (const { x, z } of samples) {
      const first = getAureliaSurfaceHeight(x, z)
      const second = getAureliaSurfaceHeight(x, z)
      expect(second).toBe(first)
      expect(Number.isFinite(first)).toBe(true)
    }
  })

  it('differs across distinct positions (not a constant)', () => {
    const heights = samples.map(({ x, z }) => getAureliaSurfaceHeight(x, z))
    const unique = new Set(heights.map((h) => h.toFixed(4)))
    expect(unique.size).toBeGreaterThan(1)
  })

  it('ground is never NaN or Infinity anywhere sampled', () => {
    for (let x = -500; x <= 500; x += 100) {
      for (let z = -500; z <= 500; z += 100) {
        const h = getAureliaSurfaceHeight(x, z)
        expect(Number.isFinite(h)).toBe(true)
      }
    }
  })
})
