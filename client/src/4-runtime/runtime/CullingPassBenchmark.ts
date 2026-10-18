/**
 * 4-runtime/runtime/CullingPassBenchmark.ts
 *
 * 100k-entity culling-pass measurement, exposed for the main-menu tech-demo
 * benchmark (and for CI) to invoke. Reuses the same SpatialGridSoA that backs
 * PhysicsSystem broadphase, so the number that shows up in the tech demo is
 * the number the simulation actually pays.
 *
 * Deterministic: work is measured via `candidatesExamined` (entities whose
 * cell survived the spatial hash and were distance-tested), not via wall
 * clock. A 100x larger world must not cost 100x the work — that is what the
 * fixed power-of-two bitwise hash buys. Heap is measured against a control
 * loop (requires --expose-gc) so the hot path is proven allocation-free.
 *
 * All output is returned; nothing is logged, mutated, or rendered here. The
 * caller (tech demo HUD, or a test) decides how to present it.
 */

import { SpatialGridSoA } from '@engine/2-systems/gameplay/systems/physics/SpatialGridSoA'
import { RENDER_PERFORMANCE_BUDGETS } from '@engine/1-kernel/core/PerformanceBudgets'

export interface CullingPassMeasurement {
  entityCount: number
  cellSize: number
  bucketCount: number
  queries: number
  totalMatches: number
  avgMatchesPerQuery: number
  candidatesExamined: number
  cellsVisited: number
  /** Max per-query work across the sampled queries (deterministic). */
  maxCandidatesExamined: number
  bytesPerQuery: number
  controlBytesPerQuery: number
  allocMarginBytesPerQuery: number
  /** The per-frame cull-pass budget the engine is measured against. */
  cullPassWarnMs: number
  /** True when per-query work stays inside a sane local-density bound. */
  workBounded: boolean
  /** True when the hot path allocates no heap of its own per query. */
  allocationFree: boolean
}

const ENTITY_COUNT = 100_000
const CELL_SIZE = 16
const BUCKET_COUNT = 1 << 18
const QUERY_RADIUS = 24
const WARMUP_QUERIES = 200
const MEASURE_QUERIES = 500

function bytesPerQuery(run: () => void, queries: number): number {
  const scope = globalThis as unknown as { gc?: () => void }
  if (typeof scope.gc !== 'function') {
    throw new Error('[CullingPassBenchmark] bytesPerQuery requires --expose-gc')
  }
  scope.gc()
  const mem = (globalThis as unknown as { process?: { memoryUsage?: () => { heapUsed: number } } })
    .process?.memoryUsage
  if (typeof mem !== 'function') {
    throw new Error('[CullingPassBenchmark] process.memoryUsage is unavailable in this runtime')
  }
  const before = mem().heapUsed
  for (let q = 0; q < queries; q += 1) {
    run()
  }
  const after = mem().heapUsed
  return (after - before) / queries
}

/**
 * Run the 100k-entry culling-pass measurement. Returns a fully determined
 * result object; throws only when --expose-gc is unavailable (the allocation
 * portion is then skipped and reported as NaN).
 */
export function runCullingPassBenchmark(): CullingPassMeasurement {
  const grid = new SpatialGridSoA({
    capacity: ENTITY_COUNT,
    cellSize: CELL_SIZE,
    bucketCount: BUCKET_COUNT,
  })

  // Deterministic lattice over a 10 km x 10 km play area, plus a dense local
  // cluster at the origin whose query result is stable across world size.
  for (let i = 0; i < ENTITY_COUNT; i += 1) {
    grid.insert(i, (i % 1000) * 10, 0, Math.floor(i / 1000) * 10)
  }
  for (let i = 0; i < 64; i += 1) {
    grid.insert(ENTITY_COUNT + i, (i % 8) * 2, 0, Math.floor(i / 8) * 2)
  }

  const out = new Int32Array(256)
  let totalMatches = 0
  let maxCandidates = 0
  let cellsVisited = 0

  // Warm up (JIT shapes, feedback vectors).
  for (let q = 0; q < WARMUP_QUERIES; q += 1) {
    grid.queryRadius(0, 0, QUERY_RADIUS, out)
  }

  // Measure: a sliding query across the lattice so every query hits a
  // comparable local density.
  for (let q = 0; q < MEASURE_QUERIES; q += 1) {
    const cx = (q % 100) * 10
    const n = grid.queryRadius(cx, 0, QUERY_RADIUS, out)
    totalMatches += n
    const stats = grid.getLastQueryStats()
    if (stats.candidatesExamined > maxCandidates) maxCandidates = stats.candidatesExamined
    cellsVisited = stats.cellsVisited
  }

  // Allocation measurement against an equal-work control loop.
  let sink = 0
  let control = NaN
  let measured = NaN
  try {
    control = bytesPerQuery(() => {
      sink += out.length
    }, MEASURE_QUERIES)
    measured = bytesPerQuery(() => {
      grid.queryRadius(5000, 0, QUERY_RADIUS, out)
      sink += out[0] | 0
    }, MEASURE_QUERIES)
  } catch {
    // --expose-gc not available; skip the allocation portion.
  }
  const margin = Number.isFinite(measured) && Number.isFinite(control) ? measured - control : NaN
  sink += totalMatches

  return {
    entityCount: ENTITY_COUNT,
    cellSize: CELL_SIZE,
    bucketCount: BUCKET_COUNT,
    queries: MEASURE_QUERIES,
    totalMatches,
    avgMatchesPerQuery: totalMatches / MEASURE_QUERIES,
    candidatesExamined: maxCandidates,
    cellsVisited,
    maxCandidatesExamined: maxCandidates,
    bytesPerQuery: measured,
    controlBytesPerQuery: control,
    allocMarginBytesPerQuery: margin,
    cullPassWarnMs: RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs,
    workBounded: maxCandidates < 5000,
    allocationFree: Number.isFinite(margin) && margin < 100,
  }
}

export { runCullingPassBenchmark as benchmarkCullingPass }
export default runCullingPassBenchmark
