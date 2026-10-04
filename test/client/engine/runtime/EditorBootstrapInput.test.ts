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
    canvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 2, clientX: 30, clientY: 20 }))
    expect(state.apply).toHaveBeenCalledWith({ rotation: { x: -0.05, y: -0.1, z: 0 } }, 'editor')
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }))
    expect(stack.editorController?.isRotating()).toBe(false)
  } finally {
    cleanup.reverse().forEach(cb => cb())
    canvas.remove()
  }
  expect(stack.editorController?.isEnabled()).toBe(false)
})
