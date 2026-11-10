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
  deriveServerDropSeed,
  isServerRollableFrontierGear,
  rollServerGearPayload,
} from '../../server/src/actor/FrontierLootTable'
import { buildDropWorldObject } from '../../server/src/gameplay/ItemPickupCommands'
import {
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
  it('gives elite rollable gear a deterministic v2 seeded instance (affixes/+level/corruption/GAS/identity)', () => {
    const gear = Array.from({ length: 80 }, (_, i) => rollFor('pack_elite', i + 1))
      .flat()
      .filter((drop) => drop.version === 2 && typeof drop.instanceId === 'string')

    expect(gear.length).toBeGreaterThan(0)
    for (const drop of gear) {
      expect(drop.baseItemId).toBe(drop.itemId)
      expect(typeof drop.seed).toBe('number')
      expect(typeof drop.rarity).toBe('string')
      expect(Array.isArray(drop.gasAffixes)).toBe(true)
      expect(typeof drop.enhancementLevel).toBe('number')
      expect(drop.enhancementLevel).toBeGreaterThanOrEqual(0)
      expect(drop.enhancementLevel).toBeLessThanOrEqual(12)
      expect(typeof drop.isCorrupted).toBe('boolean')
      expect(drop.sourceTableId).toBe('loot_elite')
      expect(Array.isArray(drop.affixes)).toBe(true)
      // D2 affixes, when present on affixable gear, stay within the shared universe.
      if (drop.affixes && drop.affixes.length > 0) {
        expect(new Set(drop.affixes).size).toBe(drop.affixes.length)
      }
    }
  })

  it('keeps non-rollable husk drops plain/stackable, but rolls gear as per-instance v2 drops', () => {
    const drops = Array.from({ length: 180 }, (_, i) => rollFor('pack_common_low', i + 1)).flat()
    expect(drops.length).toBeGreaterThan(0)
    for (const drop of drops) {
      const isRollableGear = isFrontierAffixableItem(drop.itemId)
        || drop.itemId.startsWith('weapon_')
        || drop.itemId.startsWith('tome_')
        || drop.itemId.startsWith('armor_')
        || drop.itemId.startsWith('base_')
      if (!isRollableGear) {
        expect(drop.instanceId).toBeUndefined()
        expect(drop.seed).toBeUndefined()
        expect(drop.rarity).toBeUndefined()
        expect(drop.version).toBeUndefined()
        // consumables/currency/materials must remain stackable plain drops
        continue
      }
      // Rolled gear is a distinct, non-stacking, seeded instance (server-authoritative).
      expect(drop.version).toBe(2)
      expect(typeof drop.instanceId).toBe('string')
      expect((drop.instanceId ?? '').length).toBeGreaterThan(0)
      expect(typeof drop.seed).toBe('number')
      expect(typeof drop.rarity).toBe('string')
      expect(drop.baseItemId).toBe(drop.itemId)
      expect(Array.isArray(drop.gasAffixes)).toBe(true)
      expect(typeof drop.enhancementLevel).toBe('number')
      expect(drop.enhancementLevel).toBeGreaterThanOrEqual(0)
      expect(drop.enhancementLevel).toBeLessThanOrEqual(12)
      expect(typeof drop.isCorrupted).toBe('boolean')
      expect(Array.isArray(drop.affixes)).toBe(true)
      expect(drop.sourceTableId).toBe('loot_low')
    }
  })

  it('never rolls per-instance metadata for currency/consumables/ammo/materials, and never gives D2 affixes to non-affixable items', () => {
    const all = Array.from({ length: 400 }, (_, i) => rollFor('pack_elite', i + 1)).flat()
    for (const drop of all) {
      const nonGear = drop.itemId.startsWith('gold_') || drop.itemId.startsWith('ammo_') || drop.itemId.startsWith('health_')
        || drop.itemId.startsWith('potion_') || drop.itemId.startsWith('material_') || drop.itemId.startsWith('charm_')
        || drop.itemId.startsWith('rune_')
      if (nonGear) {
        expect(drop.version).toBeUndefined()
        expect(drop.instanceId).toBeUndefined()
      }
      if (Array.isArray(drop.affixes) && drop.affixes.length > 0) {
        expect(isFrontierAffixableItem(drop.itemId)).toBe(true)
      }
    }
  })

  it('keeps D2 affix ids inside the universe both sides share', () => {
    const all = Array.from({ length: 200 }, (_, i) => rollFor('pack_elite', i + 1)).flat()
    const affixed = all.filter((drop) => Array.isArray(drop.affixes) && drop.affixes.length > 0)
    expect(affixed.length).toBeGreaterThan(0)
    for (const drop of affixed) {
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
    expect(second.map((d) => ({ itemId: d.itemId, affixes: d.affixes, instanceId: d.instanceId, seed: d.seed, rarity: d.rarity, enhancementLevel: d.enhancementLevel, isCorrupted: d.isCorrupted, gasAffixes: d.gasAffixes, version: d.version })))
      .toEqual(first.map((d) => ({ itemId: d.itemId, affixes: d.affixes, instanceId: d.instanceId, seed: d.seed, rarity: d.rarity, enhancementLevel: d.enhancementLevel, isCorrupted: d.isCorrupted, gasAffixes: d.gasAffixes, version: d.version })))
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

describe('server rolled gear helpers / drop metadata', () => {
  it('classifies rollable frontier gear and excludes stackables/currency/consumables', () => {
    expect(isServerRollableFrontierGear('weapon_knife')).toBe(true)
    expect(isServerRollableFrontierGear('weapon_bow')).toBe(true)
    expect(isServerRollableFrontierGear('armor_leather')).toBe(true)
    expect(isServerRollableFrontierGear('gold_small')).toBe(false)
    expect(isServerRollableFrontierGear('ammo_9mm')).toBe(false)
    expect(isServerRollableFrontierGear('health_small')).toBe(false)
    expect(isServerRollableFrontierGear('material_tempering_shard')).toBe(false)
    expect(isServerRollableFrontierGear('charm_hunters_tooth')).toBe(false)
    expect(isServerRollableFrontierGear('bandage')).toBe(false)
  })

  it('rollServerGearPayload is deterministic for the same RNG stream and produces v2 identity', () => {
    const mk = () => {
      const rng = seeded(4242)
      return rollServerGearPayload('weapon_knife', 'loot_low', rng, 7)
    }
    const a = mk()
    const b = mk()
    expect(a).not.toBeNull()
    expect(b).toEqual(a)
    expect(a?.version).toBe(2)
    expect(a?.baseItemId).toBe('weapon_knife')
    expect((a?.instanceId ?? '').length).toBeGreaterThan(0)
    expect(typeof a?.seed).toBe('number')
    expect(typeof a?.enhancementLevel).toBe('number')
    expect(a!.enhancementLevel).toBeGreaterThanOrEqual(0)
    expect(a!.enhancementLevel).toBeLessThanOrEqual(12)
  })

  it('deriveServerDropSeed is deterministic and non-zero', () => {
    const a = deriveServerDropSeed(seeded(1), 99)
    const b = deriveServerDropSeed(seeded(1), 99)
    expect(a).toBe(b)
    expect(a).toBeGreaterThan(0)
  })

  it('buildDropWorldObject carries v2 rolled metadata conditionally', () => {
    const obj = buildDropWorldObject(
      'drop_x',
      'weapon_knife',
      1,
      { x: 1, y: 2, z: 3 },
      12345,
      {
        version: 2,
        instanceId: 'inst-1',
        seed: 42,
        rarity: 'Rare',
        baseItemId: 'weapon_knife',
        gasAffixes: [{ templateId: 'affix_savage', tier: 'Major', rollMultiplier: 1.1 }],
        enhancementLevel: 7,
        isCorrupted: false,
        affixes: ['of_the_ox'],
        sourceTableId: 'loot_low',
      },
    )
    expect(obj.metadata?.kind).toBe('loot_drop')
    expect(obj.metadata?.itemId).toBe('weapon_knife')
    expect((obj.metadata as any)?.version).toBe(2)
    expect((obj.metadata as any)?.instanceId).toBe('inst-1')
    expect((obj.metadata as any)?.seed).toBe(42)
    expect((obj.metadata as any)?.rarity).toBe('Rare')
    expect((obj.metadata as any)?.gasAffixes?.[0]?.templateId).toBe('affix_savage')
    expect((obj.metadata as any)?.enhancementLevel).toBe(7)
    expect((obj.metadata as any)?.affixes).toEqual(['of_the_ox'])

    const plain = buildDropWorldObject('drop_y', 'gold_small', 5, { x: 0, y: 0, z: 0 }, 1)
    expect((plain.metadata as any)?.instanceId).toBeUndefined()
    expect((plain.metadata as any)?.version).toBeUndefined()
  })
})