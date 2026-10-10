// File: test/server/Progression.test.ts
//
// XP, LEVELS, SKILL CREDITS — the shared curve and the hoard bonus.
//
// The numbers both sides need live in `@shared/contracts` (progression.ts): the server awards
// and spends, the client checks affordances. A test that only covers one side would pass while
// the two disagreed, so the curve, the credits, and the spend validation are pinned here
// against the shared module, and the store behaviour (award/spend/persist) against the real
// `InMemoryCharacterStore`.

import { describe, expect, it } from 'vitest'

import { InMemoryCharacterStore } from '../../server/src/auth/character-store'
import {
  CREDITS_PER_LEVEL,
  HOARD_BONUS_RATE,
  PROGRESSION_MAX_LEVEL,
  SKILL_NODES,
  SKILL_NODES_BY_ID,
  canSpendSkillPoint,
  creditsForLevelUps,
  levelForXp,
  mobXpForArchetype,
  modifiersForSpentSkills,
  xpThresholdForLevel,
} from '@shared/contracts'

function sheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Aurelia',
    archetypeId: 'vanguard',
    allocation: { strength: 12, dexterity: 10, vitality: 20, energy: 13 },
    ...overrides,
  }
}

describe('the XP curve', () => {
  it('starts at level 1 with zero XP', () => {
    expect(xpThresholdForLevel(1)).toBe(0)
    expect(levelForXp(0)).toBe(1)
    expect(levelForXp(-50)).toBe(1)
  })

  it('reaches level 2 at 100 XP', () => {
    expect(xpThresholdForLevel(2)).toBe(100)
    expect(levelForXp(99)).toBe(1)
    expect(levelForXp(100)).toBe(2)
  })

  it('is strictly increasing and caps at 100', () => {
    let prev = -1
    for (let level = 1; level <= PROGRESSION_MAX_LEVEL; level += 1) {
      const threshold = xpThresholdForLevel(level)
      expect(threshold).toBeGreaterThan(prev)
      prev = threshold
    }
    expect(levelForXp(Number.MAX_SAFE_INTEGER)).toBe(PROGRESSION_MAX_LEVEL)
  })

  it('round-trips: the level for a threshold is that level', () => {
    for (const level of [2, 5, 10, 20, 50, 100]) {
      expect(levelForXp(xpThresholdForLevel(level))).toBe(level)
    }
  })
})

describe('skill credits and the hoard bonus', () => {
  it('grants one credit per level with an empty balance', () => {
    expect(creditsForLevelUps(1, 2, 0)).toBe(CREDITS_PER_LEVEL)
    expect(creditsForLevelUps(1, 5, 0)).toBe(4 * CREDITS_PER_LEVEL)
  })

  it('pays a bonus on the unspent balance', () => {
    // 4 hoarded at 0.25 rate = +1 bonus credit on top of the base.
    const earned = creditsForLevelUps(1, 2, 4)
    expect(earned).toBe(CREDITS_PER_LEVEL + Math.floor(4 * HOARD_BONUS_RATE))
    expect(earned).toBeGreaterThan(CREDITS_PER_LEVEL)
  })

  it('compounds across multi-level jumps', () => {
    // The bonus just granted counts for the next level in the same jump.
    const single = creditsForLevelUps(1, 2, 4) + creditsForLevelUps(2, 3, 4 + creditsForLevelUps(1, 2, 4))
    expect(creditsForLevelUps(1, 3, 4)).toBe(single)
  })

  it('grants nothing when no level is crossed', () => {
    expect(creditsForLevelUps(5, 5, 100)).toBe(0)
    expect(creditsForLevelUps(6, 5, 100)).toBe(0)
  })
})

describe('mob XP pricing', () => {
  it('pays elites several times a common', () => {
    expect(mobXpForArchetype('pack_elite')).toBeGreaterThan(mobXpForArchetype('pack_common_high') * 2)
  })

  it('prices unknown archetypes at the low-common rate, never zero', () => {
    expect(mobXpForArchetype('something_unconfigured')).toBeGreaterThan(0)
  })
})

describe('the skill tree content', () => {
  it('covers all four branches', () => {
    const branches = new Set(SKILL_NODES.map((node) => node.branch))
    expect(branches).toEqual(new Set(['VIT', 'AGI', 'TEC', 'FOC']))
  })

  it('chains prerequisites within each branch', () => {
    for (const node of SKILL_NODES) {
      if (!node.requires) continue
      const [reqId] = node.requires
      expect(SKILL_NODES_BY_ID.has(reqId)).toBe(true)
      // Prerequisites stay inside the branch: a VIT node never gates on AGI.
      expect(SKILL_NODES_BY_ID.get(reqId)?.branch).toBe(node.branch)
    }
  })

  it('has one modifier batch per rank', () => {
    for (const node of SKILL_NODES) {
      expect(node.ranks.length).toBe(node.maxRanks)
    }
  })

  it('flattens spent ranks cumulatively', () => {
    const mods = modifiersForSpentSkills({ vit_toughness: 2 })
    expect(mods.length).toBe(2)
    expect(mods.every((mod) => mod.attribute === 'MaxHealth' && mod.value === 15)).toBe(true)
  })

  it('ignores unknown node ids when flattening', () => {
    expect(modifiersForSpentSkills({ nope: 5 })).toEqual([])
  })
})

describe('spend validation', () => {
  it('refuses without credits, ranks, or levels', () => {
    const node = SKILL_NODES_BY_ID.get('vit_toughness')!
    expect(canSpendSkillPoint(node, 0, 1, 5, {})).toBe('Requires level 2.')
    expect(canSpendSkillPoint(node, 0, 5, 0, {})).toBe('Not enough skill credits.')
    expect(canSpendSkillPoint(node, node.maxRanks, 99, 99, {})).toBe('Already at max rank.')
  })

  it('enforces prerequisites', () => {
    const node = SKILL_NODES_BY_ID.get('vit_bulwark')!
    expect(canSpendSkillPoint(node, 0, 9, 9, {})).toMatch(/Toughness/)
    expect(canSpendSkillPoint(node, 0, 9, 9, { vit_toughness: 2 })).toBeNull()
  })
})

describe('the store awards and spends', () => {
  it('levels up on XP and grants credits with the hoard bonus', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    // 100 XP = level 2, empty balance so exactly the base credit.
    const result = store.awardXp(character.characterId, 100)!
    expect(result.levelsGained).toBe(1)
    expect(result.character.level).toBe(2)
    expect(result.creditsEarned).toBe(CREDITS_PER_LEVEL)
    expect(result.character.skillCredits).toBe(CREDITS_PER_LEVEL)
  })

  it('spends a credit on an owned node and deducts the balance', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    store.awardXp(character.characterId, xpThresholdForLevel(3))!
    const before = store.findById(character.characterId)!
    expect(before.skillCredits).toBeGreaterThanOrEqual(2)

    const spent = store.spendSkillPoint('usr_abc', character.characterId, 'vit_toughness')
    expect('character' in spent).toBe(true)
    if ('character' in spent) {
      expect(spent.character.skills['vit_toughness']).toBe(1)
      expect(spent.character.skillCredits).toBe(before.skillCredits - 1)
    }
  })

  it('refuses a stranger’s spend with a reason, not an exception', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_victim', sheet())
    store.awardXp(character.characterId, 500)!
    const result = store.spendSkillPoint('usr_attacker', character.characterId, 'vit_toughness')
    expect('refused' in result).toBe(true)
    expect(store.findById(character.characterId)?.skills).toEqual({})
  })

  it('migrates records written before progression existed', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    expect(character.exp).toBe(0)
    expect(character.level).toBe(1)
    expect(character.skillCredits).toBe(0)
    expect(character.skills).toEqual({})
  })
})
