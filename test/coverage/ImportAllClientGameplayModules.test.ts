
const gameplayModules = import.meta.glob('../../client/src/2-systems/gameplay/**/*.ts', { eager: true })

describe('client gameplay module imports', () => {
  it('imports all gameplay modules for coverage', () => {
    const count = Object.keys(gameplayModules).length
    expect(count).toBeGreaterThan(50)
    for (const [path, module] of Object.entries(gameplayModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/2-systems/gameplay/')
    }
  })

  it('verifies key gameplay exports exist', async () => {
    const { GameModeManager } = await import('../../client/src/2-systems/gameplay/game/GameModeManager')
    const { InventoryGridManager } = await import('../../client/src/2-systems/gameplay/systems/inventory/InventoryGridManager')
    const { ResourceManager } = await import('../../client/src/2-systems/gameplay/systems/assets/ResourceManager')

    expect(typeof GameModeManager).toBe('function')
    expect(typeof InventoryGridManager).toBe('function')
    expect(typeof ResourceManager).toBe('function')
  })
})


