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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DebugManager, initDebugManager, getDebugManager, destroyDebugManager } from '../../../../client/src/4-runtime/diagnostics/debug/DebugManager'
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine'
import { gameBus, setContext } from '@engine/core/public-api'
import type { SystemContext } from '@engine/core/public-api'

vi.mock('../../../../client/src/engine/diagnostics/debug/DebugUI', () => {
  class MockDebugUI {
    show = vi.fn()
    hide = vi.fn()
    refresh = vi.fn()
    destroy = vi.fn()
    // `DebugManager.setupUI()` pushes the toggle key into the panel header so the
    // badge and the handler cannot disagree. It runs in the CONSTRUCTOR, so
    // without this every case in this file died before its first assertion.
    setToggleKeyLabel = vi.fn()
    constructor(registry: unknown) {
      // accept registry for compatibility
    }
  }
  return { DebugUI: MockDebugUI }
})

// Partial: `disable()`/`destroy()` restore `Engine.getAuthoritativeInputContext()`
// rather than a context derived from the injected `SystemContext` — the engine
// knows the live mode, a snapshot handed in at `init()` does not. Left unmocked
// both context cases below fall through the "no engine controller" branch and
// assert 'editor' twice while claiming to cover a branch each.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getAuthoritativeInputContext: vi.fn((): 'game' | 'editor' => 'editor'),
}))

// Partial: the closed literal left `EventBus` undefined, and the bootstrap chain
// `Engine → EngineBootstrapper → TexturePaintTool` constructs one at module scope,
// so the suite died at load. `gameBus` keeps its real listeners — DebugManager
// subscribes through it, and replacing it with a bare `{ emit }` would test
// nothing.
vi.mock('@engine/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/core/public-api')>()
  return {
    ...actual,
    gameBus: { ...actual.gameBus, emit: vi.fn() },
    setContext: vi.fn(),
  }
})

describe('DebugManager', () => {
  const addListenerSpy = vi.spyOn(window, 'addEventListener')
  const removeListenerSpy = vi.spyOn(window, 'removeEventListener')

  beforeEach(() => {
    vi.clearAllMocks()
    addListenerSpy.mockClear()
    removeListenerSpy.mockClear()
    destroyDebugManager()
  })

  it('initializes disabled with default configuration and registers keyboard toggle', () => {
    const manager = new DebugManager()
    expect(manager.isEnabled()).toBe(false)
    expect(addListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    expect(manager.getDebugState()).toEqual(expect.objectContaining({
      active: false,
      metrics: expect.objectContaining({
        // F3, not F1: the panel header badge always read F3 while the handler
        // listened for F1, so the advertised key did not open the panel.
        toggleKey: 'F3',
        keyToggleEnabled: true,
        groupCount: 0,
        parameterCount: 0,
      }),
    }))
  })

  it('can toggle from disabled to enabled and emits debug state updates', () => {
    const manager = new DebugManager({ enabled: false, toggleKey: 'F2' })
    manager.toggle()

    expect(manager.isEnabled()).toBe(true)
    expect(gameBus.emit).toHaveBeenCalledWith('stateMutation', expect.objectContaining({ source: 'debugManager' }))
    expect(setContext).toHaveBeenCalledWith('ui')
    expect((manager.getDebugState().metrics as { toggleKey: string }).toggleKey).toBe('F2')
  })

  it('respects play mode when disabling', () => {
    // The engine — not the injected context — decides which context to restore.
    vi.mocked(Engine.getAuthoritativeInputContext).mockReturnValue('game')
    const manager = new DebugManager({ enabled: true })
    const ctx = { systems: { modeManager: { isPlayMode: () => true } } } as unknown as SystemContext
    manager.init(ctx)
    manager.disable()

    expect(manager.isEnabled()).toBe(false)
    expect(setContext).toHaveBeenCalledWith('game')
  })

  it('uses editor context when mode manager is absent or not play mode', () => {
    vi.mocked(Engine.getAuthoritativeInputContext).mockReturnValue('editor')
    const manager = new DebugManager({ enabled: true })
    const ctx = { systems: { modeManager: { isPlayMode: () => false } } } as unknown as SystemContext
    manager.init(ctx)
    manager.disable()

    expect(setContext).toHaveBeenCalledWith('editor')
  })

  it('adds groups and parameters then refreshes the UI', () => {
    const manager = new DebugManager({ enabled: true })
    const registry = manager.getRegistry()
    manager.addGroup('test-group')
    manager.addParameter('test-group', {
      id: 'test',
      name: 'Test',
      type: 'checkbox',
      get: () => true,
    })

    expect(registry.getGroup('test-group')).toBeDefined()
    expect(registry.getGroup('test-group')?.parameters).toHaveLength(1)
  })

  it('destroys the manager and cleans up event listeners and UI', () => {
    const manager = new DebugManager({ enabled: true })
    const debugUI = (manager as any).debugUI
    manager.destroy()

    expect(removeListenerSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    expect(debugUI.destroy).toHaveBeenCalled()
    expect(manager.getRegistry().getGroups()).toHaveLength(0)
  })

  it('supports singleton debug manager lifecycle', () => {
    const first = initDebugManager({ enabled: true })
    const second = initDebugManager({ enabled: true })

    expect(first).toBe(second)
    expect(getDebugManager()).toBe(first)

    destroyDebugManager()
    expect(getDebugManager()).toBeNull()
  })
})
