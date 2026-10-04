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
 * REPLACES THE WHOLE OBJECT — do not do that. An earlier version of these tests
 * assigned `{ tryLock }` over `inputContextManager`, and `attemptPointerLock`
 * also calls `getActiveContext` on the same object, so the swap turned into
 * `TypeError: this.inputContextManager.getActiveContext is not a function`. The
 * error was caught and logged by the method's own `try/catch`, so the test saw
 * zero calls and no throw — a silently useless test.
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
  // matches in this suite, so it would pass `null` to `tryLock` — which happens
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
    }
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
   * `MIN_RETRY_INTERVAL_MS`, and was DEFERRED — and so was every attempt after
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
    // permanently 0. This is not a contrived setup — it is measured.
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
    // because the production code deliberately reads `performance.now()` — the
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
