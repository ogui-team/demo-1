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
import {
  isSkillTreeKey,
  isTorchToggleKey,
  isUnmodifiedKey,
} from '@engine/4-runtime/runtime/foundation/DebugKeyPredicates'
import {
  getPrimaryBinding,
  resetAllBindings,
  setBinding,
  invalidateKeybindingCache,
} from '@engine/0-foundation/foundation/KeybindingStore'

/**
 * The T-key split.
 *
 * Plain T used to be owned TWICE — the frontier skill tree opened on it and
 * the engine's debug torch toggled on it — so one press did both, with no
 * error and a comment in the skill panel insisting the key was free. These
 * tests pin the split so it cannot quietly re-merge:
 *
 *   plain T   → the skill tree (a player feature)
 *   Shift+T   → the torch (a debug binding — the debug half moves)
 *
 * And the predicate lives in a leaf module because `EngineBootstrapper`
 * cannot be collected by a test at all (it pulls the whole engine at module
 * scope — see `systemRegistration.test.ts`), so a rule defined there would
 * be a rule nothing could pin.
 */
function keyEvent(init: { key: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): KeyboardEvent {
  return new KeyboardEvent('keydown', init)
}

describe('the T-key split', () => {
  it('gives plain T to the skill tree', () => {
    expect(isSkillTreeKey(keyEvent({ key: 't' }))).toBe(true)
    expect(isSkillTreeKey(keyEvent({ key: 'T' }))).toBe(true)
  })

  it('refuses modified presses for the skill tree', () => {
    expect(isSkillTreeKey(keyEvent({ key: 'T', shiftKey: true }))).toBe(false)
    expect(isSkillTreeKey(keyEvent({ key: 't', ctrlKey: true }))).toBe(false)
    expect(isSkillTreeKey(keyEvent({ key: 't', metaKey: true }))).toBe(false)
    expect(isSkillTreeKey(keyEvent({ key: 't', altKey: true }))).toBe(false)
  })

  it('gives Shift+T to the torch', () => {
    expect(isTorchToggleKey(keyEvent({ key: 'T', shiftKey: true }))).toBe(true)
    expect(isTorchToggleKey(keyEvent({ key: 't', shiftKey: true }))).toBe(true)
  })

  it('never lets the torch claim plain T again', () => {
    expect(isTorchToggleKey(keyEvent({ key: 't' }))).toBe(false)
    expect(isTorchToggleKey(keyEvent({ key: 'T' }))).toBe(false)
  })

  it('never lets the torch claim the editor chords', () => {
    expect(isTorchToggleKey(keyEvent({ key: 't', shiftKey: true, ctrlKey: true }))).toBe(false)
    expect(isTorchToggleKey(keyEvent({ key: 't', shiftKey: true, metaKey: true }))).toBe(false)
  })

  it('is a total partition: every T press answers exactly one question', () => {
    // The property that was broken: both predicates answering the same press
    // is exactly the original bug, so assert it cannot happen for any T-ish
    // key state.
    const presses = [
      { key: 't' }, { key: 'T' },
      { key: 't', shiftKey: true }, { key: 'T', shiftKey: true },
      { key: 't', ctrlKey: true }, { key: 't', altKey: true },
    ]
    for (const press of presses) {
      const isSkill = isSkillTreeKey(keyEvent(press))
      const isTorch = isTorchToggleKey(keyEvent(press))
      expect(isSkill && isTorch, `both features claimed ${JSON.stringify(press)}`).toBe(false)
    }
  })

  it('ignores non-T keys entirely', () => {
    expect(isSkillTreeKey(keyEvent({ key: 'g' }))).toBe(false)
    expect(isTorchToggleKey(keyEvent({ key: 'g', shiftKey: true }))).toBe(false)
  })
})

describe('the skill-tree key is the BINDING, not a literal', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetAllBindings()
    invalidateKeybindingCache()
  })

  afterEach(() => {
    resetAllBindings()
    invalidateKeybindingCache()
    window.localStorage.clear()
  })

  it('follows a rebind, so the settings row and the handler cannot disagree', () => {
    // The defect this pins: `skill_tree` was registered as rebindable while
    // the handler answered to a hardcoded plain T. The chip moved, the touch
    // button moved, and the panel kept opening on a key that did nothing.
    expect(isSkillTreeKey(keyEvent({ key: 't', code: 'KeyT' }))).toBe(true)

    setBinding('skill_tree', 'KeyF')
    expect(getPrimaryBinding('skill_tree')?.code).toBe('KeyF')

    expect(isSkillTreeKey(keyEvent({ key: 'f', code: 'KeyF' }))).toBe(true)
    // The OLD key is gone, not kept as a shadow.
    expect(isSkillTreeKey(keyEvent({ key: 't', code: 'KeyT' }))).toBe(false)
  })

  it('keeps the torch on Shift+T whichever key the tree moves to', () => {
    setBinding('skill_tree', 'KeyF')
    // Shift+T stays the torch's; the tree no longer claims plain T at all.
    expect(isTorchToggleKey(keyEvent({ key: 'T', shiftKey: true, code: 'KeyT' }))).toBe(true)
    expect(isSkillTreeKey(keyEvent({ key: 'T', shiftKey: true, code: 'KeyT' }))).toBe(false)
  })
})

describe('isUnmodifiedKey', () => {
  it('is true only for a bare key', () => {
    expect(isUnmodifiedKey(keyEvent({ key: 'g' }))).toBe(true)
    expect(isUnmodifiedKey(keyEvent({ key: 'g', shiftKey: true }))).toBe(false)
    expect(isUnmodifiedKey(keyEvent({ key: 'g', ctrlKey: true }))).toBe(false)
    expect(isUnmodifiedKey(keyEvent({ key: 'g', metaKey: true }))).toBe(false)
    expect(isUnmodifiedKey(keyEvent({ key: 'g', altKey: true }))).toBe(false)
  })
})
