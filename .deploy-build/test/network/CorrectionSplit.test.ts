import { describe, expect, it } from 'vitest'
import { splitCorrectionDelta } from '../../client/src/3-network/network/NetworkSyncReconciliation'

/**
 * The axis split behind `[INPUT_REPLAY] Correction Applied`.
 *
 * A 0.11 m `correctionDistance` that is all vertical (ground disagreement,
 * snapped instantly, felt as a drop) is a different bug from one that is all
 * planar (prediction drift, decayed over 100 ms) — and the bare distance
 * cannot tell them apart. These tests pin the splitter so the log fields it
 * feeds (`planar`, `vertical`) stay honest, including the sign: a negative
 * `vertical` means the server holds the player LOWER than prediction.
 */
describe('splitCorrectionDelta', () => {
  it('reports a pure vertical gap as planar-zero', () => {
    const split = splitCorrectionDelta(0.001, -0.11, 0.002)

    expect(split.planar).toBeCloseTo(0, 2)
    expect(split.vertical).toBeCloseTo(-0.11, 10)
    expect(split.distance).toBeCloseTo(0.11, 2)
  })

  it('reports a pure planar drift as vertical-zero', () => {
    const split = splitCorrectionDelta(0.08, 0.00001, -0.06)

    expect(split.planar).toBeCloseTo(0.1, 10)
    expect(split.vertical).toBe(0.00001)
    expect(split.distance).toBeCloseTo(0.1, 6)
  })

  it('keeps the vertical sign: negative means the server is lower', () => {
    expect(splitCorrectionDelta(0, -0.05, 0).vertical).toBeLessThan(0)
    expect(splitCorrectionDelta(0, 0.05, 0).vertical).toBeGreaterThan(0)
  })

  it('is zero for a zero delta', () => {
    const split = splitCorrectionDelta(0, 0, 0)

    expect(split).toEqual({ distance: 0, planar: 0, vertical: 0 })
  })
})
