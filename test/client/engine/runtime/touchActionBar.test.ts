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

import { describe, it, expect, vi, afterEach } from 'vitest'
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore'
import {
  TOUCH_BAR_BUTTONS,
  dispatchTouchActionKey,
  getTouchActionButtons,
  type TouchActionButton,
} from '@engine/4-runtime/runtime/foundation/touchActionBar'
import {
  invalidateKeybindingCache,
  resetAllBindings,
  swapBindings,
} from '@engine/0-foundation/foundation/KeybindingStore'

/**
 * The touch action bar: every non-movement key, as a button.
 *
 * The load-bearing property is that the buttons dispatch REAL key events to
 * the SAME listeners the keyboard drives — they are not a second
 * implementation of any action. That is what these tests pin:
 *
 *   1. the descriptor set covers the documented non-movement keys,
 *   2. a dispatch reaches BOTH a document-capture listener (the InputRouter's
 *      P/M handlers live there) and a window listener (the InputManager, the
 *      menu, the scoreboard) — the chain a real key travels,
 *   3. hold buttons release, and a release actually fires the keyup.
 *
 * NOTE ON THE API: the bar was rebuilt on the keybinding store, so the keys
 * now come from the player's LIVE bindings (`getPrimaryBinding`) rather than
 * literals in this file. `getTouchActionButtons()` resolves them per call;
 * `TOUCH_BAR_BUTTONS` is the same list captured once at import. These tests
 * therefore pin that the RESOLVED keys are the ones the live handlers read —
 * a rebinding UI that can hand the bar a key no handler listens for would
 * otherwise pass silently.
 */

/** The bindable actions, in the order they sit on the bar. */
const BINDABLE_IDS = [
  'mode_panel', 'map', 'scoreboard', 'inventory', 'skill_tree', 'editor_toggle',
  'reload', 'interact', 'sprint', 'crouch',
]

function byId(id: string): TouchActionButton {
  const found = getTouchActionButtons().find((button) => button.id === id)
  if (!found) throw new Error(`no touch button for ${id}`)
  return found
}

describe('touchActionBar — coverage', () => {
  it('covers every non-movement action the keyboard offers in play', () => {
    const bindable = getTouchActionButtons()
      .filter((button) => BINDABLE_IDS.includes(button.id))
      .map((button) => button.id)
    // The audit that produced this list checked each handler's real binding:
    // `i` (InventoryGridUI, document), `t` (SkillPanel, document), `p`
    // (editor/play toggle) — not a keymap wishlist. Inventory and skills were
    // the two the first pass missed; the brief named inventory explicitly.
    expect(bindable).toEqual(BINDABLE_IDS)
  })

  it('resolves every bindable action to the key its live handler reads', () => {
    // DEFAULT bindings, checked against the real handlers:
    //   mode_panel O, map M, scoreboard Tab, inventory I, skill_tree T,
    //   editor_toggle P, reload R, interact E, sprint Shift, crouch Control.
    expect(byId('inventory').code).toBe('KeyI')
    expect(byId('inventory').key).toBe('i')
    expect(byId('skill_tree').code).toBe('KeyT')
    expect(byId('skill_tree').key).toBe('t')
    expect(byId('editor_toggle').code).toBe('KeyP')
    expect(byId('editor_toggle').key).toBe('p')
    expect(byId('map').code).toBe('KeyM')
    expect(byId('scoreboard').code).toBe('Tab')
    expect(byId('reload').code).toBe('KeyR')
    expect(byId('interact').code).toBe('KeyE')
    expect(byId('sprint').code).toBe('ShiftLeft')
    expect(byId('crouch').code).toBe('ControlLeft')
  })

  it('emulates the keys the live handlers actually read', () => {
    // Spot-check the two the audit added against their real handlers:
    // InventoryGridUI binds `e.key === 'i'` on document; SkillPanel binds
    // `e.key === 't'` on document. Both are reached by a document-dispatched
    // bubbling event, which is what `dispatchTouchActionKey` sends.
    const seen: string[] = []
    const onKey = (event: KeyboardEvent) => seen.push(event.key)
    // Both panels bind on `document` — the same target the dispatcher uses.
    document.addEventListener('keydown', onKey)
    dispatchTouchActionKey(byId('inventory'), 'down')
    dispatchTouchActionKey(byId('skill_tree'), 'down')
    document.removeEventListener('keydown', onKey)
    expect(seen).toEqual(['i', 't'])
  })

  it('exposes the movement keys NOWHERE in the bar — the sticks own those', () => {
    const movementKeys = ['w', 'a', 's', 'd', 'KeyW', 'KeyA', 'KeyS', 'KeyD']
    for (const button of TOUCH_BAR_BUTTONS) {
      expect(movementKeys).not.toContain(button.key)
      expect(movementKeys).not.toContain(button.code)
    }
  })

  it('offers the nine slot digits, because the keyboard offers nine', () => {
    const slots = TOUCH_BAR_BUTTONS.filter((button) => button.id.startsWith('slot'))
    expect(slots).toHaveLength(9)
    expect(slots.map((button) => button.code)).toEqual([
      'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9',
    ])
  })

  it('renders an unbound slot inert instead of re-hardcoding its digit', () => {
    // The `?? \`Digit${digit}\`` fallback this replaced re-stated the factory
    // keys the store already owns, and gave slots a second unbound rule:
    // unbinding slot 3 left the bar drawing a live-looking "3" whose synthetic
    // keydown the toolbar then refused — a control that visibly does nothing.
    resetAllBindings()
    swapBindings('slot_3', 'slot_7', 'Digit7')
    const unbound = getTouchActionButtons().find((button) => button.id === 'slot7')!
    expect(unbound.code).toBe('')
    expect(unbound.key).toBe('')
    expect(unbound.title).toContain('Unbound')
    resetAllBindings()
    invalidateKeybindingCache()
  })

  it('marks the edge-triggered actions as hold and the rest as tap', () => {
    const holds = TOUCH_BAR_BUTTONS.filter((button) => button.mode === 'hold').map((button) => button.id)
    expect(holds).toEqual(['scoreboard', 'sprint', 'crouch'])
  })

  it('bookends the bar with MENU and ADMIN, whose keys are not rebindable', () => {
    // Escape closes every menu and F1 opens the admin panel; a player who
    // unbound either would have no way back.
    const menu = byId('menu')
    const admin = byId('admin')
    expect(menu.key).toBe('Escape')
    expect(menu.code).toBe('Escape')
    expect(admin.key).toBe('F1')
    expect(admin.code).toBe('F1')
  })

  it('every bindable button satisfies the store matcher its handler reads', () => {
    // THE seam between the bar and the live handlers. Since the keybinding
    // store landed, every gameplay key handler gates on
    // `isActionBindingActive(event, actionId)` — so a button is only live if
    // the event it dispatches satisfies that matcher. This walks every
    // bindable button, builds the event the dispatcher WOULD build, and asks
    // the real matcher. A rebinding UI that changes a default code, or a
    // button whose key/code pair drifts, fails HERE rather than producing a
    // button that presses and does nothing.
    for (const id of BINDABLE_IDS) {
      const button = byId(id)
      const event = { code: button.code, key: button.key }
      expect(
        isActionBindingActive(event, id),
        `the ${id} button (key=${button.key} code=${button.code}) does not satisfy the binding matcher`,
      ).toBe(true)
    }
  })

  it('gives every button both a key and a code, because handlers read both', () => {
    for (const button of TOUCH_BAR_BUTTONS) {
      expect(button.key.length).toBeGreaterThan(0)
      expect(button.code.length).toBeGreaterThan(0)
    }
  })
})

describe('touchActionBar — dispatch reaches the live key chain', () => {
  const documentSeen: KeyboardEvent[] = []
  const windowSeen: KeyboardEvent[] = []
  const onDocumentCapture = (event: KeyboardEvent) => { documentSeen.push(event) }
  const onWindow = (event: KeyboardEvent) => { windowSeen.push(event) }

  afterEach(() => {
    document.removeEventListener('keydown', onDocumentCapture, true)
    window.removeEventListener('keydown', onWindow)
    document.removeEventListener('keyup', onDocumentCapture, true)
    window.removeEventListener('keyup', onWindow)
    documentSeen.length = 0
    windowSeen.length = 0
  })

  it('reaches a document-capture listener AND a window listener', () => {
    // THE chain. The InputRouter's P/M handlers are bound on `document` in
    // the capture phase; the InputManager (routed chain), the menu, the
    // scoreboard and the admin panel are all on `window`. A dispatch on
    // `window` would reach only the second group — the M key would be dead.
    document.addEventListener('keydown', onDocumentCapture, true)
    window.addEventListener('keydown', onWindow)

    dispatchTouchActionKey(byId('map'), 'down')

    expect(documentSeen).toHaveLength(1)
    expect(windowSeen).toHaveLength(1)
    expect(documentSeen[0].key).toBe('m')
    expect(documentSeen[0].code).toBe('KeyM')
    expect(windowSeen[0].key).toBe('m')
    // Not a repeat: the handlers that gate on it are gating on an OS
    // auto-repeat, which a finger tap is not.
    expect(documentSeen[0].repeat).toBe(false)
    expect(documentSeen[0].bubbles).toBe(true)
    expect(documentSeen[0].cancelable).toBe(true)
  })

  it('fires keydown on press and keyup on release for a hold button', () => {
    const keyupSpy = vi.fn()
    window.addEventListener('keyup', keyupSpy)
    const sprint = byId('sprint')

    dispatchTouchActionKey(sprint, 'down')
    dispatchTouchActionKey(sprint, 'up')

    expect(keyupSpy).toHaveBeenCalledTimes(1)
    expect(keyupSpy.mock.calls[0][0].key).toBe('Shift')
    expect(keyupSpy.mock.calls[0][0].code).toBe('ShiftLeft')
  })

  it('carries the synthetic events off the keys the handlers gate on', () => {
    const seen: string[] = []
    const onKey = (event: KeyboardEvent) => {
      // The P-toggle and the editor command guard drop events with
      // modifiers; a plain tap must not be one of those.
      seen.push(`${event.key}:${event.ctrlKey ? 'ctrl' : 'plain'}`)
    }
    window.addEventListener('keydown', onKey)

    dispatchTouchActionKey(byId('reload'), 'down')
    window.removeEventListener('keydown', onKey)

    expect(seen).toEqual(['r:plain'])
  })
})
