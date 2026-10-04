import { InputRouter } from '../../client/src/engine/core/InputRouter'
import { setContext } from '../../client/src/engine/core/InputContext'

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
})
