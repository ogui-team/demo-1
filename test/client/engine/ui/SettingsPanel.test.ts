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

import { SettingsPanel, loadSettingsState, invalidateSettingsCache, DEFAULT_SETTINGS } from '@engine/4-runtime/ui/SettingsPanel'
import {
  getPrimaryBinding,
  resetAllBindings,
  invalidateKeybindingCache,
} from '@engine/0-foundation/foundation/KeybindingStore'

/**
 * THE SETTINGS PANEL
 * ==================
 * The panel is DOM, so these tests drive it as the player does: click a
 * binding, press a key, drag a slider, read the result off the screen AND out
 * of persistence.
 *
 * The two properties the revamp was for:
 *
 *   1. A REBIND actually rebinds. The panel edits the binding store, the chip
 *      on screen follows, and a conflicting key is a decision the player is
 *      asked to make — not a silent overwrite.
 *   2. A CONTROL that exists is a control that is wired. The mouse invert and
 *      sensitivity land in the state and in storage, and the look maths reads
 *      them (that half is pinned in PlayController.mouseSettings.test.ts).
 */

function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
}

function chipFor(actionId: string): HTMLButtonElement {
  const row = document.querySelector<HTMLElement>(`[data-keybind-row="${actionId}"]`)
  if (!row) throw new Error(`no row for ${actionId}`)
  const button = row.querySelector<HTMLButtonElement>('button')
  if (!button) throw new Error(`no binding chip in row ${actionId}`)
  return button
}

describe('SettingsPanel — structure', () => {
  let panel: SettingsPanel

  beforeEach(() => {
    window.localStorage.clear()
    resetAllBindings()
    invalidateSettingsCache()
    invalidateKeybindingCache()
    document.body.appendChild(Object.assign(document.createElement('div'), { id: 'panel-host' }))
    panel = new SettingsPanel()
    document.getElementById('panel-host')!.appendChild(panel.element)
  })

  afterEach(() => {
    panel.element.remove()
    window.localStorage.clear()
    resetAllBindings()
    invalidateSettingsCache()
    invalidateKeybindingCache()
  })

  it('opens on the Controls tab with the mouse, keyboard and touch sections', () => {
    const text = panel.element.textContent ?? ''
    expect(text).toContain('Mouse & camera')
    expect(text).toContain('Keyboard')
    expect(text).toContain('Touch controls')
    // The tab rail.
    const tabs = Array.from(panel.element.querySelectorAll('button')).map((b) => b.textContent)
    expect(tabs).toContain('Controls')
    expect(tabs).toContain('Visual style')
    expect(tabs).toContain('Audio')
  })

  it('switches tabs and keeps the keybinding rows per group', () => {
    panel.element.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      if (button.textContent === 'Visual style') button.click()
    })
    expect(panel.element.textContent).toContain('Graphics look')
    expect(panel.element.textContent).toContain('Visual style')

    panel.element.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      if (button.textContent === 'Controls') button.click()
    })
    for (const label of ['Movement', 'Actions & items', 'Interface']) {
      expect(panel.element.textContent).toContain(label)
    }
  })

  it('shows E on the interact row by default — the documented default', () => {
    expect(chipFor('interact').textContent).toBe('E')
    expect(chipFor('reload').textContent).toBe('R')
  })

  it('has no Render style row — the dead duplicate of Graphics look is gone', () => {
    // renderPipelineMode mapped to a debugLevel blob nothing assigned, and
    // duplicated graphicsLook's decision. Asserting the capability is GONE
    // (not merely unused) is what keeps it from quietly coming back: the
    // Graphics look row is the one owner and says what the player will SEE.
    panel.element.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      if (button.textContent === 'Visual style') button.click()
    })
    expect(panel.element.textContent).not.toContain('Render style')
    expect(panel.element.textContent).toContain('Graphics look')
    // The surviving row is the live one: its cycle button announces the look
    // options (the long description is replaced by the current value's name).
    const lookButton = Array.from(panel.element.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.getAttribute('aria-label')?.startsWith('Graphics look:'),
    )
    expect(lookButton).toBeDefined()
    expect(lookButton!.getAttribute('aria-label')).toContain('ps1, crunchy, modern, ps2')
  })
})

describe('SettingsPanel — mouse settings actually apply', () => {
  let panel: SettingsPanel
  let changes: number

  beforeEach(() => {
    window.localStorage.clear()
    invalidateSettingsCache()
    panel = new SettingsPanel()
    changes = 0
    panel.onChange(() => { changes += 1 })
    document.body.appendChild(panel.element)
  })

  afterEach(() => {
    panel.element.remove()
    window.localStorage.clear()
    invalidateSettingsCache()
  })

  it('persists the invert toggle and reports it through onChange', () => {
    const invert = Array.from(panel.element.querySelectorAll('button')).find(
      (button) => button.textContent === 'ON' || button.textContent === 'OFF',
    )
    expect(invert).toBeDefined()
    // Default OFF.
    expect(invert!.textContent).toBe('OFF')

    invert!.click()
    expect(invert!.textContent).toBe('ON')
    expect(panel.getState().invertMouseY).toBe(true)
    // Written straight through: no Apply button to forget.
    invalidateSettingsCache()
    expect(loadSettingsState().invertMouseY).toBe(true)
    expect(changes).toBe(1)
  })

  it('carries the sensitivity slider value into the state', () => {
    const slider = panel.element.querySelector<HTMLInputElement>('input[type="range"]')
    expect(slider).not.toBeNull()
    slider!.value = '2.5'
    slider!.dispatchEvent(new Event('input', { bubbles: true }))
    expect(panel.getState().mouseSensitivity).toBeCloseTo(2.5, 5)
    invalidateSettingsCache()
    expect(loadSettingsState().mouseSensitivity).toBeCloseTo(2.5, 5)
  })

  it('defaults camera mode to firstperson', () => {
    expect(panel.getState().cameraMode).toBe('firstperson')
  })

  it('cycles camera mode through firstperson → thirdperson → hybrid → firstperson', () => {
    const cycle = Array.from(panel.element.querySelectorAll('button')).find(
      (button) => button.textContent === 'firstperson',
    )
    expect(cycle).toBeDefined()

    cycle!.click()
    expect(panel.getState().cameraMode).toBe('thirdperson')
    expect(cycle!.textContent).toBe('thirdperson')

    cycle!.click()
    expect(panel.getState().cameraMode).toBe('hybrid')
    expect(cycle!.textContent).toBe('hybrid')

    cycle!.click()
    expect(panel.getState().cameraMode).toBe('firstperson')
    expect(cycle!.textContent).toBe('firstperson')
  })

  it('persists camera mode to localStorage', () => {
    const cycle = Array.from(panel.element.querySelectorAll('button')).find(
      (button) => button.textContent === 'firstperson',
    )
    cycle!.click()
    expect(panel.getState().cameraMode).toBe('thirdperson')

    invalidateSettingsCache()
    expect(loadSettingsState().cameraMode).toBe('thirdperson')
  })
})

describe('SettingsPanel — key rebinding', () => {
  let panel: SettingsPanel

  beforeEach(() => {
    window.localStorage.clear()
    resetAllBindings()
    invalidateKeybindingCache()
    panel = new SettingsPanel()
    document.body.appendChild(panel.element)
  })

  afterEach(() => {
    panel.element.remove()
    window.localStorage.clear()
    resetAllBindings()
    invalidateKeybindingCache()
  })

  it('captures the next key press and binds it', () => {
    const chip = chipFor('interact')
    chip.click()
    expect(chip.textContent).toBe('Press a key…')

    window.dispatchEvent(keydown({ key: 'f', code: 'KeyF' }))

    expect(getPrimaryBinding('interact')?.code).toBe('KeyF')
    // The capture ended, so the chip shows the new key rather than still
    // claiming to listen.
    expect(chip.textContent).toBe('F')
  })

  it('does not let the captured key through to the game behind the panel', () => {
    chipFor('interact').click()
    const escaped: string[] = []
    // A listener bound the way the game binds them: on window, bubble phase.
    window.addEventListener('keydown', (event) => escaped.push(event.code))
    window.dispatchEvent(keydown({ key: 'f', code: 'KeyF' }))
    window.removeEventListener('keydown', escaped.push.bind(null) as unknown as EventListener)
    expect(escaped).toEqual([])
  })

  it('cancels on Escape without binding anything', () => {
    const chip = chipFor('interact')
    chip.click()
    window.dispatchEvent(keydown({ key: 'Escape', code: 'Escape' }))
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
    expect(chip.textContent).toBe('E')
  })

  it('asks before taking a key another action owns, and swaps on request', () => {
    chipFor('reload').click()
    window.dispatchEvent(keydown({ key: 'e', code: 'KeyE' }))

    // Nothing moved yet, and the row says why.
    expect(getPrimaryBinding('reload')?.code).toBe('KeyR')
    const row = document.querySelector<HTMLElement>('[data-keybind-row="reload"]')!
    expect(row.textContent).toContain('Pick up / interact')

    const swap = Array.from(row.querySelectorAll('button')).find((b) => b.textContent === 'Swap')
    expect(swap).toBeDefined()
    swap!.click()

    expect(getPrimaryBinding('reload')?.code).toBe('KeyE')
    // The loser is unbound, not quietly reset.
    expect(chipFor('interact').textContent).toBe('Unbound')
  })

  it('can keep both by cancelling the conflict offer', () => {
    chipFor('reload').click()
    window.dispatchEvent(keydown({ key: 'e', code: 'KeyE' }))
    const row = document.querySelector<HTMLElement>('[data-keybind-row="reload"]')!
    const keep = Array.from(row.querySelectorAll('button')).find((b) => b.textContent === 'Keep both')
    keep!.click()
    expect(getPrimaryBinding('reload')?.code).toBe('KeyR')
    expect(chipFor('reload').textContent).toBe('R')
  })

  it('restores one row from its own reset button', () => {
    chipFor('interact').click()
    window.dispatchEvent(keydown({ key: 'f', code: 'KeyF' }))
    expect(chipFor('interact').textContent).toBe('F')

    const row = document.querySelector<HTMLElement>('[data-keybind-row="interact"]')!
    const reset = Array.from(row.querySelectorAll('button')).find((b) => b.textContent === '↺')
    reset!.click()
    expect(chipFor('interact').textContent).toBe('E')
  })

  it('restores every default from the footer, settings included', () => {
    panel.getState()
    const invert = Array.from(panel.element.querySelectorAll('button')).find(
      (button) => button.textContent === 'OFF',
    )
    invert!.click()
    expect(panel.getState().invertMouseY).toBe(true)

    chipFor('interact').click()
    window.dispatchEvent(keydown({ key: 'f', code: 'KeyF' }))

    const restore = Array.from(panel.element.querySelectorAll('button')).find(
      (button) => button.textContent === 'Restore all defaults',
    )
    restore!.click()

    expect(panel.getState().invertMouseY).toBe(DEFAULT_SETTINGS.invertMouseY)
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
    invalidateSettingsCache()
    invalidateKeybindingCache()
    expect(loadSettingsState().invertMouseY).toBe(false)
  })

  it('fires onBack from the Done button', () => {
    let backs = 0
    panel.onBack(() => { backs += 1 })
    const done = Array.from(panel.element.querySelectorAll('button')).find((b) => b.textContent === 'Done')
    done!.click()
    expect(backs).toBe(1)
  })

  it('stands the capture down when the panel is rebuilt', () => {
    // THE leak. The capture listens on `window` in the capture phase, and the
    // rebuilds (setState from MainMenu, a tab switch) used to leave it mounted
    // against rows that no longer exist — the next keypress was swallowed, and
    // a binding could be written after the player had left the screen.
    chipFor('interact').click()
    panel.setState({ ...DEFAULT_SETTINGS })

    window.dispatchEvent(keydown({ key: 'f', code: 'KeyF' }))

    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
  })

  it('stands the capture down when the panel is destroyed', () => {
    chipFor('interact').click()
    panel.destroy()

    window.dispatchEvent(keydown({ key: 'f', code: 'KeyF' }))

    // The rows are gone with the element; what must NOT happen is a binding
    // written after the panel that was editing it was torn down.
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
    expect(panel.element.querySelector('[data-keybind-row]')).toBeNull()
  })
})

describe('SettingsPanel — honest video controls', () => {
  let panel: SettingsPanel

  beforeEach(() => {
    window.localStorage.clear()
    resetAllBindings()
    invalidateSettingsCache()
    invalidateKeybindingCache()
    panel = new SettingsPanel({ ...DEFAULT_SETTINGS, graphicsLook: 'ps2' })
    document.body.appendChild(panel.element)
    panel.element.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      if (button.textContent === 'Visual style') button.click()
    })
  })

  afterEach(() => {
    panel.element.remove()
    window.localStorage.clear()
    invalidateSettingsCache()
  })

  /**
   * The range slider of the row whose label reads exactly `label`.
   *
   * By the ROW, not by "every range input in the panel": the panel has
   * several sliders and they are disabled for different reasons, so a
   * blanket assertion about all of them says less than it looks like it
   * says.
   */
  function pixelTuningSlider(label: string): HTMLInputElement {
    const row = Array.from(panel.element.querySelectorAll<HTMLElement>('div')).find((candidate) => {
      const wrapper = candidate.firstElementChild as HTMLElement | null
      const labelEl = wrapper?.firstElementChild as HTMLElement | null
      return labelEl?.textContent === label
    })
    const slider = row?.querySelector<HTMLInputElement>('input[type="range"]')
    if (!slider) throw new Error(`no range slider in row "${label}"`)
    return slider
  }

  it('disables the pixel tuning the look does not read', () => {
    // A control that visibly changes nothing is worse than no control. Only
    // the Crunchy LOOK's material declares the pixel/colour/dither uniforms,
    // so the rows are dim and inert under every other look. (The enable
    // condition used to key off the deleted renderPipelineMode 'Crunchy'
    // style — a second owner of the same decision that the pipeline never
    // read; graphicsLook is the look that actually switches the material.)
    //
    // The PIXEL tuning sliders, by their rows. Scoped on purpose: the panel
    // has other range sliders now (the adaptive-resolution scale), and they
    // are disabled for their OWN reason - there is no render pipeline behind
    // a unit test. A blanket "every slider in the panel" assertion would be
    // asserting about a control this test is not about, and it would pass
    // for the wrong reason the moment one of them was live.
    expect(pixelTuningSlider('Pixel size').disabled).toBe(true)
    expect(pixelTuningSlider('Colour bits').disabled).toBe(true)
  })

  it('enables the same tuning under the Crunchy look, the one that reads the uniforms', () => {
    const crunchyPanel = new SettingsPanel({ ...DEFAULT_SETTINGS, graphicsLook: 'crunchy' })
    document.body.appendChild(crunchyPanel.element)
    try {
      crunchyPanel.element.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
        if (button.textContent === 'Visual style') button.click()
      })
      const sliderIn = (label: string): HTMLInputElement => {
        const row = Array.from(crunchyPanel.element.querySelectorAll<HTMLElement>('div')).find((candidate) => {
          const wrapper = candidate.firstElementChild as HTMLElement | null
          const labelEl = wrapper?.firstElementChild as HTMLElement | null
          return labelEl?.textContent === label
        })
        const slider = row?.querySelector<HTMLInputElement>('input[type="range"]')
        if (!slider) throw new Error(`no range slider in row "${label}"`)
        return slider
      }
      expect(sliderIn('Pixel size').disabled).toBe(false)
      expect(sliderIn('Colour bits').disabled).toBe(false)
    } finally {
      crunchyPanel.element.remove()
    }
  })
})
describe('SettingsPanel — returning player migration', () => {
  beforeEach(() => {
    window.localStorage.clear()
    invalidateSettingsCache()
  })

  afterEach(() => {
    window.localStorage.clear()
    invalidateSettingsCache()
  })

  it('migrates a pre-revamp blob: the survivors land, the dead fields stay dead', () => {
    // A blob written by the build BEFORE the revamp carries the five fields
    // that were stored and read by nothing (graphicsQuality, frameRateLimit,
    // motionBlur, bloom, vSync). They are gone from the state, so a returning
    // player must arrive with the surviving preferences intact and the dead
    // ones neither resurrected nor able to shadow a default.
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({
      graphicsQuality: 'Ultra',
      frameRateLimit: 120,
      motionBlur: true,
      bloom: true,
      vSync: false,
      joystickStyle: 'Dynamic',
      touchSensitivity: 1.5,
      masterVolume: 0.4,
      renderPipelineMode: 'Pixelated',
    }))
    invalidateSettingsCache()

    const state = loadSettingsState()
    // Surviving fields carried through.
    expect(state.joystickStyle).toBe('Dynamic')
    expect(state.touchSensitivity).toBeCloseTo(1.5, 6)
    expect(state.masterVolume).toBeCloseTo(0.4, 6)
    // Removed fields are inert: absent from the state, not defaulted from it.
    // renderPipelineMode joined them in the 2026-12-12 super-fix (dead blob
    // write, duplicated graphicsLook) — a pre-deletion blob must not
    // resurrect it either.
    const raw = state as unknown as Record<string, unknown>
    expect(raw.renderPipelineMode).toBeUndefined()
    expect(raw.graphicsQuality).toBeUndefined()
    expect(raw.frameRateLimit).toBeUndefined()
    expect(raw.motionBlur).toBeUndefined()
    expect(raw.bloom).toBeUndefined()
    expect(raw.vSync).toBeUndefined()
    // And the NEW fields get their defaults rather than nothing.
    expect(state.mouseSensitivity).toBe(DEFAULT_SETTINGS.mouseSensitivity)
    expect(state.invertMouseY).toBe(DEFAULT_SETTINGS.invertMouseY)
  })

  it('falls back to the factory settings for a corrupt blob', () => {
    window.localStorage.setItem('nexus-settings-v1', '{not json')
    invalidateSettingsCache()
    expect(loadSettingsState()).toEqual(DEFAULT_SETTINGS)
  })
})