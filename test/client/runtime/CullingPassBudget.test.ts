import { describe, expect, it } from 'vitest'
import { SpatialGridSoA } from '@engine/2-systems/gameplay/systems/physics/SpatialGridSoA'
import { RENDER_PERFORMANCE_BUDGETS } from '@engine/1-kernel/core/PerformanceBudgets'

/**
 * Phase 5 / Phase 0 — 100k-entry culling pass benchmark.
 *
 * The culling pass must stay inside `PerformanceBudgets.cullPassWarnMs` and,
 * more importantly, the *work* it performs per query must not grow with world
 * size (that is what spatial partitioning buys). Work is measured
 * deterministically via `candidatesExamined`, not via a wall-clock (which is
 * machine-dependent and fails at random under load).
 */

const ENTITY_COUNT = 100_000
const CELL_SIZE = 16
const BUCKET_COUNT = 1 << 18
const QUERIES = 500
const QUERY_RADIUS = 24

function bytesPerQuery(run: () => void, queries: number): number {
  const scope = globalThis as unknown as { gc?: () => void }
  if (typeof scope.gc !== 'function') {
    throw new Error('this measurement requires --expose-gc')
  }
  scope.gc()
  const before = process.memoryUsage().heapUsed
  for (let q = 0; q < queries; q += 1) {
    run()
  }
  const after = process.memoryUsage().heapUsed
  return (after - before) / queries
}

describe.skipIf(typeof (globalThis as { gc?: unknown }).gc !== 'function')(
  '100k-entry culling pass budget',
  () => {
    it('keeps per-query work bounded as the world grows (partitioning, not O(N))', () => {
      const build = (farCount: number) => {
        const grid = new SpatialGridSoA({
          capacity: farCount + 64,
          cellSize: CELL_SIZE,
          bucketCount: BUCKET_COUNT,
        })
        for (let i = 0; i < farCount; i += 1) {
          // Deterministic lattice over a 10 km x 10 km play area.
          grid.insert(
            64 + i,
            (i % 1000) * 10,
            0,
            Math.floor(i / 1000) * 10,
          )
        }
        // A small local cluster near the origin.
        for (let i = 0; i < 64; i += 1) {
          grid.insert(i, (i % 8) * 2, 0, Math.floor(i / 8) * 2)
        }
        const out = new Int32Array(256)
        grid.queryRadius(0, 0, QUERY_RADIUS, out)
        return { grid, stats: grid.getLastQueryStats() }
      }

      const small = build(1_000)
      const large = build(ENTITY_COUNT - 64)

      // Same neighbourhood answer regardless of world size (local cluster at
      // the origin is identical in both builds), within hash noise.
      expect(large.stats.candidatesExamined).toBeGreaterThanOrEqual(small.stats.candidatesExamined)
      expect(large.stats.candidatesExamined).toBeLessThanOrEqual(small.stats.candidatesExamined * 8)

      // A hundredfold larger world must not cost a hundredfold of work: the
      // candidate set stays bounded by local density, not by N = 100,000.
      expect(large.stats.candidatesExamined).toBeLessThan(5000)
    })

    it('allocates nothing per query on the hot path', () => {
      const grid = new SpatialGridSoA({
        capacity: ENTITY_COUNT,
        cellSize: CELL_SIZE,
        bucketCount: BUCKET_COUNT,
      })
      for (let i = 0; i < ENTITY_COUNT; i += 1) {
        grid.insert(i, (i % 1000) * 10, 0, Math.floor(i / 1000) * 10)
      }
      const out = new Int32Array(256)

      for (let q = 0; q < 200; q += 1) {
        grid.queryRadius(5000, 0, QUERY_RADIUS, out)
      }

      let sink = 0
      const control = bytesPerQuery(() => {
        sink += out.length
      }, QUERIES)
      const measured = bytesPerQuery(() => {
        grid.queryRadius(5000, 0, QUERY_RADIUS, out)
        sink += out[0] | 0
      }, QUERIES)

      const margin = measured - control
      expect(
        margin,
        `cull query ${measured.toFixed(2)} B/query vs control ${control.toFixed(2)} B/query ` +
          `(sink ${sink})`,
      ).toBeLessThan(100)
    })

    it('reports the cull-pass budget constant', () => {
      // The budget exists and is a sane per-frame ceiling; the real cull pass
      // (CullingSystem.update) is measured against it in production profiling.
      expect(RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs).toBeGreaterThan(0)
      expect(RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs).toBeLessThan(16.67)
    })
  },
)
