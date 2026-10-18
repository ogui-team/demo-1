import { describe, expect, it } from 'vitest'
import { SpatialGridSoA } from '@engine/2-systems/gameplay/systems/physics/SpatialGridSoA'

describe('SpatialGridSoA', () => {
  it('finds nearby indices within radius', () => {
    const grid = new SpatialGridSoA({ capacity: 1024, cellSize: 8 })
    grid.insert(0, 1, 0, 1)
    grid.insert(1, 3, 0, 2)
    grid.insert(2, 100, 0, 100)
    const out = new Int32Array(16)
    const n = grid.queryRadius(0, 0, 5, out)
    const ids = [...out].slice(0, n).sort()
    expect(ids).toEqual([0, 1])
  })

  it('work does not grow with world size', () => {
    const build = (farCount: number) => {
      const grid = new SpatialGridSoA({ capacity: farCount + 10, cellSize: 8 })
      for (let i = 0; i < farCount; i += 1) grid.insert(i + 10, 1000 + (i % 100) * 12, 0, 1000 + Math.floor(i / 100) * 12)
      grid.insert(0, 1, 0, 1); grid.insert(1, 3, 0, 2)
      const out = new Int32Array(16)
      grid.queryRadius(0, 0, 5, out)
      return grid.getLastQueryStats()
    }
    const small = build(500)
    const large = build(50_000)
    expect(large.candidatesExamined).toBeLessThan(small.candidatesExamined * 4)
    expect(large.candidatesExamined).toBeLessThanOrEqual(3)
  })

  it('deduplicates across cells', () => {
    const grid = new SpatialGridSoA({ capacity: 64, cellSize: 8, bucketCount: 16 })
    grid.insert(0, 0, 0, 0)
    const out = new Int32Array(8)
    const n = grid.queryRadius(0, 0, 1, out)
    expect([...out].slice(0, n).sort()).toEqual([0])
  })
})
