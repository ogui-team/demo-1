import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController'
import { TOUCH_BAR_BUTTONS } from '@engine/4-runtime/runtime/foundation/touchActionBar'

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
    window.localStorage.setItem('nexus-settings-v1', JSON.stringify({
      joystickStyle: 'Dynamic',
      touchSensitivity: 1.5,
      invertTouchYAxis: true,
    }))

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
    controller.triggerVirtualShoot()
    window.removeEventListener('mousedown', onDown)

    expect(seen).toEqual(['mousedown:0'])
  })

  it('is off by default without the override (auto-detection untouched)', () => {
    window.history.replaceState({}, '', '/')
    const plain = new PlayController()
    plain.enable()
    expect(document.querySelector('[data-touch-action="menu"]')).toBeNull()
    plain.disable()
  })
})
