/**
 * World progression — gate checking for all 4 gate types + composite (AND).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `WorldProgressionState` is the per-player ledger of unlocked abilities,
 * completed/failed quests, collected items and player level. Gates and
 * composite gates are checked against this ledger so a quest gate, an act
 * lock, an ability requirement and a level floor all answer from the same
 * numbers. `checkGate` and `checkCompositeGate` are the single owners of
 * "does this player pass this gate".
 *
 * These tests pin:
 * - all four default gate checks (ability, quest completed, item count, level)
 * - composite (AND) gate semantics, including vacuous truth for empty sets
 * - serialisation round-trip (marshal then unmarshal yields an equal state)
 * - idempotency of unlock/collect/complete/set operations
 * - invalid inputs (negative counts, sub-1 levels, unknown state) degrade
 *   safely rather than silently corrupting
 *
 * Every assertion guards a real behaviour; each is written so that
 * reintroducing the corresponding defect makes it FAIL.
 */

import { describe, expect, it } from 'vitest'
import {
  createWorldProgressionState,
  marshalWorldProgressionState,
  unmarshalWorldProgressionState,
  getPlayerLevel,
  getPlayerAbilities,
  getPlayerCollectedItems,
  getPlayerQuests,
  unlockAbility,
  completeQuest,
  startQuest,
  collectItem,
  spendItem,
  getItemCount,
  setPlayerLevel,
  checkGate,
  checkCompositeGate,
  gateRequiresAbility,
  gateRequiresQuestCompleted,
  gateRequiresItemCount,
  gateRequiresLevel,
} from '../../packages/shared-contracts/src/world/world-progression'

const PLAYER = 'player_alpha'

describe('createWorldProgressionState', () => {
  it('creates an empty state with all four maps empty', () => {
    const state = createWorldProgressionState()
    expect(state.abilities.size).toBe(0)
    expect(state.quests.size).toBe(0)
    expect(state.collectedItems.size).toBe(0)
    expect(state.playerLevels.size).toBe(0)
  })

  it('returns a fresh object each call (no shared references)', () => {
    const a = createWorldProgressionState()
    const b = createWorldProgressionState()
    expect(a).not.toBe(b)
    expect(a.abilities).not.toBe(b.abilities)
  })
})

describe('player level', () => {
  it('defaults to level 1 for a player with no level set', () => {
    const state = createWorldProgressionState()
    expect(getPlayerLevel(state, PLAYER)).toBe(1)
  })

  it('sets a level and returns it', () => {
    const state = createWorldProgressionState()
    expect(setPlayerLevel(state, PLAYER, 7)).toBe(7)
    expect(getPlayerLevel(state, PLAYER)).toBe(7)
  })

  it('clamps levels to >= 1', () => {
    const state = createWorldProgressionState()
    expect(setPlayerLevel(state, PLAYER, 0)).toBe(1)
    expect(setPlayerLevel(state, PLAYER, -5)).toBe(1)
    expect(getPlayerLevel(state, PLAYER)).toBe(1)
  })

  it('floors fractional levels', () => {
    const state = createWorldProgressionState()
    expect(setPlayerLevel(state, PLAYER, 3.9)).toBe(3)
    expect(getPlayerLevel(state, PLAYER)).toBe(3)
  })

  it('returns the same level when re-setting to an identical value', () => {
    const state = createWorldProgressionState()
    setPlayerLevel(state, PLAYER, 5)
    expect(setPlayerLevel(state, PLAYER, 5)).toBe(5)
    expect(getPlayerLevel(state, PLAYER)).toBe(5)
  })
})

describe('abilities', () => {
  it('unlocks an ability and returns true the first time', () => {
    const state = createWorldProgressionState()
    expect(unlockAbility(state, PLAYER, 'ability_double_jump')).toBe(true)
    expect(getPlayerAbilities(state, PLAYER)).toContain('ability_double_jump')
  })

  it('returns false when re-unlocking the same ability (idempotent)', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_sprint')
    expect(unlockAbility(state, PLAYER, 'ability_sprint')).toBe(false)
    expect(getPlayerAbilities(state, PLAYER)).toHaveLength(1)
  })

  it('tracks abilities per player', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_double_jump')
    expect(getPlayerAbilities(state, 'player_beta')).toEqual([])
    expect(getPlayerAbilities(state, PLAYER)).toHaveLength(1)
  })
})

describe('quests', () => {
  it('completes a quest and records the outcome', () => {
    const state = createWorldProgressionState()
    expect(completeQuest(state, PLAYER, 'quest_find_key', 'completed')).toBe(true)
    expect(getPlayerQuests(state, PLAYER)).toContainEqual([
      'quest_find_key',
      'completed',
    ])
  })

  it('starts a quest as in-progress', () => {
    const state = createWorldProgressionState()
    expect(startQuest(state, PLAYER, 'quest_slay_beast')).toBe(true)
    expect(getPlayerQuests(state, PLAYER)).toContainEqual([
      'quest_slay_beast',
      'in-progress',
    ])
  })

  it('fails a quest', () => {
    const state = createWorldProgressionState()
    expect(completeQuest(state, PLAYER, 'quest_rescue_npc', 'failed')).toBe(true)
    expect(getPlayerQuests(state, PLAYER)).toContainEqual([
      'quest_rescue_npc',
      'failed',
    ])
  })

  it('returns false when re-setting a quest to the same outcome (idempotent)', () => {
    const state = createWorldProgressionState()
    completeQuest(state, PLAYER, 'quest_x', 'completed')
    expect(completeQuest(state, PLAYER, 'quest_x', 'completed')).toBe(false)
    expect(completeQuest(state, PLAYER, 'quest_x', 'failed')).toBe(true)
    expect(getPlayerQuests(state, PLAYER)).toContainEqual(['quest_x', 'failed'])
  })

  it('tracks quests per player', () => {
    const state = createWorldProgressionState()
    completeQuest(state, PLAYER, 'quest_a', 'completed')
    expect(getPlayerQuests(state, 'player_beta')).toEqual([])
  })
})

describe('collected items', () => {
  it('collects an item and returns the new total', () => {
    const state = createWorldProgressionState()
    expect(collectItem(state, PLAYER, 'item_gold_coin')).toBe(1)
    expect(getItemCount(state, PLAYER, 'item_gold_coin')).toBe(1)
  })

  it('collects multiple of an item and accumulates', () => {
    const state = createWorldProgressionState()
    expect(collectItem(state, PLAYER, 'item_health_potion', 3)).toBe(3)
    expect(collectItem(state, PLAYER, 'item_health_potion', 2)).toBe(5)
    expect(getItemCount(state, PLAYER, 'item_health_potion')).toBe(5)
  })

  it('defaults count to 1', () => {
    const state = createWorldProgressionState()
    expect(collectItem(state, PLAYER, 'item_scroll')).toBe(1)
    expect(getItemCount(state, PLAYER, 'item_scroll')).toBe(1)
  })

  it('returns the current total when count < 1 (no mutation)', () => {
    const state = createWorldProgressionState()
    collectItem(state, PLAYER, 'item_gem', 4)
    expect(collectItem(state, PLAYER, 'item_gem', 0)).toBe(4)
    expect(collectItem(state, PLAYER, 'item_gem', -1)).toBe(4)
    expect(getItemCount(state, PLAYER, 'item_gem')).toBe(4)
  })

  it('returns 0 for an item a player has never collected', () => {
    const state = createWorldProgressionState()
    expect(getItemCount(state, PLAYER, 'item_never_seen')).toBe(0)
  })

  it('spends items and clamps at zero', () => {
    const state = createWorldProgressionState()
    collectItem(state, PLAYER, 'item_arrow', 3)
    expect(spendItem(state, PLAYER, 'item_arrow', 2)).toBe(1)
    expect(spendItem(state, PLAYER, 'item_arrow', 1)).toBe(0)
    expect(getItemCount(state, PLAYER, 'item_arrow')).toBe(0)
    expect(spendItem(state, PLAYER, 'item_arrow', 5)).toBe(0)
  })

  it('tracks items per player', () => {
    const state = createWorldProgressionState()
    collectItem(state, PLAYER, 'item_x', 1)
    expect(getItemCount(state, 'player_beta', 'item_x')).toBe(0)
  })
})

describe('gateRequiresAbility', () => {
  it('passes when the ability is unlocked', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_double_jump')
    expect(gateRequiresAbility(state, PLAYER, 'ability_double_jump')).toBe(true)
  })

  it('fails when the ability is not unlocked', () => {
    const state = createWorldProgressionState()
    expect(gateRequiresAbility(state, PLAYER, 'ability_double_jump')).toBe(false)
  })

  it('fails for a player with no abilities', () => {
    const state = createWorldProgressionState()
    expect(gateRequiresAbility(state, PLAYER, 'any_ability')).toBe(false)
  })
})

describe('gateRequiresQuestCompleted', () => {
  it('passes when the quest is completed', () => {
    const state = createWorldProgressionState()
    completeQuest(state, PLAYER, 'quest_find_key', 'completed')
    expect(gateRequiresQuestCompleted(state, PLAYER, 'quest_find_key')).toBe(true)
  })

  it('fails when the quest is in-progress', () => {
    const state = createWorldProgressionState()
    startQuest(state, PLAYER, 'quest_find_key')
    expect(gateRequiresQuestCompleted(state, PLAYER, 'quest_find_key')).toBe(false)
  })

  it('fails when the quest is failed', () => {
    const state = createWorldProgressionState()
    completeQuest(state, PLAYER, 'quest_find_key', 'failed')
    expect(gateRequiresQuestCompleted(state, PLAYER, 'quest_find_key')).toBe(false)
  })

  it('fails when the quest is unknown', () => {
    const state = createWorldProgressionState()
    expect(gateRequiresQuestCompleted(state, PLAYER, 'quest_unknown')).toBe(false)
  })
})

describe('gateRequiresItemCount', () => {
  it('passes when the count meets the threshold', () => {
    const state = createWorldProgressionState()
    collectItem(state, PLAYER, 'item_coin', 5)
    expect(gateRequiresItemCount(state, PLAYER, 'item_coin', 5)).toBe(true)
    expect(gateRequiresItemCount(state, PLAYER, 'item_coin', 3)).toBe(true)
  })

  it('fails when the count is below the threshold', () => {
    const state = createWorldProgressionState()
    collectItem(state, PLAYER, 'item_coin', 2)
    expect(gateRequiresItemCount(state, PLAYER, 'item_coin', 5)).toBe(false)
  })

  it('fails when the item is unknown', () => {
    const state = createWorldProgressionState()
    expect(gateRequiresItemCount(state, PLAYER, 'item_unknown', 1)).toBe(false)
  })
})

describe('gateRequiresLevel', () => {
  it('passes when the player meets the level floor', () => {
    const state = createWorldProgressionState()
    setPlayerLevel(state, PLAYER, 10)
    expect(gateRequiresLevel(state, PLAYER, 10)).toBe(true)
    expect(gateRequiresLevel(state, PLAYER, 1)).toBe(true)
  })

  it('fails when the player is below the level floor', () => {
    const state = createWorldProgressionState()
    setPlayerLevel(state, PLAYER, 3)
    expect(gateRequiresLevel(state, PLAYER, 5)).toBe(false)
  })

  it('uses level 1 as the default for an unset player', () => {
    const state = createWorldProgressionState()
    expect(gateRequiresLevel(state, PLAYER, 1)).toBe(true)
    expect(gateRequiresLevel(state, PLAYER, 2)).toBe(false)
  })
})

describe('checkGate', () => {
  it('delegates to the provided gateCheck function', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_x')
    const alwaysTrue = () => true
    const alwaysFalse = () => false
    expect(checkGate(state, PLAYER, 'any_gate', alwaysTrue)).toBe(true)
    expect(checkGate(state, PLAYER, 'any_gate', alwaysFalse)).toBe(false)
  })
})

describe('checkCompositeGate', () => {
  it('passes only when every gate passes (AND semantics)', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_a')
    unlockAbility(state, PLAYER, 'ability_b')
    // ability_c is not unlocked
    expect(
      checkCompositeGate(state, PLAYER, [
        'ability_a',
        'ability_b',
      ], gateRequiresAbility),
    ).toBe(true)
    expect(
      checkCompositeGate(state, PLAYER, [
        'ability_a',
        'ability_c',
      ], gateRequiresAbility),
    ).toBe(false)
  })

  it('passes an empty set (vacuous truth)', () => {
    const state = createWorldProgressionState()
    expect(checkCompositeGate(state, PLAYER, [], gateRequiresAbility)).toBe(true)
  })

  it('fails when any single gate in the composite fails', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_a')
    expect(
      checkCompositeGate(state, PLAYER, ['ability_a', 'ability_b'], gateRequiresAbility),
    ).toBe(false)
  })

  it('works across different gate types in one composite', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_dash')
    completeQuest(state, PLAYER, 'quest_prologue', 'completed')
    collectItem(state, PLAYER, 'item_key', 3)
    setPlayerLevel(state, PLAYER, 5)

    expect(
      checkCompositeGate(state, PLAYER, [
        'ability_dash',
        'quest_prologue',
        'item_key',
        'level_floor',
      ], (s, p, g) => {
        if (g === 'ability_dash') return gateRequiresAbility(s, p, 'ability_dash')
        if (g === 'quest_prologue') return gateRequiresQuestCompleted(s, p, 'quest_prologue')
        if (g === 'item_key') return gateRequiresItemCount(s, p, 'item_key', 3)
        if (g === 'level_floor') return gateRequiresLevel(s, p, 5)
        return false
      }),
    ).toBe(true)
  })
})

describe('marshalWorldProgressionState / unmarshalWorldProgressionState', () => {
  it('round-trips a populated state exactly', () => {
    const state = createWorldProgressionState()
    unlockAbility(state, PLAYER, 'ability_double_jump')
    completeQuest(state, PLAYER, 'quest_find_key', 'completed')
    startQuest(state, PLAYER, 'quest_slay_beast')
    collectItem(state, PLAYER, 'item_coin', 7)
    setPlayerLevel(state, PLAYER, 9)

    const ledger = marshalWorldProgressionState(state)
    const rehydrated = unmarshalWorldProgressionState(ledger)

    expect(getPlayerAbilities(rehydrated, PLAYER)).toContain('ability_double_jump')
    expect(getPlayerQuests(rehydrated, PLAYER)).toContainEqual(['quest_find_key', 'completed'])
    expect(getPlayerQuests(rehydrated, PLAYER)).toContainEqual(['quest_slay_beast', 'in-progress'])
    expect(getItemCount(rehydrated, PLAYER, 'item_coin')).toBe(7)
    expect(getPlayerLevel(rehydrated, PLAYER)).toBe(9)
  })

  it('round-trips an empty state', () => {
    const state = createWorldProgressionState()
    const ledger = marshalWorldProgressionState(state)
    const rehydrated = unmarshalWorldProgressionState(ledger)
    expect(getPlayerAbilities(rehydrated, PLAYER)).toEqual([])
    expect(getPlayerQuests(rehydrated, PLAYER)).toEqual([])
    expect(getPlayerCollectedItems(rehydrated, PLAYER)).toEqual([])
    expect(getPlayerLevel(rehydrated, PLAYER)).toBe(1)
  })

  it('unmarshalling does not alias the original state object', () => {
    const state = createWorldProgressionState()
    const ledger = marshalWorldProgressionState(state)
    const rehydrated = unmarshalWorldProgressionState(ledger)
    expect(rehydrated).not.toBe(state)
    expect(rehydrated.abilities).not.toBe(state.abilities)
    unlockAbility(rehydrated, PLAYER, 'ability_new')
    expect(getPlayerAbilities(state, PLAYER)).toEqual([])
  })
})
