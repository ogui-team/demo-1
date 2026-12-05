/// <reference types="vitest" />
/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('PlayController free-look (Alt)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = '<canvas></canvas>'
    globalThis.Engine = { time: { now: vi.fn(() => Date.now()) }, getSystemRegistry: vi.fn(() => ({ getSystem: vi.fn(() => null) })) } as never
  })

  it('Alt keydown sets free-look active; Alt keyup sets inactive', () => {
    const c = new PlayController()
    c.enable()
    const down = new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', cancelable: true })
    c.handleKeyDown(down)
    expect(c.isFreeLookActive()).toBe(true)
    expect(down.defaultPrevented).toBe(true)

    const up = new KeyboardEvent('keyup', { key: 'Alt', code: 'AltLeft', cancelable: true })
    c.handleKeyUp(up)
    expect(c.isFreeLookActive()).toBe(false)
  })

  it('free-look does not mutate movement heading yaw when looking around', () => {
    const c = new PlayController()
    c.enable()
    c.handleKeyDown(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', cancelable: true }))
    const before = c.getMovementInput().yaw
    ;(c as any).mouseLocked = true
    const move = new MouseEvent('pointermove', { clientX: 5, clientY: 10, buttons: 1 }) as any
    move.movementX = 100
    move.movementY = 50
    c.handlePointerMove(move)
    c.update(0.016)
    expect(c.getMovementInput().yaw).toBe(before)
  })

  it('mutation: dropping free-look tick leaves camera unchanged', () => {
    const c = new PlayController()
    c.enable()
    ;(c as any).mouseLocked = true
    const move = new MouseEvent('pointermove', { clientX: 5, clientY: 10, buttons: 1 }) as any
    move.movementX = 100
    move.movementY = 50
    c.handlePointerMove(move)
    const beforeY = (c as unknown as { camera: THREE.Camera }).camera.rotation.y
    c.update(0.016)
    expect((c as unknown as { camera: THREE.Camera }).camera.rotation.y).not.toBe(beforeY)
  })
})
