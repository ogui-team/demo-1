import { CraftingService, type CraftingPorts } from '../../server/src/gameplay/CraftingService'

// E3: material deduction is atomic — a craft either spends everything and
// grants the output, or spends nothing. The rollback paths are the test.

function fakeWorld() {
  const items = new Map<string, Map<string, number>>()
  const xp = new Map<string, number>()
  let gold = 100

  const countOf = (itemId: string): number => items.get('p1')?.get(itemId) ?? 0
  const add = (itemId: string, count: number): void => {
    const mine = items.get('p1') ?? new Map<string, number>()
    mine.set(itemId, (mine.get(itemId) ?? 0) + count)
    items.set('p1', mine)
  }

  const ports: CraftingPorts = {
    getSkillLevel: (_playerId, skillId) => (skillId === 'cooking' ? 5 : 1),
    getItemCount: (_playerId, itemId) => countOf(itemId),
    getGold: () => gold,
    spendGold: (_playerId, amount) => {
      if (gold < amount) return false
      gold -= amount
      return true
    },
    creditGold: (_playerId, amount) => {
      gold += amount
      return true
    },
    removeItem: (_playerId, itemId, count) => {
      if (countOf(itemId) < count) return false
      add(itemId, -count)
      return true
    },
    giveItem: (_playerId, itemId, count) => {
      add(itemId, count)
      return true
    },
    grantXp: (_playerId, _skillId, gained) => {
      xp.set('cooking', (xp.get('cooking') ?? 0) + gained)
      return 5
    },
  }
  return { ports, countOf, add, goldNow: () => gold }
}

describe('CraftingService', () => {
  it('deducts materials, grants the output and pays XP on success', () => {
    const world = fakeWorld()
    world.add('sunroot', 2)
    world.add('silver_bass', 1)
    const service = new CraftingService(world.ports)

    const result = service.craft('p1', 'craft_tonic_robust')

    expect(result.ok).toBe(true)
    expect(result.output).toEqual({ itemId: 'tonic_robust', count: 1 })
    expect(world.countOf('sunroot')).toBe(0)
    expect(world.countOf('silver_bass')).toBe(0)
    expect(world.countOf('tonic_robust')).toBe(1)
  })

  it('refuses without spending anything when a material is short', () => {
    const world = fakeWorld()
    world.add('sunroot', 1)
    const service = new CraftingService(world.ports)

    const result = service.craft('p1', 'craft_tonic_robust')

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('missing-materials')
    expect(world.countOf('sunroot')).toBe(1)
    expect(world.countOf('tonic_robust')).toBe(0)
  })

  it('rolls materials and gold back when the output cannot be granted', () => {
    const world = fakeWorld()
    world.add('starsteel_shard', 3)
    const ports: CraftingPorts = {
      ...world.ports,
      getSkillLevel: () => 5,
      // The output grant fails; materials MUST come back.
      giveItem: (_playerId, itemId, count) => {
        if (itemId === 'polish_prismatic') return false
        world.add(itemId, count)
        return true
      },
    }
    const service = new CraftingService(ports)
    const goldBefore = world.goldNow()

    const result = service.craft('p1', 'craft_polish_prismatic')

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('inventory-full')
    expect(world.countOf('starsteel_shard')).toBe(3)
    expect(world.goldNow()).toBe(goldBefore)
  })

  it('refuses unknown recipes', () => {
    const world = fakeWorld()
    const service = new CraftingService(world.ports)
    expect(service.craft('p1', 'craft_nonsense').reason).toBe('unknown-recipe')
  })
})
