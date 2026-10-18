import { describe, expect, it } from 'vitest'
import { runCullingPassBenchmark } from '@engine/4-runtime/runtime/CullingPassBenchmark'

describe('CullingPassBenchmark (100k entities)', () => {
  it('produces a bounded, deterministic measurement', () => {
    const m = runCullingPassBenchmark()
    expect(m.entityCount).toBe(100_000)
    expect(m.bucketCount).toBe(1 << 18)
    expect(m.queries).toBeGreaterThan(0)
    expect(m.totalMatches).toBeGreaterThanOrEqual(0)
    expect(m.avgMatchesPerQuery).toBeGreaterThanOrEqual(0)
    expect(m.candidatesExamined).toBeGreaterThan(0)
    expect(m.candidatesExamined).toBeLessThan(5000)
    expect(m.workBounded).toBe(true)
    expect(m.cullPassWarnMs).toBeGreaterThan(0)
    expect(m.cullPassWarnMs).toBeLessThan(16.67)
  })

  it('reports the allocation margin against a control loop', () => {
    const m = runCullingPassBenchmark()
    const hasGc = Number.isFinite(m.allocMarginBytesPerQuery)
    expect(Number.isFinite(m.controlBytesPerQuery)).toBe(hasGc)
    expect(Number.isFinite(m.bytesPerQuery)).toBe(hasGc)
    if (hasGc) {
      expect(m.allocMarginBytesPerQuery).toBeLessThan(100)
      expect(m.allocationFree).toBe(true)
    } else {
      expect(m.allocationFree).toBe(false)
    }
  })

  it('is stable across repeated runs', () => {
    const a = runCullingPassBenchmark()
    const b = runCullingPassBenchmark()
    expect(b.candidatesExamined).toBe(a.candidatesExamined)
    expect(b.totalMatches).toBe(a.totalMatches)
  })

  it('reports consistent derived fields', () => {
    const m = runCullingPassBenchmark()
    expect(m.maxCandidatesExamined).toBe(m.candidatesExamined)
    expect(m.cellsVisited).toBeGreaterThan(0)
    expect(Number.isFinite(m.avgMatchesPerQuery)).toBe(true)
    expect(m.entityCount).toBe(100000)
  })
})
