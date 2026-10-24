import { describe, expect, it } from 'vitest'
import { FixedTimestepAccumulator, reconcilePrediction } from '../../../client/src/3-network/network/PredictionReconciliation'

describe('PredictionReconciliation', () => {
  it('accumulates fixed ticks', () => {
    const acc = new FixedTimestepAccumulator(1/60)
    let ticks = 0
    const n = acc.step(0.05, () => { ticks += 1 })
    expect(n).toBe(3) // 0.05 / 0.01667 = 3
    expect(ticks).toBe(3)
  })

  it('reconciles on divergence', () => {
    const r = reconcilePrediction({ x: 10, y: 0, z: 0, tick: 1 }, { x: 0, y: 0, z: 0, tick: 1 })
    expect(r.corrected).toBe(true)
    expect(r.state.x).toBe(0)
  })
})
