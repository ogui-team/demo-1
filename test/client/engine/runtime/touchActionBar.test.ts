import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  TOUCH_ACTION_BUTTONS,
  TOUCH_BAR_BUTTONS,
  TOUCH_SLOT_BUTTONS,
  dispatchTouchActionKey,
} from '@engine/4-runtime/runtime/foundation/touchActionBar'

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
 */
describe('touchActionBar — coverage', () => {
  it('covers every non-movement action the keyboard offers in play', () => {
    const ids = TOUCH_ACTION_BUTTONS.map((button) => button.id)
    expect(ids).toEqual([
      'menu', 'mode', 'map', 'score', 'reload', 'interact', 'sprint', 'crouch', 'admin',
    ])
  })

  it('exposes the movement keys NOWHERE in the bar — the sticks own those', () => {
    const movementKeys = ['w', 'a', 's', 'd', 'KeyW', 'KeyA', 'KeyS', 'KeyD']
    for (const button of TOUCH_BAR_BUTTONS) {
      expect(movementKeys).not.toContain(button.key)
      expect(movementKeys).not.toContain(button.code)
    }
  })

  it('offers the nine slot digits, because the keyboard offers nine', () => {
    expect(TOUCH_SLOT_BUTTONS).toHaveLength(9)
    expect(TOUCH_SLOT_BUTTONS.map((button) => button.code)).toEqual([
      'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9',
    ])
  })

  it('marks the edge-triggered actions as hold and the rest as tap', () => {
    const holds = TOUCH_BAR_BUTTONS.filter((button) => button.mode === 'hold').map((button) => button.id)
    expect(holds).toEqual(['score', 'sprint', 'crouch'])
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

    dispatchTouchActionKey(TOUCH_ACTION_BUTTONS[2], 'down') // MAP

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
    const sprint = TOUCH_ACTION_BUTTONS.find((button) => button.id === 'sprint')!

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

    dispatchTouchActionKey(TOUCH_ACTION_BUTTONS.find((b) => b.id === 'reload')!, 'down')
    window.removeEventListener('keydown', onKey)

    expect(seen).toEqual(['r:plain'])
  })
})
