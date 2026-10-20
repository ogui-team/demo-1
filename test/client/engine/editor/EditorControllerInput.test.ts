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

import * as THREE from 'three'
import { EditorController } from '../../../../client/src/4-runtime/editor/EditorController'

const state = vi.hoisted(() => ({ camera: null as any, applySnapshot: vi.fn() }))
vi.mock('../../../../client/src/2-systems/render/Camera', () => ({ getCamera: () => state.camera }))
vi.mock('../../../../client/src/2-systems/camera/CameraStateAdapter', () => ({
  canWriteCamera: () => true,
  getCameraStateAdapter: () => ({ applySnapshot: state.applySnapshot }),
}))
vi.mock('../../../../client/src/4-runtime/editor/Console', () => ({ isConsoleOpen: () => false }))
vi.mock('@engine/1-kernel/core/public-api', () => ({ gameBus: { emit: vi.fn() } }))

describe('Editor camera input', () => {
  let controller: EditorController
  beforeEach(() => {
    state.camera = new THREE.PerspectiveCamera()
    state.applySnapshot.mockClear()
    controller = new EditorController()
    controller.enable()
  })
  afterEach(() => controller.destroy())

  it('rotates on right drag and stops on release', () => {
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 2, clientX: 10, clientY: 10 }))
    expect(controller.isRotating()).toBe(true)
    controller.handlePointerMove(new MouseEvent('mousemove', { buttons: 2, clientX: 30, clientY: 20 }))
    expect(state.applySnapshot).toHaveBeenCalledWith({ rotation: { x: -0.05, y: -0.1, z: 0 } }, 'editor')
    controller.handlePointerUp(new MouseEvent('mouseup', { button: 2 }))
    expect(controller.isRotating()).toBe(false)
  })

  it('flies along the view direction rather than flattening movement', () => {
    // Flycam keys are gated on RMB: `update()` returns early without it, because
    // with a free cursor W/E/R/Q are gizmo shortcuts instead of movement.
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 2 }))
    state.camera.rotation.x = Math.PI / 4
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))
    controller.update(0.1)
    expect(state.applySnapshot.mock.calls[0][0].position.y).toBeGreaterThan(0.5)
  })

  it('uses E for world-up movement while Q moves down', () => {
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 2 }))
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE' }))
    controller.update(0.1)
    expect(state.applySnapshot.mock.calls[0][0].position.y).toBeGreaterThan(0.5)
    state.applySnapshot.mockClear()

    controller.handleKeyUp(new KeyboardEvent('keyup', { key: 'e', code: 'KeyE' }))
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'q', code: 'KeyQ' }))
    controller.update(0.1)
    expect(state.applySnapshot.mock.calls[0][0].position.y).toBeLessThan(-0.5)
  })

  it('clears held input when disabled between sessions', () => {
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'w' }))
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 0 }))
    controller.disable()
    controller.enable()
    expect(controller.isRotating()).toBe(false)
    // Re-hold RMB so `update()` actually runs. The point of the test is that the
    // 'w' held across the disable is gone: with no keys left the camera must
    // still be reported at the origin instead of drifting.
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 2 }))
    controller.update(0.1)
    expect(state.applySnapshot).toHaveBeenLastCalledWith({ position: { x: 0, y: 0, z: 0 } }, 'editor')
  })

  it('clamps flycam X/Z to the world barrier when flying out of bounds', () => {
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 2 }))
    state.camera.rotation.set(0, 0, 0)
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))
    // Push far beyond the barrier: 20 m/s * 1000 frames of 0.1s = 2000 m, well beyond 4892
    for (let i = 0; i < 1000; i++) controller.update(0.1)
    const calls = state.applySnapshot.mock.calls
    const last = calls[calls.length - 1]
    expect(last[0].position.x).toBeLessThanOrEqual(4892)
    expect(last[0].position.x).toBeGreaterThanOrEqual(-4892)
    expect(last[0].position.z).toBeLessThanOrEqual(4892)
    expect(last[0].position.z).toBeGreaterThanOrEqual(-4892)
  })

  it('does not clamp flycam when inside the world barrier', () => {
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 2 }))
    state.camera.rotation.set(0, 0, 0)
    controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))
    controller.update(0.1)
    const calls = state.applySnapshot.mock.calls
    const last = calls[calls.length - 1]
    // Moving forward from origin along -Z by 0.8 m should not trigger clamping
    expect(last[0].position.z).toBeGreaterThan(-1)
    expect(last[0].position.z).toBeLessThan(0)
  })
})
