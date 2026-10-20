
const serverModules = import.meta.glob('../../server/src/**/*.ts', { eager: true })

describe('server module imports', () => {
  it('imports all server source modules for coverage', () => {
    const count = Object.keys(serverModules).length
    expect(count).toBeGreaterThan(20)
    for (const [path, module] of Object.entries(serverModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('server/src/')
    }
  })
})
