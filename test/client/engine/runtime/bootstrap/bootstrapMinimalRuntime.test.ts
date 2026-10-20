import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Partial mock via `importOriginal`.
//
// The factory used to be a closed object literal, which had two failures in one:
// it did not define `initCore` — the function the module actually calls
// (`bootstrapMinimalRuntime.ts:26`) — and every other Engine import the
// bootstrap graph reaches for was `undefined` too. So each assertion aimed at a
// function the mock never intercepted, and the suite failed with
// `No "initCore" export is defined on the … mock` before reaching one of its
// five cases. Spreading `actual` keeps the overrides explicit and leaves
// everything unlisted real, which is what stops three.js from constructing a
// real WebGLRenderer mid-test.
vi.mock('../../../../../client/src/engine/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../client/src/engine/foundation/Engine')>()
  return {
    ...actual,
    initCore: vi.fn(),
    getStateManagerInstance: vi.fn(() => ({})),
    getEngineController: vi.fn(() => ({})),
    getNetworkSyncSystem: vi.fn(() => ({})),
    getSystemContext: vi.fn(() => ({})),
  }
})

import * as Engine from '../../../../../client/src/4-runtime/runtime/foundation/Engine'
import { bootstrapMinimalRuntime } from '../../../../../client/src/4-runtime/runtime/bootstrapMinimalRuntime'

describe('bootstrapMinimalRuntime', () => {
  let canvas: HTMLCanvasElement

  beforeEach(() => {
    document.body.innerHTML = '<div id="editor-ui-container"></div>'
    vi.resetAllMocks()
    // `initCore`, because that is what `bootstrapMinimalRuntime` calls. `init`
    // also exists on the module — it boots the full engine — so mocking it was
    // not a dead name but a wrong one: the real `initCore` ran unmocked and
    // three.js threw "Error creating WebGL context" out of three of the tests.
    ;(Engine.initCore as any).mockImplementation(vi.fn())
    ;(Engine.getStateManagerInstance as any).mockReturnValue({})
    ;(Engine.getEngineController as any).mockReturnValue({})
    ;(Engine.getNetworkSyncSystem as any).mockReturnValue({})
    ;(Engine.getSystemContext as any).mockReturnValue({})
    canvas = document.createElement('canvas')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('initializes the engine kernel and validates critical systems', async () => {
    await expect(bootstrapMinimalRuntime(canvas)).resolves.toBeUndefined()

    expect(Engine.initCore).toHaveBeenCalledTimes(1)
    expect(Engine.initCore).toHaveBeenCalledWith(canvas, expect.objectContaining({
      fogDensity: 0.02,
      fogColor: 0x334444,
      ambientLightIntensity: 0.4,
      directionalLightIntensity: 0.8,
    }))
    expect(Engine.getStateManagerInstance).toHaveBeenCalled()
    expect(Engine.getEngineController).toHaveBeenCalled()
    expect(Engine.getNetworkSyncSystem).toHaveBeenCalled()
    expect(Engine.getSystemContext).toHaveBeenCalled()
  })

  it('throws when the state manager is not initialized', async () => {
    ;(Engine.getStateManagerInstance as any).mockReturnValue(null)

    await expect(bootstrapMinimalRuntime(canvas)).rejects.toThrow('StateManager initialization failed')
    expect(Engine.initCore).toHaveBeenCalled()
  })

  it('throws when the engine controller is not initialized', async () => {
    ;(Engine.getEngineController as any).mockReturnValue(null)

    await expect(bootstrapMinimalRuntime(canvas)).rejects.toThrow('EngineController initialization failed')
  })

  it('throws when the system context is not initialized', async () => {
    ;(Engine.getSystemContext as any).mockReturnValue(null)

    await expect(bootstrapMinimalRuntime(canvas)).rejects.toThrow('System context initialization failed')
  })
})
