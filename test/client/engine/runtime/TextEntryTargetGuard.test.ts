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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { isTextEntryTarget } from '@engine/0-foundation/foundation/Utils'

/**
 * A focused text field must own its own keys.
 *
 * THE BUG THIS GUARDS
 * -------------------
 * The `P` play/editor toggle in `UICompositionCoordinator` is registered as
 * `window.addEventListener('keydown', handler, true)` — the third argument is `true`,
 * so it runs in the CAPTURE phase. The event reaches a capture listener on `window`
 * BEFORE it reaches the input it is actually aimed at, which means the developer
 * console could not have protected itself: its own key handler calls
 * `stopPropagation()` on its input element, and by then `P` had already fired.
 *
 * The symptom was typing `p` into the console to run `posedebug`, and being thrown out
 * of the horde and into the editor. Not a layout bug, not a propagation bug, and not
 * anything the console could have fixed from where it listens.
 *
 * So the guard is a predicate, asked by the capture handler, on the event target. These
 * cases pin the predicate's edges, because a predicate that is too narrow leaves the
 * bug alive for one element type and a predicate that is too wide swallows keys the
 * engine should still see.
 */

describe('isTextEntryTarget', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('is false when nothing is focused at all', () => {
    document.body.innerHTML = ''
    expect(isTextEntryTarget()).toBe(false)
  })

  it('recognises an input, a textarea and a select', () => {
    for (const tag of ['input', 'textarea', 'select']) {
      const element = document.createElement(tag)
      document.body.appendChild(element)
      expect(isTextEntryTarget(element), tag).toBe(true)
    }
  })

  it('recognises a contenteditable element', () => {
    const element = document.createElement('div')
    element.setAttribute('contenteditable', 'true')
    document.body.appendChild(element)
    expect(isTextEntryTarget(element)).toBe(true)
  })

  it('is false for a button, a div and a canvas — the engine still needs those keys', () => {
    // The over-wide failure is as bad as the bug: a guard that also swallows keys
    // aimed at ordinary elements disables hotkeys for reasons nobody is looking at.
    for (const tag of ['button', 'div', 'canvas']) {
      const element = document.createElement(tag)
      document.body.appendChild(element)
      expect(isTextEntryTarget(element), tag).toBe(false)
    }
  })

  it('defaults to the focused element, which is what a keydown handler wants', () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    expect(document.activeElement).toBe(input)
    expect(isTextEntryTarget()).toBe(true)

    input.blur()
    expect(isTextEntryTarget()).toBe(false)
  })

  it('reads the event target, so it works during capture before focus settles', () => {
    // The whole point of passing the target rather than relying on activeElement: a
    // capture-phase handler runs before the field has necessarily become
    // document.activeElement, and the console focuses its input on a requestAnimationFrame
    // so there is a real window in which focus has not landed yet.
    const input = document.createElement('input')
    document.body.appendChild(input)
    const onWindowCapture = vi.fn((event: KeyboardEvent) => {
      if (isTextEntryTarget(event.target as Element | null)) return 'consumed by the field';
      return 'reached the hotkey handler';
    })
    window.addEventListener('keydown', onWindowCapture, true)
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }))
    } finally {
      window.removeEventListener('keydown', onWindowCapture, true)
    }
    expect(onWindowCapture).toHaveBeenCalled()
    expect(onWindowCapture.mock.results[0]?.value).toBe('consumed by the field')
  })
})
