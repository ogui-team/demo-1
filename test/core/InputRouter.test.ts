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

import { InputRouter } from '../../client/src/1-kernel/core/InputRouter'
import { setContext } from '../../client/src/1-kernel/core/InputContext'

describe('InputRouter', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    setContext('editor')
  })

  it('uses the editor controller for key and pointer events', () => {
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)

    const editorController = {
      handleKeyDown: vi.fn(() => true),
      handlePointerDown: vi.fn(() => true),
      handlePointerMove: vi.fn(() => true),
      handlePointerUp: vi.fn(() => true),
      handleDoubleClick: vi.fn(() => true),
      handleWheel: vi.fn(() => true),
    }

    const router = new InputRouter({
      canvas,
      editorController,
      enableDebugOverlay: false,
    })

    expect(router.getCurrentContext()).toBe('editor')
    expect(router.handleKeyDown(new KeyboardEvent('keydown'))).toBe(true)
    expect(editorController.handleKeyDown).toHaveBeenCalled()

    const mouseEvent = new MouseEvent('mousedown', { button: 0, bubbles: true })
    expect(router.handlePointerDown(mouseEvent)).toBe(true)
    expect(editorController.handlePointerDown).toHaveBeenCalled()
  })

  it('preserves launch capture in play while draining stale keys, but releases it in editor', () => {
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    const playController = {
      releasePointerLock: vi.fn(),
      syncPointerLockState: vi.fn(),
      keys: new Set(['w']),
    }
    const router = new InputRouter({ canvas, playController, enableDebugOverlay: false })
    playController.releasePointerLock.mockClear()

    router.forceMode('play')
    expect(playController.releasePointerLock).not.toHaveBeenCalled()
    expect(playController.keys.size).toBe(0)
    expect(playController.syncPointerLockState).toHaveBeenCalled()

    router.forceMode('editor')
    expect(playController.releasePointerLock).toHaveBeenCalled()
    router.destroy()
  })

  it('ignores hidden barrier bounds while keeping visible barriers interactive', () => {
    const canvas = document.createElement('canvas')
    const panel = document.createElement('div')
    panel.dataset.pointerBarrier = 'true'
    panel.style.visibility = 'hidden'
    document.body.append(canvas, panel)
    Object.defineProperty(panel, 'offsetParent', { value: document.body })
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100,
      width: 100, height: 100, toJSON: () => ({}),
    })
    const playController = { handlePointerMove: vi.fn(() => true) }
    const uiManager = { handlePointerMove: vi.fn(() => true) }
    const router = new InputRouter({ canvas, playController, uiManager, enableDebugOverlay: false })
    try {
      router.forceMode('play')
      const move = new MouseEvent('mousemove', { clientX: 50, clientY: 50 })
      Object.defineProperty(move, 'target', { value: canvas })
      router.handlePointerMove(move)
      expect(playController.handlePointerMove).toHaveBeenCalledWith(move)
      expect(uiManager.handlePointerMove).not.toHaveBeenCalled()

      playController.handlePointerMove.mockClear()
      panel.style.visibility = 'visible'
      router.handlePointerMove(move)
      expect(playController.handlePointerMove).not.toHaveBeenCalled()
      expect(uiManager.handlePointerMove).toHaveBeenCalledWith(move)
    } finally {
      router.destroy()
    }
  })

  it('forwards a left click on a transparent dock wrapper to the active editor tool', () => {
    // The editor dock stacks a grid above the canvas layer. A pure layout
    // wrapper (center slot / viewport layer) must not become a UI target,
    // otherwise the routed editor tool never sees the click.
    const canvas = document.createElement('canvas')
    const slot = document.createElement('div')
    slot.className = 'editor-dock-layout__slot editor-dock-layout__slot--center'
    const workspace = document.createElement('div')
    workspace.className = 'editor-dock-layout__center-workspace'
    const title = document.createElement('div')
    title.className = 'editor-dock-layout__center-title'
    workspace.appendChild(title)
    slot.appendChild(workspace)
    document.body.append(canvas, slot)

    const editorTool = { handlePointerDown: vi.fn(() => true) }
    const uiManager = { handlePointerDown: vi.fn(() => true) }
    const editorController = { handlePointerDown: vi.fn(() => true) }
    const router = new InputRouter({ canvas, editorTool, uiManager, editorController, enableDebugOverlay: false })

    try {
      const down = new MouseEvent('mousedown', { button: 0, bubbles: true })
      Object.defineProperty(down, 'target', { value: title })
      expect(router.handlePointerDown(down)).toBe(true)
      expect(editorTool.handlePointerDown).toHaveBeenCalledWith(down)
      expect(uiManager.handlePointerDown).not.toHaveBeenCalled()
      expect(editorController.handlePointerDown).not.toHaveBeenCalled()
    } finally {
      router.destroy()
    }
  })

  it('still routes a left click on real dock panel chrome to the UI manager', () => {
    const canvas = document.createElement('canvas')
    const panel = document.createElement('div')
    panel.className = 'editor-dock-layout__panel'
    const button = document.createElement('button')
    panel.appendChild(button)
    document.body.append(canvas, panel)

    const editorTool = { handlePointerDown: vi.fn(() => true) }
    const uiManager = { handlePointerDown: vi.fn(() => true) }
    const router = new InputRouter({ canvas, editorTool, uiManager, enableDebugOverlay: false })

    try {
      const down = new MouseEvent('mousedown', { button: 0, bubbles: true })
      Object.defineProperty(down, 'target', { value: button })
      router.handlePointerDown(down)
      expect(uiManager.handlePointerDown).toHaveBeenCalledWith(down)
      expect(editorTool.handlePointerDown).not.toHaveBeenCalled()
    } finally {
      router.destroy()
    }
  })

  it('updates current context when global context changes', () => {
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    const router = new InputRouter({ canvas, enableDebugOverlay: false })

    setContext('ui')
    expect(router.getCurrentContext()).toBe('ui')
    expect(router.getActiveRaycastLayers()).toEqual(expect.any(Array))
  })

  it('routes KeyR to combatSystem in game context even though playController answers true for every key', () => {
    // Regression guard for the dead reload key: `PlayController.handleKeyDown`
    // ingests every key and returns `true` unconditionally, so while it sat
    // BEFORE `combatSystem` in the game-context `||` chain it swallowed `KeyR`
    // and `tryManualReload` was never reached — a reload handler that was
    // constructed, bound and unit-tested, and could not fire from a key press.
    // The chain order is the fix; this test fails if the two swap back.
    const canvas = document.createElement('canvas')
    document.body.appendChild(canvas)
    const playController = { handleKeyDown: vi.fn(() => true) }
    // Mimics the real combatSystem: claims KeyR (and digits), declines the rest.
    const combatSystem = { handleKeyDown: vi.fn((e: KeyboardEvent) => e.code === 'KeyR') }
    // Context BEFORE construction: switching it afterwards fires the router's
    // `onContextChange` subscription, which arms the 300 ms input gate and
    // makes every immediate dispatch return `true` from `isInputBlocked`
    // without invoking a single handler.
    setContext('game')
    const router = new InputRouter({ canvas, playController, combatSystem, enableDebugOverlay: false })

    try {
      expect(router.getCurrentContext()).toBe('game')

      const reload = new KeyboardEvent('keydown', { code: 'KeyR', key: 'r' })
      expect(router.handleKeyDown(reload)).toBe(true)
      expect(combatSystem.handleKeyDown).toHaveBeenCalledWith(reload)
      expect(playController.handleKeyDown).not.toHaveBeenCalledWith(reload)

      // Keys combatSystem declines must still reach playController: only the
      // handlers' relative order changed, not who ultimately sees a key.
      const move = new KeyboardEvent('keydown', { code: 'KeyW', key: 'w' })
      router.handleKeyDown(move)
      expect(playController.handleKeyDown).toHaveBeenCalledWith(move)
    } finally {
      router.destroy()
      setContext('editor')
    }
  })
})
