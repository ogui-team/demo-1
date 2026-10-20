
const coreModules = import.meta.glob('../../client/src/1-kernel/core/**/*.ts', { eager: true })

describe('client core module imports', () => {
  it('imports all core engine modules for coverage', () => {
    const count = Object.keys(coreModules).length
    expect(count).toBeGreaterThan(40)
    for (const [path, module] of Object.entries(coreModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/1-kernel/core/')
    }
  })

  it('verifies key core public API exports', async () => {
    const {
      Entity,
      EntityManager,
      TransformSystem,
      gameBus,
      logEvent,
      registerSystem,
      EngineController,
      RuntimePerformanceMode,
      getRuntimePerformanceMode,
    } = await import('../../client/src/1-kernel/core/public-api')

    expect(typeof Entity).toBe('function')
    expect(typeof EntityManager).toBe('function')
    expect(typeof TransformSystem).toBe('function')
    expect(typeof gameBus).toBe('object')
    expect(typeof logEvent).toBe('function')
    expect(typeof registerSystem).toBe('function')
    expect(typeof EngineController).toBe('function')
    expect(typeof RuntimePerformanceMode).toBe('object')
    expect(typeof getRuntimePerformanceMode).toBe('function')
  })
})


