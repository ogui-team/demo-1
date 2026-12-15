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

import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController'
import { invalidateSettingsCache } from '@engine/4-runtime/ui/SettingsPanel'
import {
  getBinding,
  invalidateKeybindingCache,
  resetAllBindings,
  setBinding,
} from '@engine/0-foundation/foundation/KeybindingStore'

/**
 * THE MOUSE SETTINGS
 * ==================
 * The panel has always offered "Invert Touchscreen Y-Axis"; the MOUSE had no
 * invert and no sensitivity at all, and `applyLookDelta` hardcoded
 * `this.rotationSpeed` with nothing to multiply it. These tests pin the two
 * ends of the wire the settings panel now writes through:
 *
 *   • the invert flag flips the SIGN of the pitch delta,
 *   • the sensitivity multiplies the per-pixel rate,
 *   • the pitch clamp survives both, because a look math that can leave the
 *     gimbal singularity is a look math that flips the screen upside down.
 *
 * `invalidateSettingsCache()` is part of the contract: `loadSettingsState`
 * caches its first read for the session, and the panel drops the cache when
 * it saves. Seeding storage without the drop would test the cache, not the
 * setting — and that is exactly how a control can be stored, read by
 * nothing, and look finished.
 */

const DEFAULT_ROTATION_SPEED = 0.003

function lookPitchAfter(settings: Record<string, unknown>, movementY: number): number {
  window.localStorage.setItem('nexus-settings-v1', JSON.stringify(settings))
  invalidateSettingsCache()

  const controller = new PlayController()
  controller.enable()
  ;(controller as any).mouseLocked = true
  ;(controller as any).applyLookDelta(0, movementY)
  return controller.getViewRotation().x
}

describe('PlayController — mouse settings', () => {
  beforeEach(() => {
    document.body.innerHTML = '<canvas></canvas>'
    window.localStorage.clear()
    invalidateSettingsCache()
    resetAllBindings()
    invalidateKeybindingCache()
  })

  afterEach(() => {
    window.localStorage.removeItem('nexus-settings-v1')
    invalidateSettingsCache()
    resetAllBindings()
    invalidateKeybindingCache()
  })

  it('turns down when the mouse moves down, with the factory settings', () => {
    const pitch = lookPitchAfter({}, 100)
    expect(pitch).toBeCloseTo(-100 * DEFAULT_ROTATION_SPEED, 6)
  })

  it('flips the vertical axis when the player inverts it', () => {
    const plain = lookPitchAfter({}, 100)
    const inverted = lookPitchAfter({ invertMouseY: true }, 100)
    expect(inverted).toBeCloseTo(100 * DEFAULT_ROTATION_SPEED, 6)
    expect(Math.sign(inverted)).toBe(-Math.sign(plain))
  })

  it('flips the horizontal axis on request, and yaw is unbounded', () => {
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({ invertMouseX: true }))
    invalidateSettingsCache()
    const controller = new PlayController()
    controller.enable()
    ;(controller as any).mouseLocked = true
    ;(controller as any).applyLookDelta(50, 0)
    expect(controller.getViewRotation().y).toBeCloseTo(50 * DEFAULT_ROTATION_SPEED, 6)
  })

  it('scales the turn with the sensitivity multiplier', () => {
    const doubled = lookPitchAfter({ mouseSensitivity: 2 }, 100)
    expect(doubled).toBeCloseTo(-100 * DEFAULT_ROTATION_SPEED * 2, 6)

    const halved = lookPitchAfter({ mouseSensitivity: 0.5 }, 100)
    expect(halved).toBeCloseTo(-100 * DEFAULT_ROTATION_SPEED * 0.5, 6)
  })

  it('keeps the mouse knobs off a touch-generated look delta', () => {
    // The look stick applies the touch sensitivity and the touch Y-invert
    // itself; `applyLookDelta` used to run the MOUSE sensitivity and invert
    // over the result a second time, so a mouse invert silently flipped the
    // touch stick and a 2x mouse sensitivity doubled touch look speed.
    window.localStorage.setItem(
      'nexus-settings-v1',
      JSON.stringify({ mouseSensitivity: 2, invertMouseY: true, invertMouseX: true }),
    )
    invalidateSettingsCache()

    const controller = new PlayController()
    controller.enable()
    // The touch path asks for the mouse settings NOT to be applied.
    ;(controller as any).applyLookDelta(100, 100, false)

    const rotation = controller.getViewRotation()
    expect(rotation.x).toBeCloseTo(-100 * DEFAULT_ROTATION_SPEED, 6)
    expect(rotation.y).toBeCloseTo(-100 * DEFAULT_ROTATION_SPEED, 6)
  })

  it('clamps the pitch even while inverted and sensitive', () => {
    // Straight past the horizon both ways: the clamp is the gimbal guard, and
    // an inverted axis must not become a route around it.
    const pitch = lookPitchAfter({ invertMouseY: true, mouseSensitivity: 3 }, 100000)
    expect(pitch).toBeLessThanOrEqual(Math.PI / 2.5 + 1e-9)
    expect(pitch).toBeGreaterThanOrEqual(-Math.PI / 2.5 - 1e-9)
  })

  it('reads the movement keys from the binding store', () => {
    const controller = new PlayController()
    controller.enable()

    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))
    expect(controller.getMovementInput().forward).toBe(true)
    controller.handleKeyUp(new KeyboardEvent('keyup', { key: 'w', code: 'KeyW' }))
    expect(controller.getMovementInput().forward).toBe(false)

    controller.handleKeyDown(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
    expect(controller.getMovementInput().jump).toBe(true)
    controller.handleKeyUp(new KeyboardEvent('keyup', { key: ' ', code: 'Space' }))

    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft' }))
    expect(controller.getMovementInput().sprint).toBe(true)
    controller.handleKeyUp(new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft' }))

    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'Control', code: 'ControlLeft' }))
    expect(controller.getMovementInput().crouch).toBe(true)
    controller.handleKeyUp(new KeyboardEvent('keyup', { key: 'Control', code: 'ControlLeft' }))
  })

  it('zeroes movement input while the movement lock is held (downed), look unaffected', () => {
    const controller = new PlayController()
    controller.enable()
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))
    expect(controller.getMovementInput().forward).toBe(true)

    controller.setMovementInputLock(true)
    const locked = controller.getMovementInput()
    expect(locked.forward).toBe(false)
    expect(locked.moveMagnitude).toBe(0)
    expect(controller.isMovementInputLocked()).toBe(true)

    controller.setMovementInputLock(false)
    expect(controller.getMovementInput().forward).toBe(true)
    controller.handleKeyUp(new KeyboardEvent('keyup', { key: 'w', code: 'KeyW' }))
  })

  it('fires a held action whose binding is a chord', () => {
    // A hold action rebound to a modifier combo used to be dead: `isActionActive`
    // skipped every combo carrying a modifier, so the chip read as a working
    // binding that never fired. The held state records the modifier too, so the
    // chord is answerable after all.
    setBinding('crouch', 'KeyR', { ctrl: true })
    const controller = new PlayController()
    controller.enable()

    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'Control', code: 'ControlLeft' }))
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true }))
    expect(getBinding('crouch')).toEqual([{ code: 'KeyR', ctrl: true }])
    expect(controller.getMovementInput().crouch).toBe(true)

    // Releasing the modifier ends the chord even with the key still held.
    controller.handleKeyUp(new KeyboardEvent('keyup', { key: 'Control', code: 'ControlLeft' }))
    expect(controller.getMovementInput().crouch).toBe(false)
  })

  it('routes the editor toggle through the binding store, not the literal P', () => {
    // PlayController had its own literal `p`/`P` branch dispatching the same
    // event as the router's store-routed handler, so rebinding the toggle away
    // from P left the old key still flipping the player into the editor.
    setBinding('editor_toggle', 'KeyF')
    const toggles: string[] = []
    const onToggle = () => toggles.push('toggle')
    window.addEventListener('ui:toggle-editor-play', onToggle)

    const controller = new PlayController()
    controller.enable()
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', cancelable: true }))
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', cancelable: true }))
    window.removeEventListener('ui:toggle-editor-play', onToggle)

    expect(toggles).toEqual(['toggle'])
  })
})
