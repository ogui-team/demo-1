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
vi.mock('../../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../client/src/4-runtime/runtime/foundation/Engine')>()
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
    // NOTHING THAT OWNS THE ATMOSPHERE IS OVERRIDDEN HERE.
    //
    // This call used to pass `fogDensity: 0.02, fogColor: 0x334444` and the two
    // light intensities. `Engine.initCore` spreads its options over
    // `bootstrapCoreEngine`'s defaults, so the boot path silently beat every
    // reader that had already been moved onto the shared fog constant — which is
    // why the editor stayed black through a fix that had changed four owners
    // correctly. The assertion is inverted on purpose: it pins the absence, so
    // re-adding an override fails here instead of showing up as a dark editor.
    expect(Engine.initCore).toHaveBeenCalledWith(canvas, {})
    const overrides = (Engine.initCore as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][1] as Record<string, unknown>
    expect(overrides).not.toHaveProperty('fogDensity')
    expect(overrides).not.toHaveProperty('fogColor')
    expect(overrides).not.toHaveProperty('ambientLightIntensity')
    expect(overrides).not.toHaveProperty('directionalLightIntensity')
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
