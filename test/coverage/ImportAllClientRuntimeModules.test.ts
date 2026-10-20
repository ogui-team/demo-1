// @vitest-environment happy-dom

﻿
const runtimeModules: Record<string, unknown> = (import.meta as any).glob('../../client/src/4-runtime/runtime/**/*.ts', { eager: true })

describe('client runtime module imports', () => {
  it('imports all runtime modules for coverage', () => {
    const count = Object.keys(runtimeModules).length
    expect(count).toBeGreaterThan(20)
    for (const [path, module] of Object.entries(runtimeModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/4-runtime/runtime/')
    }
  })

  it('verifies key runtime exports are present and callable', async () => {
    const { bootstrapMinimalRuntime } = await import('../../client/src/4-runtime/runtime/bootstrapMinimalRuntime')
    const { PreloadingStrategy } = await import('../../client/src/4-runtime/runtime/PreloadingStrategy')
    const { PerformanceMonitor } = await import('../../client/src/4-runtime/runtime/PerformanceMonitor')
    const { ModeTransitionManager } = await import('../../client/src/4-runtime/runtime/ModeTransitionManager')

    expect(typeof bootstrapMinimalRuntime).toBe('function')
    expect(typeof PreloadingStrategy).toBe('function')
    expect(typeof PerformanceMonitor).toBe('function')
    expect(typeof ModeTransitionManager).toBe('function')

    const strategy = new PreloadingStrategy()
    expect(typeof strategy.getStats).toBe('function')
    strategy.destroy()
  })
})

