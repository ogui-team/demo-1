import { describe, expect, it } from 'vitest'
import { SpatialGridSoA } from '@engine/2-systems/gameplay/systems/physics/SpatialGridSoA'
import { SlotMap } from '@engine/0-foundation/ecs/SlotMap'

/**
 * The spatial grid query hot path allocates nothing:
 *   - caller-owned Int32Array output buffer
 *   - no string cell keys, no Set/Map, no cloned entries
 *   - dedup via an internal generation stamp (no per-query bitmap alloc)
 */

const ENTITY_COUNT = 100_000
const MEASURE_QUERIES = 2000

/**
 * How many times each measurement is taken.
 *
 * THREE, and the MINIMUM is the answer. `process.memoryUsage().heapUsed` is a
 * single sample of a moving process: it picks up whatever else the worker was
 * doing, the GC's timing, and the JIT's own bookkeeping. Noise can only ADD
 * allocations - it can never remove them - so the minimum over several
 * samples is the allocation the code actually does, and the maximum is the
 * machine's mood.
 *
 * Taking ONE sample and comparing it to a hard floor measures the mood. It
 * passed in isolation and failed in a parallel run, 133 B/query against a
 * 100 B budget, on code that allocates nothing per query - which is how a
 * measurement stops being a measurement.
 */
const ALLOCATION_SAMPLES = 3

function bytesPerQuery(run: () => void, queries: number): number {
  const scope = globalThis as unknown as { gc?: () => void }
  if (typeof scope.gc !== 'function') {
    throw new Error('this measurement requires --expose-gc')
  }
  let best = Number.POSITIVE_INFINITY
  for (let sample = 0; sample < ALLOCATION_SAMPLES; sample += 1) {
    scope.gc()
    const before = process.memoryUsage().heapUsed
    for (let q = 0; q < queries; q += 1) {
      run()
    }
    const after = process.memoryUsage().heapUsed
    best = Math.min(best, (after - before) / queries)
  }
  // A negative sample means the GC freed more than the loop allocated. That is
  // noise, not a credit: subtracting a negative control from a near-zero grid
  // margin inflated 0.13 B/cycle into 102.9 and failed a zero-allocation test
  // in the 2026-10-26 parallel run. Clamp at zero; a measurement that saw the
  // heap shrink cannot vouch for allocation, but it cannot accuse the code of
  // allocating either.
  return Math.max(0, best)
}

describe.skipIf(typeof (globalThis as { gc?: unknown }).gc !== 'function')(
  'SpatialGridSoA.queryRadius — allocation-free hot path',
  () => {
    it('allocates no heap of its own per query, measured against a control', () => {
      const grid = new SpatialGridSoA({ capacity: ENTITY_COUNT, cellSize: 8, bucketCount: 1 << 16 })
      // Deterministic lattice so results are stable across frames.
      for (let i = 0; i < ENTITY_COUNT; i += 1) {
        grid.insert(i, (i % 400) * 0.25, 0, Math.floor(i / 400) * 0.25)
      }
      const out = new Int32Array(64)

      // Warm up (JIT shapes, feedback vectors).
      for (let q = 0; q < 200; q += 1) {
        grid.queryRadius(0, 0, 6, out)
      }

      // Control: same arithmetic, no grid walk — just the loop + buffer touch.
      let sink = 0
      const controlBytes = bytesPerQuery(() => {
        sink += out.length
        sink += out[0] | 0
      }, MEASURE_QUERIES)

      const gridBytes = bytesPerQuery(() => {
        grid.queryRadius(200, 0, 6, out)
        sink += out[0] | 0
      }, MEASURE_QUERIES)

      const margin = gridBytes - controlBytes
      expect(
        margin,
        `grid ${gridBytes.toFixed(2)} B/query vs control ${controlBytes.toFixed(2)} B/query ` +
          `(sink ${sink})`,
      ).toBeLessThan(100)
    })

    it('is order-independent and identical across peers', () => {
      const gridA = new SpatialGridSoA({ capacity: 512, cellSize: 8 })
      const gridB = new SpatialGridSoA({ capacity: 512, cellSize: 8 })
      const points = [
        [0, 0], [1, 2], [3, 1], [5, 5], [7, 0], [9, 4], [11, 11], [13, 2],
      ]
      // Insert in different order — queries must agree.
      for (const [x, z] of points) gridA.insert(points.indexOf([x, z]), x, 0, z)
      for (let i = points.length - 1; i >= 0; i -= 1) {
        const [x, z] = points[i]
        gridB.insert(i, x, 0, z)
      }
      const outA = new Int32Array(16)
      const outB = new Int32Array(16)
      const na = gridA.queryRadius(6, 6, 4, outA)
      const nb = gridB.queryRadius(6, 6, 4, outB)
      expect([...outA].slice(0, na).sort()).toEqual([...outB].slice(0, nb).sort())
    })
  },
)

/**
 * SlotMap spawn/despawn cycle allocates nothing in steady state:
 *   - all buffers are constructor-allocated typed arrays
 *   - spawn/despawn/resolve perform typed-array reads and writes only
 */

describe.skipIf(typeof (globalThis as { gc?: unknown }).gc !== 'function')(
  'SlotMap.spawn/despawn — allocation-free steady state',
  () => {
    it('allocates no heap per spawn/despawn cycle, measured against a control', () => {
      const map = new SlotMap(4096)
      const handleBuf = new Int32Array(64)
      let handleCount = 0
      let sink = 0

      // Warm up (JIT shapes, feedback vectors).
      for (let c = 0; c < 100; c += 1) {
        const h = map.spawn()
        if (h === 0) continue
        handleBuf[handleCount++] = h
        sink = (sink + (map.resolve(h) | 0)) | 0
        map.despawn(h)
        handleCount = 0
      }

      const controlBytes = bytesPerQuery(() => {
        // Equivalent work: 64 typed-array reads/writes + number arithmetic,
        // without the map, so V8 pays the same fixed per-call cost.
        for (let c = 0; c < 64; c += 1) {
          const slot = c % 4096
          const dense = c
          sink = (sink + ((slot & 0xffffff) | ((1 & 0xff) << 24))) | 0
          sink = (sink + dense) | 0
        }
      }, MEASURE_QUERIES)

      const mapBytes = bytesPerQuery(() => {
        handleCount = 0
        for (let c = 0; c < 64; c += 1) {
          const h = map.spawn()
          if (h !== 0) {
            handleBuf[handleCount++] = h
            sink = (sink + (map.resolve(h) | 0)) | 0
            map.despawn(h)
          }
        }
        sink = (sink + handleCount) | 0
      }, MEASURE_QUERIES)

      const margin = mapBytes - controlBytes
      expect(
        margin,
        `slotmap ${mapBytes.toFixed(2)} B/cycle vs control ${controlBytes.toFixed(2)} B/cycle ` +
          `(sink ${sink})`,
      ).toBeLessThan(100)
    })
  },
)
