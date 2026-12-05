/// <reference types="vitest" />
/**
 * @vitest-environment happy-dom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController'
import { gameBus } from '../../../../client/src/1-kernel/core/EventBus'
import { setContext } from '../../../../client/src/1-kernel/core/InputContext'
import { InputContextManager } from '../../../../client/src/1-kernel/core/InputContextManager'
import { getCamera } from '../../../../client/src/2-systems/render/Camera'
import { isConsoleOpen } from '../../../../client/src/4-runtime/editor/Console'

vi.mock('../../../../client/src/2-systems/render/Camera', () => ({
  getCamera: vi.fn(() => new THREE.PerspectiveCamera(75, 1, 0.1, 1000)),
  getPerspectiveCamera: vi.fn(() => new THREE.PerspectiveCamera(75, 1, 0.1, 1000)),
}))

vi.mock('../../../../client/src/4-runtime/editor/Console', () => ({
  isConsoleOpen: vi.fn(() => false),
}))

vi.mock('../../../../client/src/1-kernel/core/EventBus', () => ({
  gameBus: {
    on: vi.fn(() => () => {}),
    emit: vi.fn(),
  },
}))

vi.mock('../../../../client/src/1-kernel/core/InputContext', () => ({
  setContext: vi.fn(),
}))

vi.mock('../../../../client/src/1-kernel/core/InputContextManager', () => {
  class MockInputContextManager {
    tryLock = vi.fn(() => false)
    getActiveContext = vi.fn(() => 'play')
    forceSetContext = vi.fn()
    requestPointerLock = vi.fn(() => false)
    releasePointerLock = vi.fn()
    syncLockState = vi.fn()
  }

  return { InputContextManager: MockInputContextManager }
})

/**
 * The controller's own context manager, with `tryLock` replaced by a spy.
 *
 * REPLACES THE WHOLE OBJECT â€” do not do that. An earlier version of these tests
 * assigned `{ tryLock }` over `inputContextManager`, and `attemptPointerLock`
 * also calls `getActiveContext` on the same object, so the swap turned into
 * `TypeError: this.inputContextManager.getActiveContext is not a function`. The
 * error was caught and logged by the method's own `try/catch`, so the test saw
 * zero calls and no throw â€” a silently useless test.
 *
 * Overriding ONE method on the real instance keeps every other method intact,
 * which is what a partial mock is for. `tryLock` returning `true` also models
 * the SUCCESS path, so the method runs past the lock attempt instead of parking
 * in its `PENDING_LOCK` branch.
 */
function withSpyOnTryLock(): { controller: PlayController; tryLock: ReturnType<typeof vi.fn> } {
  const controller = new PlayController();
  // `attemptPointerLock` resolves its canvas from `this.canvas` and falls back to
  // `document.querySelector('canvas[data-engine-canvas="true"]')`. Neither
  // matches in this suite, so it would pass `null` to `tryLock` â€” which happens
  // to be harmless today but is an accident, not a contract. Setting a real
  // canvas makes the test independent of that coincidence.
  controller.setCanvas(document.querySelector('canvas') as HTMLCanvasElement | null);
  const manager = (controller as unknown as { inputContextManager: { tryLock: unknown } }).inputContextManager;
  const tryLock = vi.fn(() => true);
  manager.tryLock = tryLock;
  return { controller, tryLock };
}

describe('PlayController', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = '<canvas></canvas>'
    Object.defineProperty(document, 'pointerLockElement', {
      get: () => null,
      configurable: true,
    })
    document.exitPointerLock = vi.fn()
    globalThis.Engine = {
      time: {
        now: vi.fn(() => Date.now()),
      },
    } as never
  })

  it('enables and disables input with proper state transitions', () => {
    const controller = new PlayController()
    controller.enable()
    expect(controller.isEnabled()).toBe(true)
    expect(gameBus.emit).toHaveBeenCalledWith('stateMutation', expect.objectContaining({
      source: 'PlayController',
      path: 'playController.enabled',
    }))

    controller.disable()
    expect(controller.isEnabled()).toBe(false)
    expect(document.exitPointerLock).not.toHaveBeenCalled()
  })

  it('binds an entity and reports the bound ID', () => {
    const controller = new PlayController()
    controller.bind('player-123')
    expect(controller.getBoundEntityId()).toBe('player-123')
    expect(gameBus.emit).toHaveBeenCalledWith('stateMutation', expect.objectContaining({
      source: 'PlayController',
      path: 'playController.boundEntityId',
    }))
  })

  it('returns movement input based on pressed keys', () => {
    const controller = new PlayController()
    controller.enable()
    const keyEvent = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' })
    controller.handleKeyDown(keyEvent)

    const input = controller.getMovementInput()
    expect(input.forward).toBe(true)
    expect(input.backward).toBe(false)
    expect(input.left).toBe(false)
    expect(input.right).toBe(false)
  })

  it('ignores input when disabled', () => {
    const controller = new PlayController()
    const keyEvent = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' })
    expect(controller.handleKeyDown(keyEvent)).toBe(false)
  })

  /**
   * THE POINTER-LOCK DEADLOCK
   * ------------------------
   * `attemptPointerLock` used to gate its retry interval on `Engine.time.now()`.
   * That is the SIMULATION clock: it starts at 0 and advances with rendered
   * frames, not with real time. `lastLockAttemptTime` also started at 0, so the
   * very first attempt computed `0 - 0 = 0`, which is below
   * `MIN_RETRY_INTERVAL_MS`, and was DEFERRED â€” and so was every attempt after
   * it, because the counter never moved.
   *
   * `mouseLocked` therefore stayed false for the whole session, and
   * `handlePointerMove` fell through to its drag-look branch. The player
   * reported exactly that: shooting worked, the camera only turned while a
   * mouse button was held.
   *
   * The test forces `Engine.time.now()` to the frozen value it has in a
   * backgrounded tab, because that is the condition that made the bug
   * unreachable for a gate written against wall-clock time.
   */
  it('acquires pointer lock on the FIRST attempt even when the engine clock is frozen', () => {
    // A background tab: frames are not produced, so the simulation clock is
    // permanently 0. This is not a contrived setup â€” it is measured.
    ;(globalThis.Engine.time.now as ReturnType<typeof vi.fn>).mockReturnValue(0)

    // NOT `canvas.requestPointerLock`. `attemptPointerLock` deliberately routes
    // through `inputContextManager.tryLock(canvas)`, which is the only path that
    // respects the input context stack; calling the canvas method directly would
    // assert the wrong thing.
    const { controller, tryLock } = withSpyOnTryLock();
    controller.enable();
    controller.handlePointerDown(new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 20 }));

    // The old code deferred here and never reached tryLock at all.
    expect(tryLock).toHaveBeenCalled();
  })

  it('throttles a SECOND immediate click, proving the gate still works', () => {
    // The counterpart to the frozen-clock test. A fix that simply deleted the
    // retry gate would make that one pass, so the gate itself needs a guard of
    // its own: two clicks inside the window must produce ONE tryLock call.
    // Before the fix both clicks were deferred and the count was zero; a naive
    // removal makes it two. Exactly one is the only correct answer.
    ;(globalThis.Engine.time.now as ReturnType<typeof vi.fn>).mockReturnValue(0)

    const { controller, tryLock } = withSpyOnTryLock();
    controller.enable();

    controller.handlePointerDown(new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 20 }));
    controller.handlePointerDown(new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 20 }));

    expect(tryLock).toHaveBeenCalledTimes(1)
  })

  it('permits a later attempt once real time has passed the window', async () => {
    // The gate must OPEN again. Uses a real delay rather than a mocked clock,
    // because the production code deliberately reads `performance.now()` â€” the
    // whole point of the fix. Mocking the clock here would test the mock.
    const { controller, tryLock } = withSpyOnTryLock();
    controller.enable();

    controller.handlePointerDown(new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 20 }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    controller.handlePointerDown(new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 20 }));

    // 150 ms is past MIN_RETRY_INTERVAL_MS (100 ms).
    expect(tryLock).toHaveBeenCalledTimes(2)
  })

  it('handles pointer down and activates drag look when left button pressed', () => {
    const controller = new PlayController()
    controller.enable()
    const downEvent = new MouseEvent('pointerdown', { button: 0, clientX: 10, clientY: 20 })

    expect(controller.handlePointerDown(downEvent)).toBe(false)
    expect((controller as any).dragLookActive).toBe(true)
    expect((controller as any).lastPointerPosition).toEqual({ x: 10, y: 20 })
  })

  it('applies look delta when pointer moves with mouse locked', () => {
    const controller = new PlayController()
    controller.enable()
    ;(controller as any).mouseLocked = true
    const moveEvent = new MouseEvent('pointermove', { clientX: 5, clientY: 10, buttons: 1 })
    ;(moveEvent as any).movementX = 10
    ;(moveEvent as any).movementY = 5

    expect(controller.handlePointerMove(moveEvent)).toBe(true)
    const rotation = controller.getViewRotation()
    expect(rotation.y).not.toBe(0)
  })

  it('applies the accumulated look rotation to the camera every frame', () => {
    // The view has to TURN, not just accumulate. `lookRotation` is the single
    // source of truth for yaw and pitch, and the input path reads it directly —
    // so a controller that accumulates the look but never writes it back moves
    // the player correctly while the rendered view stays fixed. The symptom is
    // "I can look around and nothing happens", which is indistinguishable from
    // the input not registering at all.
    //
    // The camera's own rotation is the assertion, not `getViewRotation()`: the
    // accumulated value existing is not the same as the camera having been
    // given it.
    const controller = new PlayController()
    controller.enable()
    ;(controller as any).mouseLocked = true
    const moveEvent = new MouseEvent('pointermove', { clientX: 5, clientY: 10, buttons: 1 })
    ;(moveEvent as any).movementX = 100
    ;(moveEvent as any).movementY = 50

    controller.handlePointerMove(moveEvent)
    const beforeX = (controller as unknown as { camera: THREE.Camera }).camera.rotation.x
    const beforeY = (controller as unknown as { camera: THREE.Camera }).camera.rotation.y

    controller.update(0.016)

    // BOTH axes. The write is two assignments, and a guard that only covers one
    // of them passes against a controller that yaws but never pitches — a view
    // that turns but will not look up or down. Mutation-checked: removing
    // either assignment fails this case.
    expect((controller as unknown as { camera: THREE.Camera }).camera.rotation.y).not.toBe(beforeY)
    expect((controller as unknown as { camera: THREE.Camera }).camera.rotation.x).not.toBe(beforeX)
  })

  it('provides diagnostics about its current state', () => {
    const controller = new PlayController()
    const diag = controller.getDiagnostics()
    expect(diag).toEqual(expect.objectContaining({ status: 'idle', active: false }))
    expect((diag as any).metrics).toHaveProperty('mouseLocked', false)
  })

  it('defers pointer lock and marks pending state when tryLock fails', () => {
    const controller = new PlayController()
    controller.setCanvas(document.querySelector('canvas') as HTMLCanvasElement)
    controller.enable()

    controller.beginPlaySessionPointerCapture()

    const manager = (controller as any).inputContextManager as any
    expect(manager.requestPointerLock).toHaveBeenCalled()
    expect((controller as any).pendingLockState).toBe('PENDING_LOCK')
  })
})

describe('PlayController — browser-reserved combos during play', () => {
  /**
   * Crouch is Control. Every crouch-held keypress — interact (E), reload (R),
   * anything — arrives with `ctrlKey: true`, and the browser fires its reserved
   * shortcut for that combo unless the page suppresses it. Ctrl+E opened the
   * search bar mid-fight and stole focus from the canvas; Ctrl+P's print dialog
   * did the same and is one keystroke away on the same hand.
   *
   * `cancelable: true` matters: `preventDefault()` only sets `defaultPrevented`
   * on a cancelable event, and a synthetic KeyboardEvent defaults to
   * non-cancelable. Real browser keydowns are cancelable, so this matches the
   * production event rather than weakening the assertion.
   */
  function key(init: KeyboardEventInit): KeyboardEvent {
    return new KeyboardEvent('keydown', { cancelable: true, ...init })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = '<canvas></canvas>'
    globalThis.Engine = { time: { now: vi.fn(() => Date.now()) } } as never
  })

  it('suppresses the browser default for Ctrl+E — crouch held while interacting', () => {
    const controller = new PlayController()
    controller.enable()

    const event = key({ key: 'e', code: 'KeyE', ctrlKey: true })
    controller.handleKeyDown(event)

    // THE reported bug: crouch (Control) + E fired the browser's search bar
    // because nothing in the game path called preventDefault for it.
    expect(event.defaultPrevented).toBe(true)
  })

  it('suppresses every reserved combo, not just the one reported', () => {
    // A branch-per-combo fix pins yesterday's shortcut and misses tomorrow's;
    // the rule is "Ctrl/Meta + anything", because the player's hand on Control
    // makes every key a reserved combo.
    const controller = new PlayController()
    controller.enable()

    for (const combo of [
      { key: 'f', code: 'KeyF' },
      { key: 't', code: 'KeyT' },
      { key: 'n', code: 'KeyN' },
      { key: 'l', code: 'KeyL' },
      { key: 'r', code: 'KeyR' },
    ]) {
      const event = key({ ...combo, ctrlKey: true })
      controller.handleKeyDown(event)
      expect(event.defaultPrevented, combo.key).toBe(true)
    }

    // Cmd on macOS is the same reserved space.
    const cmd = key({ key: 'e', code: 'KeyE', metaKey: true })
    controller.handleKeyDown(cmd)
    expect(cmd.defaultPrevented).toBe(true)
  })

  it('leaves a plain key un-prevented, so the game key still behaves normally', () => {
    const controller = new PlayController()
    controller.enable()

    const event = key({ key: 'e', code: 'KeyE' })
    controller.handleKeyDown(event)

    expect(event.defaultPrevented).toBe(false)
    // And it still counts as an ingested gameplay key.
    expect(controller.getMovementInput()).toBeDefined()
  })

  it('lets a focused text field keep Ctrl+C', () => {
    const controller = new PlayController()
    controller.enable()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    const event = key({ key: 'c', code: 'KeyC', ctrlKey: true })
    // Dispatched on the field so `event.target` is the field — calling
    // handleKeyDown directly would leave target null and the exemption
    // untested.
    input.addEventListener('keydown', (e) => controller.handleKeyDown(e))
    input.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
  })

  it('suppresses Ctrl+P without toggling into the editor', () => {
    const controller = new PlayController()
    controller.enable()
    const toggles: number[] = []
    const onToggle = () => toggles.push(toggles.length + 1)
    window.addEventListener('ui:toggle-editor-play', onToggle)
    try {
      const ctrlP = key({ key: 'p', code: 'KeyP', ctrlKey: true })
      controller.handleKeyDown(ctrlP)
      expect(ctrlP.defaultPrevented).toBe(true)
      expect(toggles).toHaveLength(0)

      // Plain P is still the play/editor toggle.
      controller.handleKeyDown(key({ key: 'p', code: 'KeyP' }))
      expect(toggles).toHaveLength(1)
    } finally {
      window.removeEventListener('ui:toggle-editor-play', onToggle)
    }
  })

  it('suppresses Ctrl+K without toggling pointer lock under the command palette', () => {
    const { controller, tryLock } = withSpyOnTryLock()
    controller.enable()

    controller.handleKeyDown(key({ key: 'k', code: 'KeyK', ctrlKey: true }))
    expect(tryLock).not.toHaveBeenCalled()

    // Plain K still toggles the cursor.
    controller.handleKeyDown(key({ key: 'k', code: 'KeyK' }))
    expect(tryLock).toHaveBeenCalledTimes(1)
  })
})
