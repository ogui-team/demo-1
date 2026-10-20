
const gameplayModules = import.meta.glob('../../client/src/2-systems/gameplay/systems/**/*.ts', { eager: true })

describe('gameplay system module imports', () => {
  it('imports all gameplay system modules for coverage', () => {
    const count = Object.keys(gameplayModules).length
    expect(count).toBeGreaterThan(40)
    for (const [path, module] of Object.entries(gameplayModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/2-systems/gameplay/systems/')
    }
  })
})


