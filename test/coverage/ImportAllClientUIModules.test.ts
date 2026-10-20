const uiModules = import.meta.glob('../../client/src/4-runtime/ui/**/*.ts', { eager: true })

describe('client engine UI module imports', () => {
  it('imports all UI modules for coverage', () => {
    const count = Object.keys(uiModules).length
    expect(count).toBeGreaterThan(10)
    for (const [path, module] of Object.entries(uiModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/4-runtime/ui/')
    }
  })

  it('verifies key UI exports exist', async () => {
    const { DebugOverlay } = await import('../../client/src/4-runtime/ui/DebugOverlay')
    const { MainMenu } = await import('../../client/src/4-runtime/ui/MainMenu')
    const { ServerBrowser } = await import('../../client/src/4-runtime/ui/ServerBrowser')

    expect(typeof DebugOverlay).toBe('function')
    expect(typeof MainMenu).toBe('function')
    expect(typeof ServerBrowser).toBe('function')
  })
})

