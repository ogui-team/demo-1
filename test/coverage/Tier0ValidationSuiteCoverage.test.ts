import { describe, expect, it, vi } from 'vitest'

describe('Tier0ValidationSuite coverage', () => {
  it('loads Tier0ValidationSuite and verifies it can be instantiated', async () => {
    const module = await import('../../client/src/4-runtime/testing/Tier0ValidationSuite')
    expect(module.Tier0ValidationSuite).toBeDefined()

    const suite = new module.Tier0ValidationSuite()
    expect(typeof suite.runAllTests).toBe('function')
  })

  // SCOPED TIMEOUT, and the number comes from measurements rather than a guess.
  //
  // This test runs the whole Tier0 validation suite, so its cost IS the subject
  // under test — unlike a test that merely loads a module, where a large cost is
  // an accident worth removing instead of funding. Two isolated runs measured
  // 10,974 ms and 16,010 ms against a default `testTimeout` of 30,000 ms, so the
  // default was already inside this test's own normal range. A full parallel run
  // on a loaded machine stretches the same work by roughly 7x — that is the factor
  // `BootstrapPhaseContracts` actually showed — and the result was `Test timed
  // out in 30000ms` with nothing wrong in it.
  //
  // 120 s covers the worst observed case (16 s x 7) with headroom, and a real
  // hang still fails well inside it. The failure this guards against is a hang,
  // and a hang does not become less hang-like by being given more room.
  //
  // The 11 s -> 16 s spread is itself the argument against a tight number: any
  // budget chosen from a single run would be wrong by the load on the day.
  //
  // The dynamic import below stays dynamic on purpose: `vi.doMock` is NOT hoisted,
  // so it only affects imports that happen after it. Making these static would
  // silently swap the mocked module graph for the real one — which is a much
  // worse failure than a slow test, because it would still pass.
  it('runs the Tier0 validation suite with mocked dynamic imports', async () => {
    vi.doMock('../../client/src/2-systems/gameplay/game/GameLaunchCoordinator', () => ({
      GameLaunchCoordinator: class {},
    }))
    vi.doMock('../../client/src/3-network/CollisionAuthoritySystem', () => ({
      CollisionAuthoritySystem: class {},
    }))
    vi.doMock('../../client/src/3-network/MapCollisionData', () => ({
      getMapCollisionLayout: () => ({ boxes: [] }),
    }))
    vi.doMock('../../client/src/1-kernel/core/EventListenerRegistry', () => ({
      EventListenerRegistry: class {
        private listeners = new Map<string, ((event: any) => void)[]>()
        addEventListener(element: any, event: string, callback: () => void) {
          this.listeners.set(event, [callback])
        }
        getListenerCount() {
          return Array.from(this.listeners.values()).flat().length
        }
        dispose() {
          this.listeners.clear()
        }
      },
    }))
    vi.doMock('../../client/src/4-runtime/ui/InventoryGridUI', () => ({
      InventoryGridUI: class {
        constructor() {}
      },
    }))
    vi.doMock('../../client/src/4-runtime/ui/InGameModePanel', () => ({
      InGameModePanel: class {
        constructor() {}
      },
    }))
    vi.doMock('../../client/src/1-kernel/core/InputManager', () => ({
      InputManager: class {
        disable() {}
      },
    }))

    const module = await import('../../client/src/4-runtime/testing/Tier0ValidationSuite')
    const suite = new module.Tier0ValidationSuite()

    const results = await suite.runAllTests()
    expect(Array.isArray(results)).toBe(true)
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((result: any) => typeof result.passed === 'boolean')).toBe(true)
  }, 120_000)
})