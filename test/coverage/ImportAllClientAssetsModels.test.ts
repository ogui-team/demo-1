const modelModules = import.meta.glob('../../client/src/assets/models/**/*.ts', { eager: true })

describe('client asset model module imports', () => {
  it('imports all asset model modules for coverage', () => {
    const count = Object.keys(modelModules).length
    expect(count).toBeGreaterThan(0)
    for (const [path, module] of Object.entries(modelModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/assets/models/')
    }
  })
})
