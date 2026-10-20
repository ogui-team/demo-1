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

// File: test/client/ui/CharacterLock.test.ts
//
// A LOCKED CHARACTER MUST NOT BE WRITTEN
// ======================================
// A character is editable until it has been played, and the server owns that fact. The
// interesting half is entirely client-side, because that is where the silent failure lived:
//
//   `MultiplayerRuntimeCoordinator.stageOwnedCharacter` reads the sheet from localStorage and
//   posts it as the seed. If a read-only allocator still WROTE its edited copy on confirm, then
//   every join re-posted an edit the server refuses, the coordinator wrote the server's sheet
//   back, and the player watched their character snap back every single time they pressed the
//   button.
//
// Disabling the controls prevents that by convention. Refusing the write makes it impossible —
// which is the difference between a UI pattern and a rule. These cases pin the rule; the
// disabled attributes are asserted too, because a control that looks live and does nothing is
// indistinguishable from a broken one.

import { describe, expect, it, beforeEach } from 'vitest'

import {
  AureliaAttributeAllocator,
  clearFrontierCharacterProfile,
  isFrontierCharacterLocked,
  loadFrontierCharacterProfile,
  saveFrontierCharacterProfile,
  setFrontierCharacterLocked,
} from '../../../client/src/4-runtime/ui/AureliaAttributeAllocator'
import { FRONTIER_ARCHETYPES } from '../../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts'

function commit(sheet: Partial<Parameters<typeof saveFrontierCharacterProfile>[0]>): void {
  saveFrontierCharacterProfile({
    version: 2,
    name: 'Aurelia',
    archetypeId: 'vanguard',
    allocation: { ...FRONTIER_ARCHETYPES.vanguard.baseAllocation },
    hardcore: false,
    jobId: 'neutral',
    gender: 'neutral',
    createdAtMs: 1,
    sessionId: 'test',
    ...sheet,
  } as Parameters<typeof saveFrontierCharacterProfile>[0])
}

function controls(allocator: AureliaAttributeAllocator): Array<HTMLInputElement | HTMLButtonElement> {
  const root = allocator.getElement()
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLInputElement | HTMLButtonElement>('button, input'))
}

describe('the lock cache', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('round-trips', () => {
    expect(isFrontierCharacterLocked()).toBe(false)
    setFrontierCharacterLocked(true)
    expect(isFrontierCharacterLocked()).toBe(true)
    setFrontierCharacterLocked(false)
    expect(isFrontierCharacterLocked()).toBe(false)
  })

  it('is CLEARED by "new character", or a discarded sheet leaves a read-only screen', () => {
    // The one way this cache can be wrong. An admin panel "new character" removes the sheet; if
    // the lock stayed behind, the next screen would open read-only explaining that a character
    // which no longer exists cannot be changed.
    setFrontierCharacterLocked(true)
    commit({ name: 'Aurelia' })
    clearFrontierCharacterProfile()

    expect(isFrontierCharacterLocked()).toBe(false)
    expect(loadFrontierCharacterProfile()).toBeNull()
  })

  it('defaults to unlocked when storage is unavailable, rather than locking a player out', () => {
    // Absence of an answer is not an answer. A player who is merely offline must not get a
    // read-only sheet for a reason they cannot see or act on.
    const setItem = window.localStorage.setItem
    Object.defineProperty(window.localStorage, 'setItem', {
      configurable: true,
      value: () => { throw new Error('QuotaExceededError'); },
    })
    try {
      expect(() => setFrontierCharacterLocked(true)).not.toThrow()
      expect(isFrontierCharacterLocked()).toBe(false)
    } finally {
      Object.defineProperty(window.localStorage, 'setItem', { configurable: true, value: setItem })
    }
  })
})

describe('an unlocked allocator writes', () => {
  beforeEach(() => {
    window.localStorage.clear()
    commit({ name: 'Aurelia' })
  })

  it('persists the sheet on commit', () => {
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setName('Renamed')
    const written = allocator.commit()

    expect(written.name).toBe('Renamed')
    expect(loadFrontierCharacterProfile()?.name).toBe('Renamed')
    allocator.dispose()
  })

  it('leaves every control enabled', () => {
    const allocator = new AureliaAttributeAllocator('test')
    expect(controls(allocator).every((control) => !control.disabled)).toBe(true)
    allocator.dispose()
  })
})

describe('a locked allocator refuses to write', () => {
  beforeEach(() => {
    window.localStorage.clear()
    commit({ name: 'Aurelia', archetypeId: 'vanguard' })
  })

  it('does NOT persist an edited sheet — the rule, not the convention', () => {
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)
    allocator.setName('Renamed')

    const returned = allocator.commit()

    // THE ASSERTION THAT MATTERS. `setName` still mutates the in-memory view — that is what
    // keeps the control feeling alive if the lock is ever lifted mid-session — but nothing
    // reaches storage, so the next join cannot re-post it.
    expect(loadFrontierCharacterProfile()?.name).toBe('Aurelia')
    expect(returned.name).toBe('Aurelia')
    allocator.dispose()
  })

  it('returns the COMMITTED sheet, so a caller that displays it shows the real character', () => {
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)
    allocator.setName('Renamed')

    // Not the edited one. A screen that shows the return value would otherwise display
    // "Renamed" while the server holds "Aurelia" — two names on one screen.
    expect(allocator.commit().name).toBe('Aurelia')
    allocator.dispose()
  })

  it('disables EVERY interactive control, including the ones added after the lock was written', () => {
    // Named deliberately as a property of the SCREEN rather than a list of controls. The first
    // implementation disabled three remembered handles and left the attribute steppers, the
    // hardcore checkbox and the autofill button live — a player could permadeath-check and
    // re-roll points against a sheet the server refuses, and `commit()` silently discarded all
    // of it. Enumerating the handles is the bug; this asserts the rule instead.
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)

    const all = controls(allocator)
    expect(all.length).toBeGreaterThan(0)
    // The name field, both archetype and gender pickers, every attribute stepper, the hardcore
    // checkbox and autofill — one assertion, so a control added later is covered by default.
    expect(all.filter((control) => !control.disabled)).toEqual([])
    allocator.dispose()
  })

  it('disables the hardcore checkbox specifically', () => {
    // Spelled out because it is the one that matters most: `hardcore` is permadeath, and a
    // checkbox the player can tick on a character that cannot be changed is the most
    // believable-looking lie in the panel.
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)

    const hardcore = controls(allocator).find((control) => control instanceof HTMLInputElement && control.type === 'checkbox')
    expect(hardcore, 'the hardcore checkbox should exist').toBeDefined()
    expect(hardcore?.disabled).toBe(true)
    allocator.dispose()
  })

  it('states WHY, because a dead control with no explanation reads as a bug', () => {
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)

    const root = allocator.getElement()
    const notice = root?.querySelector('.aurelia-lock-notice')
    expect(notice).not.toBeNull()
    expect(notice?.textContent).toMatch(/cannot be changed/i)
    allocator.dispose()
  })

  it('adopts the committed sheet on the way in, so the screen is not already showing the rejected edit', () => {
    // Otherwise the player sees their edit for a moment and then watches it vanish — two
    // different characters on one screen, which is worse than either.
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setName('Renamed')
    allocator.setLocked(true)

    expect(allocator.getProfile().name).toBe('Aurelia')
    allocator.dispose()
  })

  it('re-enables and removes the notice when the lock is lifted', () => {
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)
    allocator.setLocked(false)

    expect(allocator.isLocked()).toBe(false)
    expect(controls(allocator).every((control) => !control.disabled)).toBe(true)
    expect(allocator.getElement()?.querySelector('.aurelia-lock-notice')).toBeNull()
    allocator.dispose()
  })

  it('is idempotent, so a second setLocked(true) does not stack notices', () => {
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)
    allocator.setLocked(true)
    allocator.setLocked(true)

    expect(allocator.getElement()?.querySelectorAll('.aurelia-lock-notice').length).toBe(1)
    allocator.dispose()
  })

  it('writes again once unlocked — the lock is not permanent damage', () => {
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)
    allocator.setLocked(false)
    allocator.setName('Renamed')
    allocator.commit()

    expect(loadFrontierCharacterProfile()?.name).toBe('Renamed')
    allocator.dispose()
  })

  it('falls back to the edited sheet when there is no committed sheet at all', () => {
    // The only branch where `commit()` on a locked allocator returns something the player typed.
    // It cannot be persisted, so the alternative is returning an empty sheet and losing the
    // name — worse, and the case cannot arise in play anyway, since a lock implies a character
    // and a character implies a committed sheet.
    window.localStorage.clear()
    const allocator = new AureliaAttributeAllocator('test')
    allocator.setLocked(true)
    allocator.setName('Renamed')

    expect(allocator.commit().name).toBe('Renamed')
    allocator.dispose()
  })
})