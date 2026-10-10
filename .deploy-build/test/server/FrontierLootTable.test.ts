/**
 * The server-side loot roll — point 16 of `docs/SCALE_AUDIT_30_POINTS.md`.
 *
 * Before this, `createLootRoller` emitted four fields and never rolled affixes. Since the affix
 * and branding system runs off `DUMMY_ENEMY_KILLED` — which the local `DummyEnemySystem` emits and
 * the server never does — the whole of it was singleplayer-only, and an elite in multiplayer dropped
 * a plain item. These tests pin the parity and, more importantly, pin WHERE the affixes must not
 * appear: on a husk, or on anything that is not gear.
 *
 * The "not on a husk" half matters more than the "on an elite" half. An affixed husk would turn
 * every pack mob into a distinct inventory instance and change how the whole game loots, which is a
 * far worse outcome than the gap this closes.
 */

import { describe, expect, it } from 'vitest'
import {
  PACK_ARCHETYPES_BY_ID,
  createLootRoller,
} from '../../server/src/actor/FrontierLootTable'
import {
  FRONTIER_LOOT_MAX_AFFIXES,
  FRONTIER_LOOT_MIN_AFFIXES,
  decodeFrontierAffixMask,
  isFrontierAffixableItem,
} from '@shared/contracts'

/**
 * Deterministic RNG, so a failure is reproducible from its seed.
 *
 * Warmed up eight draws first, and that is not superstition. Xorshift's FIRST output
 * is strongly correlated with a small seed — seed 1 gave 0.00006 — so an unwarmed
 * generator hands `rollLootTable` a value below every table's `nothingChance` and
 * every roll comes back empty. That looked like a product bug and was a harness bug.
 * With the warm-up, `loot_low` drops on 32 of 50 seeds against an expected 65%.
 */
function seeded(seed: number): () => number {
  let state = (seed >>> 0) || 1
  const next = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 0x1_0000_0000
  }
  for (let i = 0; i < 8; i += 1) next()
  return next
}

function rollFor(archetypeId: string, seed: number) {
  const archetype = PACK_ARCHETYPES_BY_ID.get(archetypeId)
  if (!archetype) throw new Error(`no archetype ${archetypeId}`)
  let counter = 0
  const roller = createLootRoller(() => `drop_${(counter += 1)}`)
  return roller(archetype, { x: 10, y: 5, z: -3 }, seeded(seed))
}

describe('isFrontierAffixableItem', () => {
  it('classifies gear from the authored tables, not from a guess', () => {
    // The real ids both authored tables use. If a table ever grows a new gear prefix, this
    // fails and the predicate has to be widened deliberately.
    for (const gear of ['weapon_scimitar', 'weapon_bow', 'armor_leather', 'armor_chain']) {
      expect(isFrontierAffixableItem(gear)).toBe(true)
    }
    for (const other of [
      'gold_small', 'gold_elite', 'health_medium', 'ammo_9mm', 'ammo_rifle',
      'potion_heal', 'potion_focus', 'rune_shard',
    ]) {
      expect(isFrontierAffixableItem(other)).toBe(false)
    }
  })

  it('is a prefix test, so it must not be fooled by a prefix in the middle', () => {
    expect(isFrontierAffixableItem('trinket_weapon_sword')).toBe(false)
    expect(isFrontierAffixableItem('')).toBe(false)
    expect(isFrontierAffixableItem('weapon')).toBe(false)
  })
})

describe('the server loot roll', () => {
  it('gives an elite gear drop affixes and a distinct-instance marker', () => {
    const affixed = Array.from({ length: 60 }, (_, i) => rollFor('pack_elite', i + 1))
      .flat()
      .filter((drop) => drop.affixes !== undefined)

    expect(affixed.length).toBeGreaterThan(0)
    for (const drop of affixed) {
      expect(drop.enhancementLevel).toBe(0)
      expect(drop.isCorrupted).toBe(false)
      expect(drop.sourceTableId).toBe('loot_elite')
      expect(drop.affixes!.length).toBeGreaterThanOrEqual(FRONTIER_LOOT_MIN_AFFIXES)
      expect(drop.affixes!.length).toBeLessThanOrEqual(FRONTIER_LOOT_MAX_AFFIXES)
      expect(new Set(drop.affixes!).size).toBe(drop.affixes!.length)
      for (const id of drop.affixes!) expect(isFrontierAffixableItem(id) || id.startsWith('of_the_')).toBe(true)
    }
  })

  it('never affixes a husk, so ordinary mobs keep stacking as plain items', () => {
    const plain = Array.from({ length: 120 }, (_, i) => rollFor('pack_common_low', i + 1)).flat()
    expect(plain.length).toBeGreaterThan(0)
    for (const drop of plain) {
      expect(drop.affixes).toBeUndefined()
      expect(drop.enhancementLevel).toBeUndefined()
      expect(drop.sourceTableId).toBeUndefined()
    }
  })

  it('never affixes currency or consumables, even from an elite', () => {
    // The singleplayer rule: an elixir has "no weapon for affixes to sit on".
    const all = Array.from({ length: 400 }, (_, i) => rollFor('pack_elite', i + 1)).flat()
    const wronglyAffixed = all.filter(
      (drop) => drop.affixes !== undefined && !isFrontierAffixableItem(drop.itemId),
    )
    expect(wronglyAffixed.map((d) => d.itemId)).toEqual([])
  })

  it('keeps the affix ids inside the universe both sides share', () => {
    const all = Array.from({ length: 200 }, (_, i) => rollFor('pack_elite', i + 1)).flat()
    const affixed = all.filter((drop) => drop.affixes !== undefined)
    expect(affixed.length).toBeGreaterThan(0)
    for (const drop of affixed) {
      // The client decodes a mask; the ids on the wire must be exactly what it would
      // have produced itself, or the two modes disagree about the same drop. Set
      // equality, not order: the decode is in bit order and the roll is not.
      const mask = drop.affixes!.reduce(
        (acc, id) => acc | (1 << ['of_the_ox', 'of_the_falcon', 'of_the_bear', 'of_the_owl', 'of_the_fox', 'of_the_lion'].indexOf(id)),
        0,
      )
      expect(new Set(decodeFrontierAffixMask(mask))).toEqual(new Set(drop.affixes!))
    }
  })

  it('is reproducible from the roll, so a drop can be rebuilt rather than guessed', () => {
    const first = rollFor('pack_elite', 99)
    const second = rollFor('pack_elite', 99)
    expect(second.map((d) => d.itemId)).toEqual(first.map((d) => d.itemId))
    expect(second.map((d) => d.affixes)).toEqual(first.map((d) => d.affixes))
  })

  it('gives every drop its own world object id, AT the feet the caller passed', () => {
    const drops = rollFor('pack_elite', 7)
    expect(drops.length).toBeGreaterThan(0)
    expect(new Set(drops.map((d) => d.worldObjectId)).size).toBe(drops.length)
    const feetY = 5
    for (const drop of drops) {
      // `rollFor` hands the roller the mob's position, which in the real runtime IS
      // its feet: `FrontierPackRuntime.snapToWalkableSurface` writes
      // `position.y = getWalkableSurfaceHeightAt(x, z)` every tick, and the death
      // position is a copy of that. The roller used to subtract
      // `archetype.halfExtents.y` from an already-feet y, burying every drop
      // 0.9–1.5 m below the ground. Feet is a CONVENTION owned by the pack
      // runtime, not something a consumer re-derives — the drop keeps the y
      // verbatim.
      expect(drop.position.y).toBe(feetY)
    }
  })
})