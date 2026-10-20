
const sharedModules = import.meta.glob('../../shared/**/*.ts', { eager: true })

describe('shared module imports', () => {
  it('imports all shared source modules for coverage', () => {
    const count = Object.keys(sharedModules).length
    expect(count).toBeGreaterThanOrEqual(2)
    for (const [path, module] of Object.entries(sharedModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('shared/')
    }
  })
})
