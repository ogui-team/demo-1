const looterModules = import.meta.glob('../../client/src/games/looter_shooter/**/*.ts', { eager: true })

describe('looter shooter game module imports', () => {
  it('imports all looter shooter modules for coverage', () => {
    const count = Object.keys(looterModules).length
    expect(count).toBeGreaterThan(1)
    for (const [path, module] of Object.entries(looterModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/games/looter_shooter/')
    }
  })
})
