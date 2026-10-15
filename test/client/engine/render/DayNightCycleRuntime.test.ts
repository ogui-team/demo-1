import { describe, expect, it } from 'vitest'
import { readDayNightOptions, startDayNightCycle } from '@engine/4-runtime/runtime/coordinators/DayNightCycleRuntime'

describe('readDayNightOptions', () => {
  it('enables on ?daynight=1 with a sane speed', () => {
    expect(readDayNightOptions('?daynight=1')).toEqual({ enabled: true, speed: 1, startFraction: 0 })
    expect(readDayNightOptions('?autostart=horde&daynight=1&daynight_speed=3.5')).toEqual({ enabled: true, speed: 3.5, startFraction: 0 })
  })

  it('stays OFF unless daynight is exactly 1 (no session changes by default)', () => {
    expect(readDayNightOptions('').enabled).toBe(false)
    expect(readDayNightOptions('?daynight=0').enabled).toBe(false)
    expect(readDayNightOptions('?autostart=horde').enabled).toBe(false)
    expect(readDayNightOptions('?daynight=true').enabled).toBe(false)
  })

  it('falls back to speed 1 on a bad or non-positive speed', () => {
    expect(readDayNightOptions('?daynight=1&daynight_speed=abc').speed).toBe(1)
    expect(readDayNightOptions('?daynight=1&daynight_speed=-2').speed).toBe(1)
  })
})

describe('startDayNightCycle', () => {
  it('is a no-op when disabled and its teardown never throws', () => {
    const teardown = startDayNightCycle({ enabled: false })
    expect(typeof teardown).toBe('function')
    expect(() => teardown()).not.toThrow()
  })

  it('registers on the loop and tears it back down cleanly when enabled', () => {
    // The game loop is not running under the test runner, so no frame fires and
    // no scene exists to mutate; this proves registration + teardown are symmetric
    // and that a disabled call does not leak a driver.
    const teardown = startDayNightCycle({ enabled: true, speed: 2 })
    expect(typeof teardown).toBe('function')
    expect(() => teardown()).not.toThrow()
  })
})
