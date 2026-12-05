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
import { gameBus } from '@engine/1-kernel/core/EventBus'
import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController'
import { TOUCH_BAR_BUTTONS } from '@engine/4-runtime/runtime/foundation/touchActionBar'
import { invalidateSettingsCache } from '@engine/4-runtime/ui/SettingsPanel'
import { initCamera } from '@engine/2-systems/render/Camera'

/**
 * The on-screen touch controls, built for real.
 *
 * The auto-detection only shows this DOM on a touch-capable device, so the
 * way to reach it in a headless suite is the `?touch=1` override the
 * controller reads at construction — the same override a developer on a mouse
 * uses to verify the touch path without a device farm.
 *
 * These tests cover what the pure modules cannot: that the buttons actually
 * dispatch their keys through the live controller, that a hold button
 * releases, and that a teardown mid-press does not leave a stuck key.
 */

/** jsdom lacks setPointerCapture; the real handlers call it on press. */
function installPointerCapturePolyfill(): void {
  if (!(Element.prototype as any).setPointerCapture) {
    (Element.prototype as any).setPointerCapture = () => {};
    (Element.prototype as any).releasePointerCapture = () => {};
  }
}

/** A touch pointer event with a pointerType jsdom will not invent. */
function touchPointerEvent(type: string, target: EventTarget): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerType', { value: 'touch' });
  Object.defineProperty(event, 'pointerId', { value: 7 });
  Object.defineProperty(event, 'clientX', { value: 100 });
  Object.defineProperty(event, 'clientY', { value: 600 });
  void target
  return event
}

describe('PlayController touch controls (?touch=1)', () => {
  let controller: PlayController

  beforeEach(() => {
    installPointerCapturePolyfill()
    window.history.replaceState({}, '', '/?touch=1')
    document.body.innerHTML = ''
  })

  afterEach(() => {
    controller?.disable()
    window.history.replaceState({}, '', '/')
    document.body.innerHTML = ''
  })

  it('builds the sticks, the action bar and every non-movement key', () => {
    controller = new PlayController()
    controller.enable()

    const bar = document.querySelector<HTMLDivElement>('[data-hud-touch="action-bar"]')
    // The bar is discoverable by id AND by its buttons' own data attributes,
    // so a layout change cannot silently drop one.
    expect(bar).not.toBeNull()
    for (const button of TOUCH_BAR_BUTTONS) {
      const el = document.querySelector<HTMLButtonElement>(`[data-touch-action="${button.id}"]`)
      expect(el, `missing touch button for ${button.id}`).not.toBeNull()
      expect(el!.textContent).toBe(button.label)
      expect(el!.title).toBe(button.title)
    }
    // JUMP and SHOOT exist alongside the bar.
    const buttons = Array.from(document.querySelectorAll('button')).map((b) => b.textContent)
    expect(buttons).toContain('JUMP')
    expect(buttons).toContain('SHOOT')
    // The collapse toggle: twelve actions plus nine slots no longer fit a
    // landscape phone, so the grid folds behind one more 44px target.
    expect(document.querySelector('[data-hud-touch="action-bar-toggle"]')).not.toBeNull()
  })

  it('folds and unfolds the action grid on the KEYS toggle', () => {
    controller = new PlayController()
    controller.enable()

    const toggle = document.querySelector<HTMLButtonElement>('[data-hud-touch="action-bar-toggle"]')!
    const bar = document.querySelector<HTMLElement>('[data-hud-touch="action-bar"]')!
    // jsdom's viewport is 1024×768 — a tall one — so the grid starts open.
    expect(bar.style.display).toBe('grid')
    expect(toggle.textContent).toBe('KEYS ▾')

    toggle.click()
    expect(bar.style.display).toBe('none')
    expect(toggle.textContent).toBe('KEYS')

    toggle.click()
    expect(bar.style.display).toBe('grid')
  })

  it('dispatches the real key when a tap button is pressed', () => {
    controller = new PlayController()
    controller.enable()

    const seen: string[] = []
    const onKey = (event: KeyboardEvent) => seen.push(`${event.type}:${event.key}`)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)

    const menu = document.querySelector<HTMLButtonElement>('[data-touch-action="menu"]')!
    menu.dispatchEvent(touchPointerEvent('pointerdown', menu))
    menu.dispatchEvent(touchPointerEvent('pointerup', menu))

    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keyup', onKey)
    expect(seen).toEqual(['keydown:Escape', 'keyup:Escape'])
  })

  it('holds the sprint key while the button is down and releases on lift', () => {
    controller = new PlayController()
    controller.enable()

    const seen: string[] = []
    const onKey = (event: KeyboardEvent) => seen.push(`${event.type}:${event.key}`)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)

    const sprint = document.querySelector<HTMLButtonElement>('[data-touch-action="sprint"]')!
    sprint.dispatchEvent(touchPointerEvent('pointerdown', sprint))
    sprint.dispatchEvent(touchPointerEvent('pointerup', sprint))

    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keyup', onKey)
    // A hold button is edge-triggered on BOTH events: the sprint check reads
    // the keydown, and the release is what stops the sprint.
    expect(seen).toEqual(['keydown:Shift', 'keyup:Shift'])
  })

  it('releases a held key when the controller is disabled mid-press', () => {
    // THE stuck-key guard. If the finger leaves the screen (or the controller
    // is torn down) while a hold button is down, the keyup must still fire —
    // otherwise the sprint latch stays closed with no finger on the screen.
    controller = new PlayController()
    controller.enable()

    const keyups: string[] = []
    const onKey = (event: KeyboardEvent) => keyups.push(`${event.type}:${event.key}`)
    window.addEventListener('keyup', onKey)

    const crouch = document.querySelector<HTMLButtonElement>('[data-touch-action="crouch"]')!
    crouch.dispatchEvent(touchPointerEvent('pointerdown', crouch))

    controller.disable()

    window.removeEventListener('keyup', onKey)
    expect(keyups).toEqual(['keyup:Control'])
    // And the DOM is gone with it.
    expect(document.querySelector('[data-touch-action="crouch"]')).toBeNull()
  })

  it('reads the touch settings the panel exposes', () => {
    // The joystick style and sensitivity have been in the settings panel
    // since it was written and were read by nothing. Dynamic style shows up
    // as full-height zones instead of fixed pads.
    //
    // `invalidateSettingsCache()` is part of the contract, not a test hack:
    // `loadSettingsState` caches its first read for the session and the panel
    // drops that cache on save. Without the drop here the earlier tests in
    // this file would have cached the DEFAULT (Fixed) settings and this write
    // would be invisible — which is also how a settings read silently serves
    // a stale value in the product.
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({
      joystickStyle: 'Dynamic',
      touchSensitivity: 1.5,
      invertTouchYAxis: true,
    }))
    invalidateSettingsCache()

    controller = new PlayController()
    controller.enable()

    // Dynamic pads start hidden and are placed under the finger; fixed pads
    // are visible from the start.
    const pads = Array.from(document.querySelectorAll<HTMLDivElement>('div')).filter(
      (el) => el.style.borderRadius === '50%' && el.style.width.endsWith('px'),
    )
    const hiddenPads = pads.filter((el) => el.style.display === 'none')
    expect(hiddenPads.length).toBeGreaterThanOrEqual(2)

    window.localStorage.removeItem('nexus-settings-v1')
    invalidateSettingsCache()
  })

  it('emits an analog magnitude for the movement payload', () => {
    controller = new PlayController()
    controller.enable()

    // No keys, no stick: nothing is being asked for.
    expect(controller.getMovementInput().moveMagnitude).toBe(0)

    // Keyboard: a key has no magnitude, so it is full speed.
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))
    const input = controller.getMovementInput()
    expect(input.forward).toBe(true)
    expect(input.moveMagnitude).toBe(1)
    controller.handleKeyUp(new KeyboardEvent('keyup', { key: 'w', code: 'KeyW' }))
  })

  it('converts a virtual shoot into a real mousedown on the window', () => {
    controller = new PlayController()
    controller.enable()

    const seen: string[] = []
    const onDown = (event: MouseEvent) => seen.push(`mousedown:${event.button}`)
    window.addEventListener('mousedown', onDown)
    // `triggerVirtualShoot` is private; name the one method the case drives and
    // cross the boundary through `unknown` instead of widening the production type.
    ;(controller as unknown as { triggerVirtualShoot: () => void }).triggerVirtualShoot()
    window.removeEventListener('mousedown', onDown)

    expect(seen).toEqual(['mousedown:0'])
  })

  it('shakes the camera view without ever steering the movement', () => {
    // THE seam. `getViewRotation()` is what the camera sync reads;
    // `getMovementInput()` reads the raw look rotation. So a heavy hit
    // shakes the AIM (the camera the shots follow) while WASD keeps its
    // exact direction — a shake that moved the movement vector would change
    // where the player runs every time they were hit.
    controller = new PlayController()
    controller.enable()
    controller.setViewRotation({ x: 0.1, y: 0.2, z: 0 })

    expect(controller.getViewRotation()).toEqual({ x: 0.1, y: 0.2, z: 0 })
    const movementBefore = controller.getMovementInput()

    controller.addCameraTrauma(1)
    const shaken = controller.getViewRotation()
    // The camera moved...
    expect(Math.abs(shaken.y - 0.2) + Math.abs(shaken.x - 0.1)).toBeGreaterThan(0)
    // ...within the configured maxima...
    expect(Math.abs(shaken.y - 0.2)).toBeLessThanOrEqual(0.03)
    expect(Math.abs(shaken.x - 0.1)).toBeLessThanOrEqual(0.03)
    // ...and the movement payload did not move at all.
    const movementAfter = controller.getMovementInput()
    expect(movementAfter.yaw).toBe(movementBefore.yaw)
    expect(movementAfter.pitch).toBe(movementBefore.pitch)
  })

  it('decays trauma to exactly zero, so the camera settles to the authored view', () => {
    controller = new PlayController()
    controller.enable()
    controller.setViewRotation({ x: 0, y: 0, z: 0 })
    controller.addCameraTrauma(1)
    expect(controller.getCameraTrauma()).toBeGreaterThan(0)

    // ~11.7 seconds of 60fps frames. The decay's time constant is ~0.7s, so
    // the value is long past "invisible" (a 0.015 trauma shakes at 0.02% of
    // the maximum) well before this — the point of the long run is the
    // EXACT-zero guarantee, which needs ~10s to reach the snap threshold.
    for (let frame = 0; frame < 700; frame += 1) controller.update(1 / 60)

    expect(controller.getCameraTrauma()).toBe(0)
    expect(controller.getViewRotation()).toEqual({ x: 0, y: 0, z: 0 })
  })

  it('converts a local-player hit into trauma and ignores hits on anything else', () => {
    controller = new PlayController()
    controller.enable()
    controller.bind('player_local')

    ;(gameBus as any).emit('ENTITY_HIT', {
      targetId: 'player_local',
      sourceId: 'enemy_1',
      amount: 25,
      position: { x: 0, y: 0, z: 0 },
    })
    // 25 of the 50-damage full hit → half trauma.
    expect(controller.getCameraTrauma()).toBeCloseTo(0.5, 5)

    ;(gameBus as any).emit('ENTITY_HIT', {
      targetId: 'enemy_9',
      sourceId: 'player_local',
      amount: 25,
      position: { x: 0, y: 0, z: 0 },
    })
    // A hit on a MOB must not shake the player's camera.
    expect(controller.getCameraTrauma()).toBeCloseTo(0.5, 5)
  })

  it('releases the hit subscription on disable', () => {
    controller = new PlayController()
    controller.enable()
    controller.bind('player_local')

    controller.disable()
    ;(gameBus as any).emit('ENTITY_HIT', {
      targetId: 'player_local',
      amount: 25,
      position: { x: 0, y: 0, z: 0 },
    })
    // No listener, no accumulation: the next session does not open on a
    // shaking camera.
    expect(controller.getCameraTrauma()).toBe(0)
  })

  it('is off by default without the override (auto-detection untouched)', () => {
    window.history.replaceState({}, '', '/')
    const plain = new PlayController()
    plain.enable()
    expect(document.querySelector('[data-touch-action="menu"]')).toBeNull()
    plain.disable()
  })
})

describe('PlayController — the touch look path owns its own settings', () => {
  beforeEach(() => {
    installPointerCapturePolyfill()
    // The frame loop returns early without a camera (it refuses to compute a
    // movement payload it cannot orient), and the touch look path sits after
    // that guard — so the camera has to exist for the stick to turn anything.
    initCamera()
    window.history.replaceState({}, '', '/?touch=1')
    document.body.innerHTML = ''
  })

  afterEach(() => {
    window.localStorage.removeItem('nexus-settings-v1')
    invalidateSettingsCache()
    window.history.replaceState({}, '', '/')
    document.body.innerHTML = ''
  })

  /** One frame of a fully-deflected look stick, pitch only. */
  function pitchAfterFrame(settings: Record<string, unknown> | null): number {
    if (settings) {
      window.localStorage.setItem('nexus-settings-v1', JSON.stringify(settings))
    } else {
      window.localStorage.removeItem('nexus-settings-v1')
    }
    invalidateSettingsCache()

    const controller = new PlayController()
    controller.enable()
    controller.setViewRotation({ x: 0, y: 0, z: 0 })
    ;(controller as any).lookStickAxis = { x: 0, y: 1 }
    controller.update(1 / 60)
    const rotation = controller.getViewRotation()
    controller.disable()
    return rotation.x
  }
  it('keeps the mouse sensitivity and invert off the touch look stick', () => {
    // The look stick applies the TOUCH sensitivity and the TOUCH invert
    // itself; `applyLookDelta` then ran the MOUSE knobs over the result, so a
    // player who inverted their mouse silently inverted the touch stick and a
    // 2x mouse sensitivity doubled touch look speed on top of the touch
    // slider. The two runs below must land on the same pitch.
    const withMouseKnobs = pitchAfterFrame({ mouseSensitivity: 2, invertMouseY: true, invertMouseX: true })
    const plain = pitchAfterFrame(null)
    expect(withMouseKnobs).toBeCloseTo(plain, 9)
    // And the orientation is the standard one: stick down looks down.
    expect(plain).toBeLessThan(0)
  })
})
