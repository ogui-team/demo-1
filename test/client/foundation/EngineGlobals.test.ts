/**
 * THE GLOBAL `Engine` SEAM
 * ========================
 * `global.d.ts` declares `Engine` with an index signature, so a module can write
 * `Engine.getAnything?.()` without importing anything and without a type error.
 * At runtime the identifier resolves to `globalThis.Engine`, which is built by
 * `mountEngineGlobalProxy()`.
 *
 * That proxy used to forward a hand-written list of fourteen member names. The
 * list was a SECOND declaration of the runtime facade's surface, and it rotted:
 * `getWeaponPresentationSystem` (right-click ADS) and `getGasAbilitySystem`
 * (skill-tome casting) were both missing, so both calls were silent no-ops.
 * These cases pin the property that makes that impossible: anything the facade
 * exports is reachable through the global, with no list to update.
 *
 * They also pin the two ends of a distinction the old list collapsed: a call
 * made BEFORE the bootstrap parks the facade must return null (every call site
 * is `?.`-guarded and treats null as "not initialised"), while a member the
 * facade genuinely does not export must be `undefined` (a typo must stay
 * observable).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'

import {
  mountEngineGlobalProxy,
  unmountEngineGlobalProxy,
} from '@engine/0-foundation/foundation/EngineGlobals'

type Globals = Record<string, unknown>

let previousEngine: unknown

beforeEach(() => {
  previousEngine = (globalThis as Globals).Engine
  delete (globalThis as Globals).__Engine
  mountEngineGlobalProxy()
})

afterEach(() => {
  unmountEngineGlobalProxy()
  delete (globalThis as Globals).__Engine
  if (previousEngine !== undefined) {
    (globalThis as Globals).Engine = previousEngine
  }
})

function engine(): any {
  return (globalThis as Globals).Engine
}

describe('global Engine proxy — facade forwarding', () => {
  it('forwards a getter the proxy has never heard of (the ADS regression)', () => {
    const system = { setAds: () => undefined }
    ;(globalThis as Globals).__Engine = {
      getWeaponPresentationSystem: () => system,
    }

    expect(engine().getWeaponPresentationSystem?.()).toBe(system)
  })

  it('forwards every member the facade exports, not a fixed list', () => {
    const gas = { activateResolvedSkill: () => true }
    ;(globalThis as Globals).__Engine = {
      getWeaponPresentationSystem: () => null,
      getGasAbilitySystem: () => gas,
      getSomethingAddedNextYear: () => 'forwarded',
    }

    expect(engine().getGasAbilitySystem?.()).toBe(gas)
    expect(engine().getSomethingAddedNextYear?.()).toBe('forwarded')
  })

  it('returns null before the bootstrap has parked the facade', () => {
    // Nothing on `__Engine` yet: this is the boot window, and every call site
    // reads null as "no such system in this mode" rather than throwing.
    expect(engine().getWeaponPresentationSystem?.()).toBeNull()
  })

  it('keeps a member the facade does not export observable', () => {
    ;(globalThis as Globals).__Engine = { getWeaponPresentationSystem: () => null }

    // `undefined`, NOT null: "typo / removed member" is a different answer from
    // "not initialised", and the caller can only tell them apart if we do.
    expect(engine().getNotARealFacadeMember).toBeUndefined()
  })

  it('forwards arguments and binds them to the facade', () => {
    const calls: Array<{ self: unknown; args: unknown[] }> = []
    ;(globalThis as Globals).__Engine = {
      applyFov(this: unknown, degrees: number, channel: string) {
        calls.push({ self: this, args: [degrees, channel] })
        return degrees
      },
    }

    expect(engine().applyFov(55, 'ads')).toBe(55)
    expect(calls).toEqual([
      { self: (globalThis as Globals).__Engine, args: [55, 'ads'] },
    ])
  })

  it('forwards plain values as values, not as callables', () => {
    ;(globalThis as Globals).__Engine = { BUILD_VERSION: 'v0.3.2' }

    expect(engine().BUILD_VERSION).toBe('v0.3.2')
  })

  it('is stable across reads, so a member can be compared by identity', () => {
    ;(globalThis as Globals).__Engine = { getEngineScene: () => null }

    expect(engine().getEngineScene).toBe(engine().getEngineScene)
  })
})

describe('global Engine proxy — the globals that are not the facade', () => {
  it('serves time/random/timer from the foundation shim', () => {
    ;(globalThis as Globals).__ENGINE_PROXY__ = {
      time: { now: () => 1234, date: () => new Date(0) },
      random: { next: () => 0.25 },
    }

    expect(engine().time.now()).toBe(1234)
    expect(engine().random.next()).toBe(0.25)
    expect(typeof engine().timer.setTimeout).toBe('function')

    delete (globalThis as Globals).__ENGINE_PROXY__
  })

  it('removes the global on unmount', () => {
    expect(engine()).toBeDefined()
    unmountEngineGlobalProxy()
    expect((globalThis as Globals).Engine).toBeUndefined()
  })
})
