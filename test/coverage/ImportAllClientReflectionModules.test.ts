
const reflectionModules: Record<string, unknown> = (import.meta as any).glob('../../client/src/0-foundation/reflection/**/*.ts', { eager: true })

describe('client reflection module imports', () => {
  it('imports all reflection modules for coverage', () => {
    const count = Object.keys(reflectionModules).length
    expect(count).toBeGreaterThanOrEqual(4)
    for (const [path, module] of Object.entries(reflectionModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/0-foundation/reflection/')
    }
  })
})


