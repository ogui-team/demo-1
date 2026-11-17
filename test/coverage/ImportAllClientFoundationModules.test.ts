
/**
 * The foundation modules live under 4-runtime/RUNTIME/foundation — this glob and
 * the two dynamic imports below said 4-runtime/foundation, which is a directory
 * that has never existed. Someone renamed the `engine` segment to `4-runtime` and
 * stopped, so the suite could not resolve `Engine` and never reported which
 * directory it meant.
 */
const foundationModules = import.meta.glob('../../client/src/4-runtime/runtime/foundation/**/*.ts', { eager: true })

describe('client foundation module imports', () => {
  it('imports all foundation modules for coverage', () => {
    const count = Object.keys(foundationModules).length
    expect(count).toBeGreaterThanOrEqual(10)
    for (const [path, module] of Object.entries(foundationModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/4-runtime/runtime/foundation/')
    }
  })

  it('verifies key foundation exports are present', async () => {
    const engineModule = await import('../../client/src/4-runtime/runtime/foundation/Engine')
    const gameLoopModule = await import('../../client/src/4-runtime/runtime/foundation/GameLoop')

    expect(engineModule).toBeDefined()
    // Both entry points are live. `initExtended` boots the full engine, `initCore`
    // the core-only path that `bootstrapMinimalRuntime` uses — a mock of one does
    // not intercept the other, which is why mocking `init` there left three.js
    // unmocked and produced "Error creating WebGL context".
    expect(typeof engineModule.initExtended).toBe('function')
    expect(typeof engineModule.initCore).toBe('function')
    expect(typeof engineModule.getStateManagerInstance).toBe('function')
    expect(typeof gameLoopModule.startGameLoop).toBe('function')
    expect(typeof gameLoopModule.onUpdate).toBe('function')
  })
})

