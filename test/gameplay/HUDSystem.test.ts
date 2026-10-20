// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { HUDSystem } from '../../client/src/2-systems/gameplay/systems/HUDSystem'
import { gameBus } from '../../client/src/1-kernel/core/public-api'
import { xpThresholdForLevel } from '@shared/contracts'

const healthAdapter = {
  getHpFraction: () => 0.45,
  getHp: () => 45,
  getShield: () => 10,
  getShieldFraction: () => 0.5,
  getMaxShield: () => 20,
}

const weaponAdapter = {
  getCurrentAmmo: () => 3,
  getReserveAmmo: () => 12,
  isReloading: () => true,
  getEquipped: () => 'railgun',
  getDefinition: () => ({ name: 'Railgun' }),
}

const makeStateManager = () => {
  const subs: Record<string, () => void> = {}
  return {
    subscribe(path: string, callback: () => void) {
      subs[path] = callback
      return () => { delete subs[path] }
    },
    fire(path: string) {
      subs[path]?.()
    },
  }
}

describe('HUDSystem', () => {
  let stateManager: ReturnType<typeof makeStateManager>
  let emitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    stateManager = makeStateManager()
    emitSpy = vi.spyOn(gameBus, 'emit')
  })

  it('mounts, shows, hides, and unmounts the HUD DOM', () => {
    const hud = new HUDSystem({ health: healthAdapter, weapons: weaponAdapter, stateManager, showDebug: true })

    hud.mount()
    expect(document.body.querySelector('div')).toBeTruthy()

    hud.show()
    expect(hud.isVisible()).toBe(true)

    hud.hide()
    expect(hud.isVisible()).toBe(false)

    hud.unmount()
    expect(document.body.querySelector('div')).toBeNull()
  })

  it('updates player mode, round state, and debug data correctly', () => {
    const hud = new HUDSystem({ health: healthAdapter, weapons: weaponAdapter, stateManager, showDebug: true, playerMode: 'play' })

    hud.mount()
    hud.show()
    hud.setPlayerMode('editor')
    expect(hud.getPlayerMode()).toBe('editor')
    expect(emitSpy).toHaveBeenCalledWith('stateMutation', expect.objectContaining({ source: 'hudSystem', path: 'ui.hud.mode' }))

    hud.setPlayerMode('play')
    hud.setRoundState(5_200, 5, 2, 1)
    hud.setSpectatingTarget('Watcher')
    hud.setEntityCount(34)
    hud.setTeam('blue')
    hud.setPlayerName('PlayerOne')
    hud.setPlayerList([{ name: 'PlayerOne', hp: 34, team: 1 }])
    hud.setDebugVisible(true)
    hud.setDebugInfo({ latency: 20, server: 'eu' })
    hud.flashDamage(1)
    hud.showNotification('Test Message', 0.1)

    hud.update(0.3)
    expect(hud.isVisible()).toBe(true)

    hud.unmount()
  })

  it('subscribes to state updates when mounted', () => {
    const hud = new HUDSystem({ health: healthAdapter, weapons: weaponAdapter, stateManager })
    hud.mount()
    hud.show()

    stateManager.fire('health.player.hp')
    hud.unmount()
  })
})

describe('HUDSystem crosshair', () => {
  const crosshairDisplay = (): string => {
    const el = document.getElementById('_hud_crosshair') as HTMLElement | null
    return el?.style.display ?? ''
  }

  it('survives the boot mode sequence hidden -> play', () => {
    // THE REGRESSION. `_applyMode` used to decide the crosshair's fate by
    // reading `crosshairEl.style.display` back and treating `'none'` as "an
    // external caller hid this, keep it hidden".
    //
    // `_applyMode` was then the ONLY writer, and the default `playerMode` is
    // `'hidden'` whenever a state manager is present, so `_buildDOM` wrote
    // `'none'` on every single boot. The latch closed before gameplay started and
    // the crosshair could never come back — no menu, no cutscene, no error.
    const hud = new HUDSystem({ stateManager: makeStateManager() })
    hud.mount()
    hud.show()

    expect(hud.getPlayerMode()).toBe('hidden')
    hud.setPlayerMode('play')

    expect(crosshairDisplay()).not.toBe('none')
    hud.unmount()
  })

  it('comes back after a round trip through another mode', () => {
    const hud = new HUDSystem({ stateManager: makeStateManager(), playerMode: 'play' })
    hud.mount()
    hud.show()

    hud.setPlayerMode('editor')
    hud.setPlayerMode('play')

    expect(crosshairDisplay()).not.toBe('none')
    hud.unmount()
  })

  it('keeps an external hide across a mode switch until it is released', () => {
    // The reason the external decision needs its own field: a menu hides the
    // reticle, and entering play mode must NOT quietly undo that.
    const hud = new HUDSystem({ stateManager: makeStateManager(), playerMode: 'play' })
    hud.mount()
    hud.show()

    hud.setCrosshairVisible(false)
    expect(hud.isCrosshairSuppressedExternally()).toBe(true)
    expect(crosshairDisplay()).toBe('none')

    hud.setPlayerMode('editor')
    hud.setPlayerMode('play')
    expect(crosshairDisplay()).toBe('none')

    hud.setCrosshairVisible(true)
    expect(hud.isCrosshairSuppressedExternally()).toBe(false)
    expect(crosshairDisplay()).not.toBe('none')
    hud.unmount()
  })
})

describe('HUDSystem health bar alignment (HUD-001)', () => {
  const makeSM = () => ({ subscribe: () => () => {}, get: () => undefined })

  it('keeps the green fill a child of the track, covering its box exactly', () => {
    // The ticket names the invariant: "same parent container, same alignment
    // properties." The fill must live INSIDE the track (not a sibling) and be
    // absolutely anchored to its top-left. A later pass that orphaned the fill to
    // a sibling, or dropped the absolute anchoring, would break the edge
    // alignment — and it would do so silently, so this pins it. (The fill's
    // `width` is deliberately NOT asserted: `_updateHealth` overwrites it every
    // tick with the live HP fraction, which is the feature, not the alignment.)
    const hud = new HUDSystem({ health: healthAdapter, weapons: weaponAdapter, stateManager: makeSM() as any })
    hud.mount()
    const bar = (hud as any).healthBar as HTMLElement
    const fill = (hud as any).healthFill as HTMLElement
    expect(fill.parentElement).toBe(bar)
    expect(fill.style.position).toBe('absolute')
    expect(['0', '0px']).toContain(fill.style.left)
    expect(['0', '0px']).toContain(fill.style.top)
    hud.unmount()
  })
})

describe('HUDSystem XP bar (HUD-003)', () => {
  const makeSM = (players: unknown) => ({
    subscribe: () => () => {},
    get: (path: string) => (path === 'game.players' ? players : undefined),
  })

  it('renders current/max XP for the level from the shared curve', () => {
    // level 2, exp 150: floor = xpThresholdForLevel(2) (100) reached; the max for
    // the level is xpThresholdForLevel(3) - floor. The HUD and this test read the
    // SAME shared function, so the numbers cannot drift.
    const floor = xpThresholdForLevel(2)
    const ceil = xpThresholdForLevel(3)
    const hud = new HUDSystem({ health: healthAdapter, weapons: weaponAdapter, stateManager: makeSM([{ id: 'p1', level: 2, exp: 150 }]) as any, playerMode: 'play' })
    hud.mount()
    hud.setPlayerId('p1')
    hud.setPlayerMode('play')
    const text = (hud as any).xpText as HTMLElement
    const fill = (hud as any).xpFill as HTMLElement
    expect(text.textContent).toContain('LV 2')
    expect(text.textContent).toContain(`${150 - floor} / ${ceil - floor}`)
    expect(fill.style.width).not.toBe('0%')
    hud.unmount()
  })

  it('shows MAX at the level cap and never throws when the roster is absent', () => {
    const capped = new HUDSystem({ health: healthAdapter, weapons: weaponAdapter, stateManager: makeSM([{ id: 'p1', level: 100, exp: 9_999_999 }]) as any, playerMode: 'play' })
    capped.mount(); capped.setPlayerId('p1'); capped.setPlayerMode('play')
    expect(((capped as any).xpText as HTMLElement).textContent).toContain('MAX')
    capped.unmount()

    // No roster yet → the Array.isArray guard keeps the bar empty instead of
    // throwing `players.find is not a function` on the very first subscription.
    const empty = new HUDSystem({ health: healthAdapter, weapons: weaponAdapter, stateManager: makeSM(undefined) as any, playerMode: 'play' })
    empty.mount(); empty.setPlayerId('p1'); empty.setPlayerMode('play')
    expect(((empty as any).xpFill as HTMLElement).style.width).toBe('0%')
    expect(((empty as any).xpText as HTMLElement).textContent).toBe('')
    empty.unmount()
  })
})
