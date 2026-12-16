import { TimeOfDaySystem } from '../../server/src/gameplay/TimeOfDaySystem'
import { isNightTime } from '../../packages/shared-contracts/src/world/time-of-day'

// E2: the server clock is authoritative; weather rides the same sync and
// expires on tick time, never on wall-clock reads inside the simulation.

function fastClock(startTimeHours: number): TimeOfDaySystem {
  // 24 s day at 60 Hz => exactly one game hour per 60 ticks.
  return new TimeOfDaySystem({
    cycleDurationMs: 24_000,
    startTimeHours,
    broadcastIntervalTicks: 1,
    tickIntervalMs: 1000 / 60,
  })
}

describe('TimeOfDaySystem weather', () => {
  it('starts clear and carries weather on the sync message', () => {
    const clock = fastClock(12)
    clock.tick(0)
    expect(clock.getWeather()).toBe('clear')
    expect(clock.createSyncMessage()).toMatchObject({ type: 'ENVIRONMENT_SYNC', weather: 'clear' })

    expect(clock.setWeather('storm', 600)).toBe(true)
    expect(clock.getWeather()).toBe('storm')
    expect(clock.createSyncMessage()).toMatchObject({ weather: 'storm' })
  })

  it('expires weather back to clear after its tick budget', () => {
    const clock = fastClock(12)
    clock.tick(0)
    clock.setWeather('rain', 60)
    clock.tick(59)
    expect(clock.getWeather()).toBe('rain')
    clock.tick(60)
    expect(clock.getWeather()).toBe('clear')
  })

  it('refuses unknown weather instead of folding it into clear', () => {
    const clock = fastClock(12)
    clock.tick(0)
    const bogus = 'volcano' as never
    expect(clock.setWeather(bogus)).toBe(false)
    expect(clock.getWeather()).toBe('clear')
  })
})

describe('TimeOfDaySystem day/night transition', () => {
  it('crosses into the night window deterministically', () => {
    const clock = fastClock(20)
    const at20 = clock.tick(0)
    expect(at20?.timeOfDay).toBeCloseTo(20, 5)
    expect(isNightTime(at20!.timeOfDay)).toBe(false)

    const at21 = clock.tick(60) // +1 game hour at this cycle length
    expect(at21?.timeOfDay).toBeCloseTo(21, 5)
    expect(isNightTime(at21!.timeOfDay)).toBe(true)
  })

  it('setTimeOfDay wraps and forces the state to the new hour', () => {
    const clock = fastClock(12)
    clock.tick(0)
    const state = clock.setTimeOfDay(25)
    expect(state.timeOfDay).toBeCloseTo(1, 5)
  })
})
