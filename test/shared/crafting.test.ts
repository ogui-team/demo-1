import {
  AURELIA_GATHERING_NODES,
  createGatheringState,
  gather,
} from '../../packages/shared-contracts/src/gameplay/gathering-skills'
import { CATALOG_MAP } from '../../packages/shared-contracts/src/gameplay/item-catalog'
import {
  CRAFTING_RECIPES,
  evaluateCraft,
  getCraftingRecipe,
} from '../../packages/shared-contracts/src/gameplay/crafting'

// E3: one recipe table, one node table — and every yield/output must be a
// real catalog item, or the server would grant items its own inventory
// refuses (giveItem validates against the catalog).

describe('crafting recipes', () => {
  it('ships the six authored recipes with catalog-valid inputs and outputs', () => {
    expect(CRAFTING_RECIPES.map((r) => r.id)).toEqual([
      'craft_tonic_robust',
      'craft_draught_arcane',
      'craft_stew_bodo',
      'craft_elixir_night_hunter',
      'craft_whetstone_starsteel',
      'craft_polish_prismatic',
    ])
    for (const recipe of CRAFTING_RECIPES) {
      expect(CATALOG_MAP.has(recipe.output.itemId)).toBe(true)
      for (const input of recipe.inputs) {
        expect(CATALOG_MAP.has(input.itemId)).toBe(true)
      }
    }
  })

  it('evaluates gates in order: level, then materials, then gold', () => {
    const polish = getCraftingRecipe('craft_polish_prismatic')!
    const counts = new Map([['starsteel_shard', 3]])

    expect(evaluateCraft(polish, 1, counts, 100).reason).toBe('level-too-low')
    expect(evaluateCraft(polish, 3, new Map(), 100).reason).toBe('missing-materials')
    expect(evaluateCraft(polish, 3, counts, 10).reason).toBe('insufficient-gold')
    expect(evaluateCraft(polish, 3, counts, 50).ok).toBe(true)
  })
})

describe('authored gathering nodes', () => {
  it('has unique ids and catalog-valid yields', () => {
    const ids = AURELIA_GATHERING_NODES.map((n) => n.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const node of AURELIA_GATHERING_NODES) {
      for (const y of node.yields) expect(CATALOG_MAP.has(y.itemId)).toBe(true)
    }
  })

  it('refuses night-only nodes by day and pays them at night', () => {
    const state = createGatheringState(AURELIA_GATHERING_NODES)
    const eel = AURELIA_GATHERING_NODES.find((n) => n.id === 'node_lake_eel')!

    const byDay = gather(state, 'p1', eel.id, 1000, 12)
    expect(byDay.result.ok).toBe(false)
    expect(byDay.result.reason).toBe('night-only')

    const noClock = gather(state, 'p1', eel.id, 1000)
    expect(noClock.result.ok).toBe(false)
    expect(noClock.result.reason).toBe('night-only')

    // Level the fisher up through the XP curve first (level 2 needs 100 XP:
    // 4 bass gathers at 30 XP each), then gather at 23:00.
    let working = state
    for (let i = 0; i < 4; i += 1) {
      const bass = AURELIA_GATHERING_NODES[i % 3]
      working = gather(working, 'p1', bass.id, 2000 + i * 100_000, 12).nextState
    }
    const atNight = gather(working, 'p1', eel.id, 500_000, 23)
    expect(atNight.result.ok).toBe(true)
    expect(atNight.result.yields).toEqual([{ itemId: 'cursed_eel', count: 1 }])
  })
})
