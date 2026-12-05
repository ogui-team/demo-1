// @vitest-environment happy-dom
//
// THEMA A: Upper/lower body animation split — PlayController → PlayerModelSystem
// aim offset wiring.
//
// Proves that holding Alt (freelook) pushes the camera look delta relative to
// the movement heading into `PlayerModelSystem.setLocalAimOffset`, and that
// releasing Alt returns the offset to neutral. The torso rotates in local bone
// space; the capsule/root never moves.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import * as THREE from 'three'
import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController'

vi.mock('../../../../client/src/2-systems/render/Camera', () => ({
  getCamera: vi.fn(() => new THREE.PerspectiveCamera(75, 1, 0.1, 1000)),
  getPerspectiveCamera: vi.fn(() => new THREE.PerspectiveCamera(75, 1, 0.1, 1000)),
}))
vi.mock('../../../../client/src/4-runtime/editor/Console', () => ({
  isConsoleOpen: vi.fn(() => false),
}))
vi.mock('../../../../client/src/1-kernel/core/EventBus', () => ({
  gameBus: { on: vi.fn(() => () => {}), emit: vi.fn() },
}))
vi.mock('../../../../client/src/1-kernel/core/InputContext', () => ({ setContext: vi.fn() }))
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

interface FakePlayerModelSystem {
  setLocalAimOffset: ReturnType<typeof vi.fn>
  setFreeLookActive: ReturnType<typeof vi.fn>
}

function makeController(fakePms: FakePlayerModelSystem): PlayController {
  const c = new PlayController()
  c.enable()
  globalThis.Engine = {
    time: { now: vi.fn(() => Date.now()) },
    getSystemRegistry: vi.fn(() => ({ getSystem: vi.fn(() => fakePms) })),
  } as never
  return c
}

describe('PlayController aim offset wiring (THEMA A)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = '<canvas></canvas>'
  })

  it('Alt down pushes aim offset to playerModelSystem; Alt up returns to neutral', () => {
    const setLocalAimOffset = vi.fn()
    const fakePms: FakePlayerModelSystem = { setLocalAimOffset, setFreeLookActive: vi.fn() }
    const c = makeController(fakePms)

    c.handleKeyDown(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', cancelable: true }))
    c.update(0.016)

    // Pitch/yaw are lookRotation relative to movement heading; weight = 1 while aiming.
    expect(setLocalAimOffset).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      1,
    )

    c.handleKeyUp(new KeyboardEvent('keyup', { key: 'Alt', code: 'AltLeft', cancelable: true }))
    c.update(0.016)

    // Released → weight 0, torso resets to neutral.
    expect(setLocalAimOffset).toHaveBeenLastCalledWith(0, 0, 0)
  })

  it('aim offset yaw is relative to movement heading, not absolute camera yaw', () => {
    const setLocalAimOffset = vi.fn()
    const fakePms: FakePlayerModelSystem = { setLocalAimOffset, setFreeLookActive: vi.fn() }
    const c = makeController(fakePms)

    // Alt down first: freelook activates, lockedHeadingYaw = movementHeadingYaw (0).
    c.handleKeyDown(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', cancelable: true }))
    // Now look right (+90 deg yaw) while movement heading stays 0.
    c.setViewRotation({ x: 0, y: Math.PI / 2, z: 0 })
    c.update(0.016)

    const lastCall = setLocalAimOffset.mock.calls[setLocalAimOffset.mock.calls.length - 1]
    expect(lastCall[1]).toBeCloseTo(Math.PI / 2, 4) // yaw = lookYaw - movementHeadingYaw
    expect(lastCall[2]).toBe(1)
  })

  it('aim offset decays to neutral when Alt is released mid-aim', () => {
    const setLocalAimOffset = vi.fn()
    const fakePms: FakePlayerModelSystem = { setLocalAimOffset, setFreeLookActive: vi.fn() }
    const c = makeController(fakePms)

    c.handleKeyDown(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', cancelable: true }))
    c.update(0.016)
    expect(setLocalAimOffset).toHaveBeenLastCalledWith(expect.any(Number), expect.any(Number), 1)

    c.handleKeyUp(new KeyboardEvent('keyup', { key: 'Alt', code: 'AltLeft', cancelable: true }))
    c.update(0.016)
    expect(setLocalAimOffset).toHaveBeenLastCalledWith(0, 0, 0)
  })

  it('mutation guard: setLocalAimOffset is actually invoked on the live system', () => {
    const setLocalAimOffset = vi.fn()
    const fakePms: FakePlayerModelSystem = { setLocalAimOffset, setFreeLookActive: vi.fn() }
    const c = makeController(fakePms)

    c.handleKeyDown(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', cancelable: true }))
    c.update(0.016)

    expect(setLocalAimOffset).toHaveBeenCalled()
  })
})
