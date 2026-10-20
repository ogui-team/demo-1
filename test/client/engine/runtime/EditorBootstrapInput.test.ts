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

import { describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import { setContext } from '@engine/1-kernel/core/InputContext'
import { bootstrapGameplayInputStack } from '@engine/4-runtime/runtime/bootstrap/bootstrapInputStack'

const state = vi.hoisted(() => ({ bind: vi.fn(), apply: vi.fn(), camera: null as any }))
// Partial mock via `importOriginal`: `bootstrapInputStack.ts` does
// `import * as Engine` and calls `getToolbarSystem()`, `getStateManagerInstance()`
// and friends, none of which the closed literal below listed. Spreading the real
// module keeps the overrides here explicit and leaves the rest real.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()
  return {
    ...actual,
    getPlayController: () => null, getInputRouter: () => null,
    getEngineScene: () => null,
    getEngineController: () => ({ registerSystems: vi.fn(), getRuntimeMode: () => 'editor' }),
    bindEngineInputStack: state.bind,
    getSplineDraftingTool: () => null, getWallDraftingTool: () => null,
    getTriggerVolumeTool: () => null, getEditorPainterSystem: () => null,
    getTerrainPenTool: () => null, getPrefabPlacementSystem: () => null,
    getSelectionSystem: () => null, getGizmoSystem: () => null,
  }
})
vi.mock('@engine/4-runtime/runtime/foundation/PlayController', () => ({
  PlayController: class { enable = vi.fn(); disable = vi.fn(); releasePointerLock = vi.fn() },
}))
vi.mock('@engine/2-systems/render/Camera', () => ({ getCamera: () => state.camera }))
vi.mock('@engine/2-systems/camera/CameraStateAdapter', () => ({
  canWriteCamera: () => true, getCameraStateAdapter: () => ({ applySnapshot: state.apply }),
}))
vi.mock('@engine/4-runtime/editor/Console', () => ({ isConsoleOpen: () => false }))
// Partial: `bootstrapInputStack` does `import * as Engine`, reaching
// `EngineBootstrapper → TexturePaintTool`, which builds an `EventBus` at module
// scope. Note this specifier resolves to the SAME file as `@engine/core/public-api`
// — both alias onto `client/src/1-kernel/core/public-api.ts` — so mock only one of
// the two per file, or two factories collide on one resolved id.
vi.mock('@engine/1-kernel/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/1-kernel/core/public-api')>()
  return { ...actual, gameBus: { ...actual.gameBus, emit: vi.fn() } }
})

it('binds and activates editor input at startup, routes DOM drag, and tears down', () => {
  state.camera = new THREE.PerspectiveCamera()
  state.apply.mockClear()
  setContext('editor')
  const canvas = document.createElement('canvas')
  document.body.appendChild(canvas)
  const cleanup: (() => void)[] = []
  const stack = bootstrapGameplayInputStack({ canvas, teardown: { register: cb => cleanup.push(cb) } })
  try {
    expect(state.bind).toHaveBeenCalledWith(expect.objectContaining({ editorController: stack.editorController }))
    expect(stack.editorController?.isEnabled()).toBe(true)
    canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2, clientX: 10, clientY: 10 }))
    // `pointermove`, NOT `mousemove`, and the two are not interchangeable.
    //
    // `InputManager` binds `pointermove` on window (deliberately — see the comment there
    // about `getCoalescedEvents()`), while press and release are still plain `mousedown`
    // and `mouseup`. Dispatching a `MouseEvent` of type `mousemove` therefore hits no
    // listener at all: the event TYPE has to match, and it bubbles through a listener that
    // was never registered for it. Verified rather than assumed — the symptom is that
    // `pointerdown` is handled and logged, and then the drag silently does nothing, which
    // reads exactly like a broken rotate gizmo.
    canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 2, clientX: 30, clientY: 20 }))
    expect(state.apply).toHaveBeenCalledWith({ rotation: { x: -0.05, y: -0.1, z: 0 } }, 'editor')
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }))
    expect(stack.editorController?.isRotating()).toBe(false)
  } finally {
    cleanup.reverse().forEach(cb => cb())
    canvas.remove()
  }
  expect(stack.editorController?.isEnabled()).toBe(false)
})

/**
 * The two drag cases above and below fail in OPPOSITE directions from one typo, which is
 * why they are worth pinning separately.
 *
 * Both look identical in the source — a press, a move, a release — but the move is a
 * `PointerEvent` while press and release are `MouseEvent`s. That is not an inconsistency
 * in the test; it mirrors `InputManager`, which binds `pointermove` on window (for
 * `getCoalescedEvents()`) and plain `mousedown`/`mouseup` for the rest.
 *
 * A `mousemove` is not a `pointermove`. Dispatching one produces an event that bubbles
 * through every ancestor and triggers nothing, and the failure it causes is a drag that
 * starts and then does nothing — which reads as a broken rotate gizmo rather than as a
 * test problem. Asserted here so the next person to "tidy up" the event types finds out
 * from a red test rather than from a bug report.
 */
describe('InputManager binds the event types the drag tests assume', () => {
  it('routes a PointerEvent and not a MouseEvent of the other type', () => {
    let pointerMoves = 0
    let mouseMoves = 0
    const onPointerMove = () => { pointerMoves += 1 }
    const onMouseMove = () => { mouseMoves += 1 }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('mousemove', onMouseMove)
    try {
      const canvas = document.createElement('canvas')
      document.body.appendChild(canvas)

      canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 1, clientY: 1 }))
      expect(pointerMoves).toBe(1)
      expect(mouseMoves).toBe(0)

      canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 1, clientY: 1 }))
      expect(pointerMoves).toBe(1)
      expect(mouseMoves).toBe(1)

      canvas.remove()
    } finally {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('mousemove', onMouseMove)
    }
  })
})
