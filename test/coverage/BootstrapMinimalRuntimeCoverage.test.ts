// @vitest-environment happy-dom

﻿import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

// `bootstrapMinimalRuntime` imports the engine as `@engine/4-runtime/runtime/
// foundation/Engine`. Mocking that exact specifier is what actually intercepts it;
// the mock id used to be `client/src/4-runtime/foundation/Engine`, a path that
// does not exist, so nothing was intercepted and the real `initCore` ran —
// straight into `new THREE.WebGLRenderer()`, whose "Error creating WebGL context."
// then masked the message every case below actually asserts on.
const ENGINE_MODULE = '@engine/4-runtime/runtime/foundation/Engine'

describe('bootstrapMinimalRuntime coverage', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
    // The editor DOM overlay is initialized BEFORE the critical-system checks and
    // throws when its host element is absent, which would pre-empt them here.
    document.body.innerHTML = '<div id="editor-ui-container"></div>'
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('initializes core engine systems successfully', async () => {
    // `initCore`, not `init`: the kernel path calls `initCore`, so mocking `init`
    // (as this used to) let the real renderer construction run instead.
    const initCoreMock = vi.fn()
    const getStateManagerInstanceMock = vi.fn(() => ({}))
    const getEngineControllerMock = vi.fn(() => ({}))
    const getNetworkSyncSystemMock = vi.fn(() => ({}))
    const getSystemContextMock = vi.fn(() => ({}))

    vi.doMock(ENGINE_MODULE, () => ({
      initCore: initCoreMock,
      getStateManagerInstance: getStateManagerInstanceMock,
      getEngineController: getEngineControllerMock,
      getNetworkSyncSystem: getNetworkSyncSystemMock,
      getSystemContext: getSystemContextMock,
    }))

    const { bootstrapMinimalRuntime } = await import('../../client/src/4-runtime/runtime/bootstrapMinimalRuntime')
    const canvas = document.createElement('canvas')

    await expect(bootstrapMinimalRuntime(canvas)).resolves.toBeUndefined()
    // NO atmosphere override, asserted as an absence.
    //
    // This used to require `fogDensity: 0.02` — the exact number that made the
    // minimal runtime disagree with every other reader of the shared fog
    // constant (`0.004 / 0x7aaed6`) and kept the editor black after the rest of
    // the tree had been fixed. `initCore` spreads these options OVER the
    // bootstrap defaults, so the only correct value for this call site is
    // "nothing". A `toHaveBeenCalledWith` pinning `{}` would pass today and say
    // nothing about WHY; the keys are what the bug was.
    expect(initCoreMock).toHaveBeenCalledWith(canvas, expect.any(Object))
    const options = initCoreMock.mock.calls[0]?.[1] as Record<string, unknown>
    expect(options).not.toHaveProperty('fogDensity')
    expect(options).not.toHaveProperty('fogColor')
    expect(options).not.toHaveProperty('ambientLightIntensity')
    expect(options).not.toHaveProperty('directionalLightIntensity')
    expect(getStateManagerInstanceMock).toHaveBeenCalled()
    expect(getEngineControllerMock).toHaveBeenCalled()
    expect(getNetworkSyncSystemMock).toHaveBeenCalled()
    expect(getSystemContextMock).toHaveBeenCalled()
  })

  it('throws when a critical engine system is missing', async () => {
    vi.doMock(ENGINE_MODULE, () => ({
      initCore: vi.fn(),
      getStateManagerInstance: vi.fn(() => null),
      getEngineController: vi.fn(() => ({})),
      getNetworkSyncSystem: vi.fn(() => ({})),
      getSystemContext: vi.fn(() => ({})),
    }))

    const { bootstrapMinimalRuntime } = await import('../../client/src/4-runtime/runtime/bootstrapMinimalRuntime')
    const canvas = document.createElement('canvas')

    await expect(bootstrapMinimalRuntime(canvas)).rejects.toThrow('StateManager initialization failed')
  })

  it('throws when EngineController initialization fails', async () => {
    vi.doMock(ENGINE_MODULE, () => ({
      initCore: vi.fn(),
      getStateManagerInstance: vi.fn(() => ({})),
      getEngineController: vi.fn(() => null),
      getNetworkSyncSystem: vi.fn(() => ({})),
      getSystemContext: vi.fn(() => ({})),
    }))

    const { bootstrapMinimalRuntime } = await import('../../client/src/4-runtime/runtime/bootstrapMinimalRuntime')
    const canvas = document.createElement('canvas')

    await expect(bootstrapMinimalRuntime(canvas)).rejects.toThrow('EngineController initialization failed')
  })

  it('throws when NetworkSyncSystem initialization fails', async () => {
    vi.doMock(ENGINE_MODULE, () => ({
      initCore: vi.fn(),
      getStateManagerInstance: vi.fn(() => ({})),
      getEngineController: vi.fn(() => ({})),
      getNetworkSyncSystem: vi.fn(() => null),
      getSystemContext: vi.fn(() => ({})),
    }))

    const { bootstrapMinimalRuntime } = await import('../../client/src/4-runtime/runtime/bootstrapMinimalRuntime')
    const canvas = document.createElement('canvas')

    await expect(bootstrapMinimalRuntime(canvas)).rejects.toThrow('NetworkSyncSystem initialization failed')
  })

  it('throws when System context initialization fails', async () => {
    vi.doMock(ENGINE_MODULE, () => ({
      initCore: vi.fn(),
      getStateManagerInstance: vi.fn(() => ({})),
      getEngineController: vi.fn(() => ({})),
      getNetworkSyncSystem: vi.fn(() => ({})),
      getSystemContext: vi.fn(() => null),
    }))

    const { bootstrapMinimalRuntime } = await import('../../client/src/4-runtime/runtime/bootstrapMinimalRuntime')
    const canvas = document.createElement('canvas')

    await expect(bootstrapMinimalRuntime(canvas)).rejects.toThrow('System context initialization failed')
  })
})


