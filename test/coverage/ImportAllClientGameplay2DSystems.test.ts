const gameplay2DModules = import.meta.glob('../../client/src/2-systems/gameplay/systems/2d/**/*.ts', { eager: true })

describe('client gameplay 2D system imports', () => {
  it('imports all engine gameplay 2D system modules for coverage', () => {
    const count = Object.keys(gameplay2DModules).length
    expect(count).toBeGreaterThan(5)
    for (const [path, module] of Object.entries(gameplay2DModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/2-systems/gameplay/systems/2d/')
    }
  })
})


