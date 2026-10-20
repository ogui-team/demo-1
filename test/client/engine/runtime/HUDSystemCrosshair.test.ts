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

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { HUDSystem } from '@engine/2-systems/gameplay/systems/HUDSystem'
import { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager'

/**
 * "Das Fadenkreuz fehlt."
 *
 * The crosshair is gated on `playerMode === 'play'` and nothing else decides it:
 * `HUDSystem._applyMode` writes `display` for the crosshair from `isPlay` alone, and
 * `isShown` (`playerMode !== 'hidden'`) hides the whole HUD root on top of that. So
 * the crosshair is invisible for exactly one reason — the mode is not `play` — and
 * this suite exists to say which of the two ways that can happen is the one in play.
 *
 * The constructor's inference is the suspect. `HUDSystem.ts` does
 *
 *   this.playerMode = config.playerMode ?? (this.stateManager ? 'hidden' : 'play')
 *
 * and `phase5-ui.ts` constructs it as `new HUDSystem({ stateManager })` with no
 * `playerMode`, where `stateManager` is a NON-OPTIONAL field of `BootstrapPhaseContext`
 * (`phase1-core.ts`) that throws rather than being null. So the HUD is born `'hidden'`
 * and the only way out is the `ui.hud.mode` subscription.
 *
 * Which means the whole defect reduces to one question, and it is answerable here
 * rather than in the horde arena: does that subscription actually restore `'play'`?
 */

function crosshair(hud: HUDSystem): HTMLElement {
  const el = document.querySelector<HTMLElement>('#_hud_crosshair')
  expect(el).not.toBeNull()
  return el!
}

function isShown(el: HTMLElement): boolean {
  return el.style.display !== 'none'
}

/**
 * The HUD's outermost element under `body`.
 *
 * `HUDSystem` keeps `root` private and exposes no accessor for it, so this walks up
 * from the crosshair instead of guessing at a selector. Reaching `body` is the stop
 * condition, so it cannot walk past the HUD into the document.
 */
function hudRoot(hud: HUDSystem): HTMLElement {
  let el: HTMLElement = crosshair(hud)
  while (el.parentElement && el.parentElement !== document.body) {
    el = el.parentElement
  }
  return el
}

describe('HUDSystem crosshair visibility', () => {
  let hud: HUDSystem

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    hud?.unmount()
  })

  it('is hidden on construction, because a state manager implies "hidden"', () => {
    // Not a complaint about the behaviour — the inference is deliberate, so the boot
    // does not flash a play HUD before anyone has chosen a mode. Pinned because it
    // is the premise the next two tests turn over.
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()

    expect(hud.getPlayerMode()).toBe('hidden')
    expect(isShown(crosshair(hud))).toBe(false)
  })

  it('is hidden when the state manager says nothing about the mode', () => {
    // The case that matters if a boot path never writes `ui.hud.mode`: the HUD stays
    // exactly as constructed, forever, and the crosshair is the visible symptom of a
    // whole player HUD that never turned on.
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()

    stateManager.set('health.player.hp', 100)

    expect(hud.getPlayerMode()).toBe('hidden')
    expect(isShown(crosshair(hud))).toBe(false)
  })

  it('appears when ui.hud.mode is set to play after construction', () => {
    // What `EngineController.setHudMode('play')` does, which is how the horde and
    // freeplay launches both reach 'play' (`GameLaunchCoordinator`, and
    // `bootstrapClientRuntime`'s `state-ready`).
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()

    stateManager.set('ui.hud.mode', 'play')

    expect(hud.getPlayerMode()).toBe('play')
    expect(isShown(crosshair(hud))).toBe(true)
  })

  it('adopts a mode that was already set before the HUD was built', () => {
    // The other order: something wrote 'play' during an earlier phase, and the HUD is
    // constructed afterwards. The init read at `HUDSystem.ts:1463` has to cover this,
    // or a HUD built after the write is stuck hidden for the whole session.
    const stateManager = new StateManager()
    stateManager.set('ui.hud.mode', 'play')

    hud = new HUDSystem({ stateManager })
    hud.mount()

    expect(hud.getPlayerMode()).toBe('play')
    expect(isShown(crosshair(hud))).toBe(true)
  })

  it('comes back when the mode returns to play after a hidden phase', () => {
    // The latch bug the source comments describe at length: a write of 'none' that is
    // read back as "an external caller hid this" re-hides the crosshair on every later
    // switch into play. Cheapest possible regression guard for a bug that has already
    // been fixed once.
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()

    stateManager.set('ui.hud.mode', 'play')
    expect(isShown(crosshair(hud))).toBe(true)

    stateManager.set('ui.hud.mode', 'hidden')
    expect(isShown(crosshair(hud))).toBe(false)

    stateManager.set('ui.hud.mode', 'play')
    expect(isShown(crosshair(hud))).toBe(true)
  })

  it('reports the whole player HUD as hidden, not just the crosshair', () => {
    // So the symptom is never again described as "the crosshair is missing" when the
    // cause is that nothing was ever switched on.
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()

    expect(hudRoot(hud).style.display).toBe('none')
  })

  it('shows the crosshair but keeps the whole HUD hidden when only the mode is set', () => {
    // THE TRAP THIS SUITE EXISTS FOR, and the reason the crosshair went missing.
    //
    // `visible` and `playerMode` are two independent pieces of state, and the HUD
    // needs both: the crosshair's own `display` comes from `playerMode`, while the
    // root containing it comes from `(playerMode !== 'hidden') && visible`. Setting
    // the mode alone therefore produces a crosshair with `display: ''` inside a
    // `display: none` root — correct, and completely invisible.
    //
    // Reported as "the crosshair is missing" rather than "the HUD was never switched
    // on", because the crosshair is what a player looks at. `GameLaunchCoordinator`
    // wrote the mode through `setHudMode` and never the visibility, and
    // `HUDSystem.visible` starts `false`.
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()

    stateManager.set('ui.hud.mode', 'play')

    expect(isShown(crosshair(hud))).toBe(true)
    expect(hudRoot(hud).style.display).toBe('none')
  })

  it('shows the whole player HUD once BOTH the mode and the visibility are set', () => {
    // The working combination, and what every play-mode launch has to end up writing.
    // `visible` also defaults to false, so neither key alone is enough — see the trap
    // test above.
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()

    stateManager.set('ui.hud.mode', 'play')
    stateManager.set('hud.visible', true)

    expect(hud.getPlayerMode()).toBe('play')
    expect(isShown(crosshair(hud))).toBe(true)
    expect(hudRoot(hud).style.display).toBe('block')
  })

  it('hides the root again when visibility is revoked while the mode stays play', () => {
    // A menu or cutscene path. The mode half alone would not do it, which is the
    // whole point of the second key.
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()
    stateManager.set('ui.hud.mode', 'play')
    stateManager.set('hud.visible', true)

    stateManager.set('hud.visible', false)

    expect(hudRoot(hud).style.display).toBe('none')
  })
})
