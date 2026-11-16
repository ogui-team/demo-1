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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger'

import {
  KEYBINDING_ACTIONS,
  describeBinding,
  describeCombo,
  findConflicts,
  getBinding,
  getKeybindingAction,
  getPrimaryBinding,
  invalidateKeybindingCache,
  isActionBindingActive,
  keyCapForAction,
  keyForCode,
  labelForCode,
  loadKeybindingMap,
  resetAllBindings,
  resetBinding,
  setBinding,
  swapBindings,
} from '@engine/0-foundation/foundation/KeybindingStore'

/**
 * THE BINDING STORE
 * =================
 * The panel edits bindings; every handler reads them from here. The two
 * halves of that contract are pinned below: the STORE (defaults, merge,
 * persistence, conflicts) and the MATCHER (which keydown counts as a press).
 *
 * The matcher's modifier rule is the load-bearing one. A binding of plain E
 * must NOT fire on Ctrl+E — otherwise every browser shortcut the game
 * suppresses also triggers the game action behind it, which is exactly how
 * "crouch held while interacting" opens the browser's search bar AND picks
 * the item up.
 */

function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
}

describe('KeybindingStore — registry', () => {
  it('gives every action a factory binding, a label and a description', () => {
    for (const action of KEYBINDING_ACTIONS) {
      expect(action.defaults.length, `${action.id} has no default binding`).toBeGreaterThan(0)
      expect(action.label.length).toBeGreaterThan(0)
      expect(action.description.length).toBeGreaterThan(0)
      for (const combo of action.defaults) {
        expect(combo.code.length).toBeGreaterThan(0)
      }
    }
  })

  it('uses unique action ids', () => {
    const ids = KEYBINDING_ACTIONS.map((action) => action.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('ships the documented defaults for the actions the brief names', () => {
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
    expect(getPrimaryBinding('reload')?.code).toBe('KeyR')
    expect(getPrimaryBinding('jump')?.code).toBe('Space')
    expect(getPrimaryBinding('sprint')?.code).toBe('ShiftLeft')
    expect(getPrimaryBinding('crouch')?.code).toBe('ControlLeft')
    expect(getPrimaryBinding('physgun')?.code).toBe('KeyG')
    expect(getPrimaryBinding('physgun')?.shift).toBe(true)
    expect(getPrimaryBinding('inventory')?.code).toBe('KeyI')
    expect(getPrimaryBinding('skill_tree')?.code).toBe('KeyT')
    expect(getPrimaryBinding('editor_toggle')?.code).toBe('KeyP')
    expect(getPrimaryBinding('map')?.code).toBe('KeyM')
    expect(getPrimaryBinding('scoreboard')?.code).toBe('Tab')
  })

  it('resolves unknown ids to null rather than throwing', () => {
    expect(getKeybindingAction('no_such_action')).toBeNull()
    expect(getBinding('no_such_action')).toEqual([])
    expect(describeBinding('no_such_action')).toBe('Unbound')
  })

  it('labels keys the way the panel shows them', () => {
    expect(labelForCode('KeyE')).toBe('E')
    expect(labelForCode('Space')).toBe('Space')
    expect(labelForCode('ControlLeft')).toBe('Left Ctrl')
    expect(labelForCode('Digit4')).toBe('4')
    expect(describeCombo({ code: 'KeyG', shift: true })).toBe('Shift + G')
    expect(describeBinding('sprint')).toBe('Left Shift / Right Shift')
    // The `key` half a synthetic event needs: 'e' for KeyE, ' ' for Space.
    expect(keyForCode('KeyE')).toBe('e')
    expect(keyForCode('Space')).toBe(' ')
  })

})

describe('KeybindingStore — matcher', () => {
  it('matches a press on the bound code', () => {
    expect(isActionBindingActive(keydown({ key: 'e', code: 'KeyE' }), 'interact')).toBe(true)
    expect(isActionBindingActive(keydown({ key: 'r', code: 'KeyR' }), 'reload')).toBe(true)
  })

  it('ignores a press on any other key', () => {
    expect(isActionBindingActive(keydown({ key: 'q', code: 'KeyQ' }), 'interact')).toBe(false)
  })

  it('falls back to the event key when the event carries no code', () => {
    // Synthetic and exotic events. The touch bar sets both; some tests and
    // older dispatchers set only `key`.
    const noCode = keydown({ key: 'e' })
    Object.defineProperty(noCode, 'code', { value: '' })
    expect(isActionBindingActive(noCode, 'interact')).toBe(true)
  })

  it('honours a required modifier — Shift+G is the physgun, plain G is not', () => {
    expect(isActionBindingActive(keydown({ key: 'G', code: 'KeyG', shiftKey: true }), 'physgun')).toBe(true)
    expect(isActionBindingActive(keydown({ key: 'g', code: 'KeyG' }), 'physgun')).toBe(false)
  })

  it('refuses a modified press for an unmodified binding', () => {
    // Ctrl+E is a crouch-held interact. The game action must NOT fire: the
    // browser shortcut behind it is suppressed, and two things must not
    // happen at once.
    expect(isActionBindingActive(keydown({ key: 'e', code: 'KeyE', ctrlKey: true }), 'interact')).toBe(false)
    expect(isActionBindingActive(keydown({ key: 'E', code: 'KeyE', shiftKey: true }), 'interact')).toBe(false)
    expect(isActionBindingActive(keydown({ key: 'e', code: 'KeyE', altKey: true }), 'interact')).toBe(false)
  })

  it('matches either Shift for the sprint binding, and both hold', () => {
    expect(isActionBindingActive(keydown({ key: 'Shift', code: 'ShiftLeft' }), 'sprint')).toBe(true)
    expect(isActionBindingActive(keydown({ key: 'Shift', code: 'ShiftRight' }), 'sprint')).toBe(true)
  })
})

describe('KeybindingStore — mutation and persistence', () => {
  beforeEach(() => {
    window.localStorage.clear()
    invalidateKeybindingCache()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    resetAllBindings()
    invalidateKeybindingCache()
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it('round-trips a rebind through storage', () => {
    const outcome = setBinding('interact', 'KeyF')
    expect(outcome.status).toBe('bound')
    expect(describeBinding('interact')).toBe('F')

    invalidateKeybindingCache()
    expect(getPrimaryBinding('interact')?.code).toBe('KeyF')

    const raw = window.localStorage.getItem('nexus-keybindings-v1')
    expect(raw).toContain('KeyF')
  })

  it('reports a conflict instead of silently stealing the key', () => {
    const outcome = setBinding('reload', 'KeyE')
    expect(outcome.status).toBe('conflict')
    if (outcome.status === 'conflict') {
      expect(outcome.conflictActionId).toBe('interact')
    }
    // Nothing moved until the caller decided.
    expect(getPrimaryBinding('reload')?.code).toBe('KeyR')
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
  })

  it('swaps the conflicting action out when the caller asks', () => {
    setBinding('reload', 'KeyE')
    swapBindings('reload', 'interact', 'KeyE')
    expect(getPrimaryBinding('reload')?.code).toBe('KeyE')
    // The loser is UNBOUND, not reset to its default: the player chose where
    // the key went, and silently restoring E to interact would hand it back a
    // key it just lost.
    expect(getBinding('interact')).toEqual([])
    expect(describeBinding('interact')).toBe('Unbound')
  })

  it('keeps an unbound action unbound through a reload of the store', () => {
    // The deliberate UNBOUND state, reached the way the panel reaches it: a
    // swap takes the combo off the loser. An empty list must survive a reload
    // rather than being silently re-filled from the defaults, or "unbind"
    // would be impossible.
    swapBindings('mount', 'interact', 'KeyE')
    expect(getBinding('mount')).toEqual([{ code: 'KeyE' }])
    expect(getBinding('interact')).toEqual([])

    // The reload is the point of the case, so it has to actually happen: drop
    // the cache (what `invalidateKeybindingCache` is for) and read the map
    // back, which re-reads storage rather than returning what the mutator just
    // wrote into memory. Then assert the STORED blob itself, because a map read
    // back through a cache that was never dropped is a test against the cache,
    // not against persistence — it stays green if `persist` fails to write.
    invalidateKeybindingCache()
    expect(loadKeybindingMap().interact).toEqual([])
    expect(loadKeybindingMap().mount).toEqual([{ code: 'KeyE' }])
    const stored = JSON.parse(window.localStorage.getItem('nexus-keybindings-v1') ?? '{}')
    expect(stored.bindings.interact).toEqual([])
    expect(stored.bindings.mount).toEqual([{ code: 'KeyE' }])
  })

  it('restores one action and every action to the factory settings', () => {
    setBinding('interact', 'KeyF')
    resetBinding('interact')
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')

    setBinding('reload', 'KeyF')
    expect(getPrimaryBinding('reload')?.code).toBe('KeyF')
    resetAllBindings()
    expect(getPrimaryBinding('reload')?.code).toBe('KeyR')
  })

  it('merges the defaults for a stored map from an older build', () => {
    // A store written before an action existed. The new action must arrive
    // bound, and the stored ones must survive.
    window.localStorage.setItem(
      'nexus-keybindings-v1',
      JSON.stringify({ version: 1, bindings: { interact: [{ code: 'KeyF' }] } }),
    )
    invalidateKeybindingCache()
    expect(getPrimaryBinding('interact')?.code).toBe('KeyF')
    expect(getPrimaryBinding('reload')?.code).toBe('KeyR')
  })

  it('makes an unknown stored action observable rather than dropping it silently', () => {
    window.localStorage.setItem(
      'nexus-keybindings-v1',
      JSON.stringify({ version: 1, bindings: { teleport_to_moon: [{ code: 'KeyY' }] } }),
    )
    invalidateKeybindingCache()
    // The LOAD is what merges; without a read the store never looks.
    loadKeybindingMap()
    // The warning goes through the central EngineLogger now; its ring buffer
    // is the testable view of what was said (a raw console spy would also
    // race the logger's one-second dedup window across suites).
    expect(getEngineLogger().getRecentLogs(8).some((line) => line.includes('teleport_to_moon'))).toBe(true)
    // And the defaults are all still there.
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
  })

  it('falls back to the defaults for a corrupt store', () => {
    window.localStorage.setItem('nexus-keybindings-v1', '{not json')
    invalidateKeybindingCache()
    expect(getPrimaryBinding('interact')?.code).toBe('KeyE')
  })

  it('lists the actions holding a key, so the panel can offer a swap', () => {
    const conflicts = findConflicts('KeyE', {}, 'reload')
    expect(conflicts.map((action) => action.id)).toEqual(['interact'])
    expect(findConflicts('KeyQ', {}, 'reload')).toEqual([])
  })

  it('renders the prompt key cap from the live binding, in ONE rule', () => {
    // Three prompts used to carry this rule each (PickupSystem, the world
    // billboard, the loot panel). One shared helper means a change to the
    // fallback or the clip cannot leave them showing three different caps.
    expect(keyCapForAction('interact')).toBe('E')
    setBinding('interact', 'KeyJ')
    expect(keyCapForAction('interact')).toBe('J')

    // Unbound reads as an em dash, not as the old hardcoded key.
    swapBindings('reload', 'interact', 'KeyJ')
    expect(getBinding('interact')).toEqual([])
    expect(keyCapForAction('interact')).toBe('—')

    // A wide label is clipped rather than overflowing the cap it is drawn in.
    setBinding('interact', 'CapsLock')
    expect(keyCapForAction('interact')).toBe('Caps L')
  })

  it('treats binding the key an action already holds as a no-op', () => {
    expect(setBinding('interact', 'KeyE').status).toBe('noop')
  })

  it('refuses an empty capture and an unknown action', () => {
    expect(setBinding('interact', '').status).toBe('invalid')
    expect(setBinding('no_such_action', 'KeyE').status).toBe('invalid')
  })
})
