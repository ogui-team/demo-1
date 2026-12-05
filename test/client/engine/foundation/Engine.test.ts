import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOG_DEFAULTS } from '../../../../client/src/0-foundation/foundation/fogAtmosphereDefaults'

const engineImportPath = '../../../../client/src/4-runtime/runtime/foundation/Engine'

// WHY THIS TOP-LEVEL AWAIT EXISTS, AND WHY IT IS NOT THE SAME AS HOISTING
// ------------------------------------------------------------------------
// Every test below does `await import(engineImportPath)`, and that stays — see
// the warning further down. Measured in isolation, the FIRST of those imports
// costs 3,087 ms and tests 2-6 cost 50-83 ms each, so essentially the entire
// cost is the module graph being TRANSFORMED, once, and the remaining per-test
// cost is just re-evaluating an already-compiled body.
//
// Left as-is, that one-time 3 s transform is charged to whichever test runs
// first. Under a full parallel suite on a loaded machine it stretches past the
// 30 s `testTimeout` and reports `Test timed out in 30000ms` with nothing wrong
// in it — the timeout is measuring the compiler, not the assertions.
//
// Importing here instead pays the transform during COLLECTION, which is not
// bounded by `testTimeout`, so the first test's measured body drops from ~3 s to
// the same ~60 ms as its siblings.
//
// WHAT THIS MUST NOT DO: collapse the per-test module instances. `beforeEach`
// calls `vi.resetModules()`, which clears the module REGISTRY — that is what lets
// test 1 mutate `fogDensity` and test 2 still observe the pristine default. Vite's
// transform cache is a separate layer from that registry, so warming the
// transform here leaves the reset-and-re-evaluate behaviour intact. Replacing
// the per-test dynamic imports with a static import WOULD break the isolation and
// make these tests order-dependent, which is why they were dynamic in the first
// place. The prediction that this is a pure win — all 6 still pass, and test 1
// falls to ~60 ms — is what makes it verifiable rather than hopeful.
beforeAll(async () => {
  await import(engineImportPath)
  // The import is the whole engine; under the full parallel suite it took over
  // the default 30 s hook budget. The budget is about load, not correctness.
}, 120_000)

describe('Engine foundation helpers', () => {
  let consoleError: ReturnType<typeof vi.spyOn>
  let consoleWarn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  it('returns default config and applies updates', async () => {
    const Engine = await import(engineImportPath)

    const original = Engine.getConfig()
    // The atmosphere default has ONE owner — `fogAtmosphereDefaults` — and these
    // expectations derive from it rather than restating it. They used to be the
    // literals `0.08 / 0x1a1a1a`, which is a black screen at 25 m; the engine
    // moved to the shared value and this test kept asserting the old one.
    expect(original.fogDensity).toBe(FOG_DEFAULTS.density)
    expect(original.fogColor).toBe(FOG_DEFAULTS.color)

    Engine.setConfig({ fogDensity: 0.25, ambientLightIntensity: 0.8 })
    const updated = Engine.getConfig()
    expect(updated.fogDensity).toBe(0.25)
    expect(updated.ambientLightIntensity).toBe(0.8)
  })

  it('toggles graphics pipeline mode as expected', async () => {
    const Engine = await import(engineImportPath)

    expect(Engine.getGraphicsPipeline()).toBe('PS1')

    Engine.toggleGraphicsPipeline()
    expect(Engine.getGraphicsPipeline()).toBe('CrunchyModern')

    Engine.setGraphicsPipeline(false)
    expect(Engine.getGraphicsPipeline()).toBe('PS1')
  })

  it('fails engine state operations when state manager is unavailable', async () => {
    const Engine = await import(engineImportPath)

    expect(Engine.getEngineState('test.path')).toBeNull()
    expect(Engine.setEngineState('test.path', 123)).toBe(false)
    expect(Engine.updateEngineState({ foo: 'bar' })).toEqual({})

    const unsubscribe = Engine.subscribeToEngineState('test.path', () => {})
    expect(typeof unsubscribe).toBe('function')
    expect(consoleError).toHaveBeenCalled()
  })

  it('reports failed app state transitions when EngineController is missing', async () => {
    const Engine = await import(engineImportPath)

    expect(Engine.transitionAppState('play')).toBe(false)
    expect(consoleError).toHaveBeenCalledWith('[Engine] EngineController not initialised')
  })

  it('warns when creating a local player entity without an entity manager', async () => {
    const Engine = await import(engineImportPath)

    Engine.createLocalPlayerEntity(0xff00ff)
    expect(consoleWarn).toHaveBeenCalledWith('[Engine] EntityManager not available')
  })

  it('returns safe defaults when SaveLoadManager is not initialized', async () => {
    const Engine = await import(engineImportPath)

    expect(Engine.saveMap('test')).toBe(false)
    expect(Engine.loadMap('missing')).toEqual({ success: false, entitiesCreated: 0, settingsApplied: 0 })
    expect(Engine.listMaps()).toEqual([])
    expect(Engine.deleteMap('missing')).toBe(false)
    expect(Engine.exportMap('missing')).toBe('')
    expect(Engine.importMap('{}')).toEqual({ success: false, entitiesCreated: 0, settingsApplied: 0 })
    expect(Engine.getMapInfo('missing')).toBeNull()
    expect(consoleWarn).toHaveBeenCalled()
  })
})
