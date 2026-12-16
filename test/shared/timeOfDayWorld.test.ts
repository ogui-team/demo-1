import {
  getDayPhase,
  isNightTime,
  isWorldWeather,
  nightSpawnEliteBonus,
  normalizeWorldTimeOfDay,
} from '../../packages/shared-contracts/src/world/time-of-day'

// E2: the shared world-clock rules both sides read. Night is 21:00–05:00
// everywhere (spawn rolls, lanterns, torch warmth), so the boundary is
// pinned here once.

describe('normalizeWorldTimeOfDay', () => {
  it('wraps into 0..24 and reads non-finite as noon', () => {
    expect(normalizeWorldTimeOfDay(25)).toBe(1)
    expect(normalizeWorldTimeOfDay(-1)).toBe(23)
    expect(normalizeWorldTimeOfDay(24)).toBe(0)
    expect(normalizeWorldTimeOfDay(Number.NaN)).toBe(12)
  })
})

describe('isNightTime / getDayPhase', () => {
  it('pins the 21:00–05:00 night window boundaries', () => {
    expect(isNightTime(20.99)).toBe(false)
    expect(isNightTime(21)).toBe(true)
    expect(isNightTime(0)).toBe(true)
    expect(isNightTime(4.99)).toBe(true)
    expect(isNightTime(5)).toBe(false)
    expect(isNightTime(12)).toBe(false)
  })

  it('classifies dawn/day/dusk/night', () => {
    expect(getDayPhase(6.5)).toBe('dawn')
    expect(getDayPhase(12)).toBe('day')
    expect(getDayPhase(19.5)).toBe('dusk')
    expect(getDayPhase(23)).toBe('night')
    expect(getDayPhase(3)).toBe('night')
  })
})

describe('world weather + night spawn bonus', () => {
  it('recognizes only the authored weathers', () => {
    expect(isWorldWeather('storm')).toBe(true)
    expect(isWorldWeather('clear')).toBe(true)
    expect(isWorldWeather('volcano')).toBe(false)
    expect(isWorldWeather(undefined)).toBe(false)
  })

  it('grants the elite bonus only at night and in storms', () => {
    expect(nightSpawnEliteBonus(12, 'clear')).toBe(0)
    expect(nightSpawnEliteBonus(12, 'overcast')).toBe(0)
    expect(nightSpawnEliteBonus(12, 'rain')).toBe(0)
    expect(nightSpawnEliteBonus(23, 'clear')).toBeCloseTo(0.15, 6)
    expect(nightSpawnEliteBonus(12, 'storm')).toBeCloseTo(0.1, 6)
    expect(nightSpawnEliteBonus(23, 'storm')).toBeCloseTo(0.25, 6)
  })
})
