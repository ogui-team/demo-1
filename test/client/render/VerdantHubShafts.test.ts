/**
 * The forest light shafts are a DAYTIME cue, gated by the day-night factor.
 *
 * At night they read as glowing pillars (and are pure additive overdraw), so
 * `forestShaftOpacity` must be full strength by day and gone by night. This
 * drives the REAL `sampleDayNight` (the same function the hub's update loop
 * reads) so a drift in the night factor is caught here.
 */

import { describe, expect, it } from 'vitest'
import { forestShaftOpacity } from '../../../client/src/4-runtime/runtime/verdant/VerdantHubAtmosphere'
import { sampleDayNight } from '../../../client/src/2-systems/render/DayNightCycle'

describe('forestShaftOpacity — the daytime light-shaft gate', () => {
  it('is at full strength at noon (nightFactor 0)', () => {
    const noon = sampleDayNight(0.5)
    expect(noon.nightFactor).toBe(0)
    expect(forestShaftOpacity(noon.nightFactor)).toBeCloseTo(0.1, 5)
  })

  it('is gone at midnight (nightFactor 1)', () => {
    const midnight = sampleDayNight(0)
    expect(midnight.nightFactor).toBe(1)
    expect(forestShaftOpacity(midnight.nightFactor)).toBe(0)
  })

  it('fades monotonically through dusk', () => {
    const dusk = sampleDayNight(0.75).nightFactor
    const opacity = forestShaftOpacity(dusk)
    expect(opacity).toBeGreaterThanOrEqual(0)
    expect(opacity).toBeLessThanOrEqual(0.1)
    // Dusk is darker than noon, so the shafts are dimmer than at noon.
    expect(opacity).toBeLessThan(forestShaftOpacity(sampleDayNight(0.5).nightFactor))
  })
})