/**
 * Tome contracts — the pure shared rules both sides enforce.
 *
 * Covers the four behaviours the tome model promises:
 *   1. Eligibility = possession + level + Frontier attributes (all failures
 *      collected, never first-fail-hidden).
 *   2. Tome rank + purchased upgrades bend skill numbers measurably, with a
 *      rank-1/no-upgrade identity (a fresh tome never silently buffs).
 *   3. XP → rank-up math is pure, capped, and non-mutating.
 *   4. Weapon appearance recipes are deterministic per seed.
 * Plus the credit-metadata carrier: tome state / skin seeds survive
 * sanitization whole or not at all, and mark the item non-stacking.
 */
import { describe, expect, it } from 'vitest'

import {
  ITEM_CATALOG,
  TOME_MAX_RANK,
  TOME_SKILL_LINKS,
  TOME_TAG_TO_SKILL_ID,
  tomeTagForItem,
  applyTomeModifiersToResolved,
  createFreshTomeState,
  describeTomeEligibilityFailure,
  evaluateTomeEligibility,
  grantTomeXp,
  hasFrontierPerInstanceRolledMetadata,
  linkForSkillId,
  linkForTomeItemId,
  mulberry32,
  parseTomeInstanceState,
  parseWeaponAppearanceSeed,
  resolveSkillDefinition,
  resolveTomeModifiers,
  resolveWeaponAppearanceRecipe,
  sanitizeFrontierCreditedItemMetadata,
  tomeRankForXp,
  tomeXpForRank,
  type ResolvedSkill,
  type SkillDefinitionEntry,
  type SkillId,
  type TomeInstanceState,
  type TomePlayerSnapshot,
  type TomeRequirement,
} from '../../packages/shared-contracts/src/index'

function snapshot(overrides: Partial<TomePlayerSnapshot> = {}): TomePlayerSnapshot {
  return {
    level: 20,
    allocation: { strength: 50, dexterity: 50, vitality: 50, energy: 50 },
    archetypeId: 'arcanist',
    ...overrides,
  }
}

function tomeState(overrides: Partial<TomeInstanceState> = {}): TomeInstanceState {
  return {
    skillId: 'fireball',
    rank: 1,
    xp: 0,
    unspentPoints: 0,
    upgrades: {},
    ...overrides,
  }
}

const fireballDef = resolveSkillDefinition('fireball' as SkillId) as SkillDefinitionEntry

describe('link registry integrity', () => {
  it('every link round-trips through both lookups and agrees with TOME_TAG_TO_SKILL_ID', () => {
    expect(TOME_SKILL_LINKS.length).toBeGreaterThan(0)
    for (const link of TOME_SKILL_LINKS) {
      expect(linkForTomeItemId(link.tomeItemId)).toBe(link)
      expect(linkForSkillId(link.skillId as string)).toBe(link)
      expect(link.requirement.skillId).toBe(link.skillId)
      // The skillBuild mapping stays the owner of tome→skill; the link joins onto it.
      expect(TOME_TAG_TO_SKILL_ID[link.tomeItemId]).toBe(link.skillId)
    }
  })

  it('starter tomes are usable at level 1 with base allocations', () => {
    for (const starter of ['tome_fireball', 'tome_frost_nova', 'tome_poison_seed', 'tome_necromancer']) {
      const link = linkForTomeItemId(starter)
      expect(link, starter).not.toBeNull()
      expect(link!.requirement.minLevel).toBe(1)
    }
  })

  it('unknown ids have no link (observable absence, no default skill)', () => {
    expect(linkForTomeItemId('bandage')).toBeNull()
    expect(linkForSkillId('shield-bash')).toBeNull()
  })

  it('resolves the necromancy starter spelling to the necromancer link and gate tag', () => {
    // Players carry 'tome_necromancy' (frontier-archetypes starter kits);
    // the skill gate tag is 'tome_necromancer' (skillBuild). The alias must
    // bridge item id -> tag -> link, or the graveborn starter tome teaches
    // nothing and the necromancer skill is uncastable for its owner.
    expect(tomeTagForItem('tome_necromancy')).toBe('tome_necromancer')
    const link = linkForTomeItemId('tome_necromancy')
    expect(link).not.toBeNull()
    expect(link!.skillId).toBe('necromancer' as SkillId)
    expect(link).toBe(linkForTomeItemId('tome_necromancer'))
    const catalogEntry = ITEM_CATALOG.find((item) => item.id === 'tome_necromancy')
    expect(catalogEntry).toBeDefined()
    expect(catalogEntry!.type).toBe('misc')
  })
})

describe('evaluateTomeEligibility', () => {
  const fireballReq = linkForTomeItemId('tome_fireball')!.requirement

  it('passes when the tome is held and requirements are met', () => {
    const result = evaluateTomeEligibility(fireballReq, tomeState(), snapshot())
    expect(result.ok).toBe(true)
    expect(result.failures).toEqual([])
  })

  it('refuses when no tome is held', () => {
    const result = evaluateTomeEligibility(fireballReq, null, snapshot())
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual([{ kind: 'no-tome' }])
    expect(describeTomeEligibilityFailure(result.failures[0]!)).toBe('Tome missing')
  })

  it('refuses a tome teaching a different skill', () => {
    const result = evaluateTomeEligibility(fireballReq, tomeState({ skillId: 'storm' }), snapshot())
    expect(result.failures).toEqual([
      { kind: 'wrong-skill', requiredSkillId: 'fireball', actualSkillId: 'storm' },
    ])
  })

  it('collects level AND attribute failures instead of hiding the second', () => {
    const laserReq = linkForTomeItemId('tome_laser_bolt')!.requirement
    const result = evaluateTomeEligibility(
      laserReq,
      tomeState({ skillId: 'laser-bolt' }),
      snapshot({ level: 3, allocation: { strength: 50, dexterity: 50, vitality: 50, energy: 4 } }),
    )
    expect(result.ok).toBe(false)
    expect(result.failures).toHaveLength(2)
    expect(result.failures).toContainEqual({ kind: 'level-too-low', requiredLevel: 8, actualLevel: 3 })
    expect(result.failures).toContainEqual({ kind: 'attribute-too-low', attribute: 'energy', required: 16, actual: 4 })
  })

  it.each([
    ['tome_paladin', 'strength', 12],
    ['tome_arcane_archer', 'dexterity', 14],
    ['tome_druid', 'vitality', 12],
    ['tome_technomancer', 'energy', 14],
  ] as const)('gates %s on %i %s', (tomeItemId, attribute, required) => {
    const link = linkForTomeItemId(tomeItemId)!
    const allocation = { strength: 99, dexterity: 99, vitality: 99, energy: 99 }
    allocation[attribute] = required - 1
    const result = evaluateTomeEligibility(
      link.requirement,
      tomeState({ skillId: link.skillId as string }),
      snapshot({ allocation }),
    )
    expect(result.failures).toContainEqual({ kind: 'attribute-too-low', attribute, required, actual: required - 1 })
    expect(describeTomeEligibilityFailure(result.failures[0]!)).toBe(`Requires ${required} ${attribute}`)
  })

  it('honours an archetype allow-list when present', () => {
    const req: TomeRequirement = {
      skillId: 'fireball' as SkillId,
      minLevel: 1,
      allowedArchetypes: ['vanguard'],
    }
    const wrong = evaluateTomeEligibility(req, tomeState(), snapshot({ archetypeId: 'ranger' }))
    expect(wrong.failures).toContainEqual({ kind: 'wrong-archetype', allowed: ['vanguard'], actual: 'ranger' })
    const unknown = evaluateTomeEligibility(req, tomeState(), snapshot({ archetypeId: undefined }))
    expect(unknown.ok).toBe(false)
    const right = evaluateTomeEligibility(req, tomeState(), snapshot({ archetypeId: 'vanguard' }))
    expect(right.ok).toBe(true)
  })
})

describe('resolveTomeModifiers', () => {
  it('is the identity for a fresh rank-1 tome (no silent buff)', () => {
    const mods = resolveTomeModifiers(fireballDef, createFreshTomeState('fireball'))
    expect(mods.damage).toBeCloseTo(fireballDef.base.damage)
    expect(mods.cooldownMs).toBeCloseTo(fireballDef.base.cooldownMs)
    expect(mods.manaCost).toBeCloseTo(fireballDef.base.manaCost)
    expect(mods.range).toBeCloseTo(fireballDef.base.range)
  })

  it('is the identity with no tome state', () => {
    const mods = resolveTomeModifiers(fireballDef, null)
    expect(mods.damage).toBe(fireballDef.base.damage)
    expect(mods.cooldownMs).toBe(fireballDef.base.cooldownMs)
  })

  it('bends fireball damage/cooldown/mana/range by rank + upgrades', () => {
    // Rank 6 (5 steps): damage ×1.30, cooldown ×0.94, mana ×0.96, range ×1.05.
    // Upgrades: damage 3 (×1.24), cooldown 2 (×0.88), mana_cost 2 (×0.90), range 2 (×1.08).
    const state = tomeState({
      rank: 6,
      xp: 500,
      upgrades: { damage: 3, cooldown: 2, mana_cost: 2, range: 2 },
    })
    const mods = resolveTomeModifiers(fireballDef, state)
    expect(mods.damage).toBeCloseTo(60 * 1.3 * 1.24) // 96.72
    expect(mods.cooldownMs).toBeCloseTo(1200 * 0.94 * 0.88) // 992.64
    expect(mods.manaCost).toBeCloseTo(25 * 0.96 * 0.9) // 21.6
    expect(mods.range).toBeCloseTo(40 * 1.05 * 1.08) // 45.36
  })

  it('scales area radius only where the delivery has one', () => {
    const areaDef = {
      id: 'frost-nova',
      base: { castTimeMs: 800, manaCost: 30, cooldownMs: 4000, damage: 45, range: 0 },
      delivery: { type: 'area', areaRadius: 8 },
    } as unknown as SkillDefinitionEntry
    const mods = resolveTomeModifiers(areaDef, tomeState({ skillId: 'frost-nova', upgrades: { aoe: 4 } }))
    expect(mods.areaRadius).toBeCloseTo(8 * 1.32) // 10.56
    const noArea = resolveTomeModifiers(fireballDef, tomeState({ upgrades: { aoe: 4 } }))
    expect(noArea.areaRadius).toBe(0)
  })

  it('clamps purchased points to the node maxima', () => {
    const mods = resolveTomeModifiers(fireballDef, tomeState({ upgrades: { damage: 999 } }))
    expect(mods.damage).toBeCloseTo(60 * 1.8) // damage node maxes at 10 ranks → ×1.8, not ×80
  })

  it('never produces a zero cooldown', () => {
    const mods = resolveTomeModifiers(fireballDef, tomeState({ rank: 20, upgrades: { cooldown: 10 } }))
    expect(mods.cooldownMs).toBeGreaterThan(0)
    expect(mods.cooldownMs).toBeLessThan(fireballDef.base.cooldownMs)
  })
})

describe('applyTomeModifiersToResolved', () => {
  const resolved: ResolvedSkill = {
    skillId: 'fireball' as SkillId,
    revision: 1,
    deliveryType: 'projectile',
    castTimeMs: 1500,
    manaCost: 25,
    cooldownMs: 1200,
    damage: 60,
    range: 40,
    projectileSpeed: 22,
    projectileRadius: 0.6,
    projectileCount: 1,
    areaRadius: 0,
    durationMs: 0,
    behaviorIds: [],
  }

  it('returns the same reference for a null tome state', () => {
    expect(applyTomeModifiersToResolved(resolved, null)).toBe(resolved)
  })

  it('bends a resolved build measurably', () => {
    const bent = applyTomeModifiersToResolved(resolved, tomeState({ rank: 11, upgrades: { damage: 5 } }))
    expect(bent.damage).toBeCloseTo(134.4) // 60 × 1.6 (rank) × 1.4 (upgrades)
    expect(bent.cooldownMs).toBeCloseTo(1056) // 1200 × 0.88 (rank only)
    expect(bent.manaCost).toBeCloseTo(23) // 25 × 0.92
    expect(bent.castTimeMs).toBe(resolved.castTimeMs) // tome axes never touch cast time
    expect(resolved.damage).toBe(60) // input untouched
  })
})

describe('tome XP / rank math', () => {
  it('maps xp to ranks at 100xp boundaries', () => {
    expect(tomeRankForXp(0)).toBe(1)
    expect(tomeRankForXp(99)).toBe(1)
    expect(tomeRankForXp(100)).toBe(2)
    expect(tomeRankForXp(250)).toBe(3)
    expect(tomeXpForRank(1)).toBe(0)
    expect(tomeXpForRank(3)).toBe(200)
    expect(tomeRankForXp(tomeXpForRank(7))).toBe(7)
  })

  it('caps rank and stops granting points past the cap', () => {
    const capped = tomeState({ rank: TOME_MAX_RANK, xp: tomeXpForRank(TOME_MAX_RANK), unspentPoints: 3 })
    const result = grantTomeXp(capped, 5000)
    expect(result.state.rank).toBe(TOME_MAX_RANK)
    expect(result.rankedUp).toBe(false)
    expect(result.pointsGranted).toBe(0)
    expect(result.state.unspentPoints).toBe(3)
  })

  it('grants one point per rank gained and never mutates the input', () => {
    const before = tomeState({ xp: 0, rank: 1, unspentPoints: 0 })
    const result = grantTomeXp(before, 250)
    expect(result.state.rank).toBe(3)
    expect(result.rankedUp).toBe(true)
    expect(result.pointsGranted).toBe(2)
    expect(result.state.unspentPoints).toBe(2)
    expect(before.xp).toBe(0)
    expect(before.rank).toBe(1)
  })

  it('ignores negative and non-finite gains', () => {
    const before = tomeState({ xp: 50 })
    expect(grantTomeXp(before, -10).state.xp).toBe(50)
    expect(grantTomeXp(before, Number.NaN).state.xp).toBe(50)
  })
})

describe('instance state parsers', () => {
  it('round-trips a fresh tome state', () => {
    const fresh = createFreshTomeState('fireball', 42)
    expect(parseTomeInstanceState(fresh)).toEqual(fresh)
  })

  it('rejects malformed tome states whole', () => {
    expect(parseTomeInstanceState(null)).toBeNull()
    expect(parseTomeInstanceState('fireball')).toBeNull()
    expect(parseTomeInstanceState({})).toBeNull()
    expect(parseTomeInstanceState({ skillId: '' })).toBeNull()
    expect(parseTomeInstanceState({ skillId: 'fireball', rank: Number.NaN })).toBeNull()
    expect(parseTomeInstanceState({ skillId: 'fireball', xp: -5 })).toBeNull()
    expect(parseTomeInstanceState({ skillId: 'fireball', upgrades: 5 })).toBeNull()
    expect(parseTomeInstanceState({ skillId: 'fireball', upgrades: { damage: -1 } })).toBeNull()
  })

  it('drops zero-point upgrades and floors fractional counts', () => {
    const parsed = parseTomeInstanceState({ skillId: 'fireball', rank: 2.9, upgrades: { damage: 0, aoe: 2.7 } })
    expect(parsed?.rank).toBe(2)
    expect(parsed?.upgrades).toEqual({ aoe: 2 })
  })

  it('parses weapon appearance seeds strictly', () => {
    expect(parseWeaponAppearanceSeed({ skinSeed: 7, wear: 0.25, finishTier: 'etched' }))
      .toEqual({ skinSeed: 7, wear: 0.25, finishTier: 'etched' })
    expect(parseWeaponAppearanceSeed({ skinSeed: 1.9, wear: 0, finishTier: 'standard' })?.skinSeed).toBe(1)
    expect(parseWeaponAppearanceSeed({ skinSeed: 7, wear: 0.1, finishTier: 'shiny' })).toBeNull()
    expect(parseWeaponAppearanceSeed({ skinSeed: 7, wear: Number.NaN, finishTier: 'gilded' })).toBeNull()
    expect(parseWeaponAppearanceSeed(null)).toBeNull()
  })
})

describe('mulberry32 + weapon appearance recipes', () => {
  it('is deterministic per seed and varies across seeds', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    const seqA = [a(), a(), a(), a(), a()]
    const seqB = [b(), b(), b(), b(), b()]
    expect(seqA).toEqual(seqB)
    for (const value of seqA) expect(value).toBeGreaterThanOrEqual(0)
    for (const value of seqA) expect(value).toBeLessThan(1)
    const c = mulberry32(43)
    expect([c(), c(), c(), c(), c()]).not.toEqual(seqA)
  })

  it('resolves the same recipe for the same seed, every time', () => {
    const seed = { skinSeed: 123456, wear: 0.4, finishTier: 'etched' as const }
    expect(resolveWeaponAppearanceRecipe('weapon_shortsword', seed))
      .toEqual(resolveWeaponAppearanceRecipe('weapon_shortsword', seed))
  })

  it('varies the recipe with the seed', () => {
    const a = resolveWeaponAppearanceRecipe('weapon_shortsword', { skinSeed: 1, wear: 0.2, finishTier: 'standard' })
    const b = resolveWeaponAppearanceRecipe('weapon_shortsword', { skinSeed: 2, wear: 0.2, finishTier: 'standard' })
    expect(a).not.toEqual(b)
    expect(a.patternSeed).not.toBe(b.patternSeed)
  })

  it('varies with the template even at the same seed', () => {
    const seed = { skinSeed: 99, wear: 0.1, finishTier: 'standard' as const }
    const a = resolveWeaponAppearanceRecipe('weapon_shortsword', seed)
    const b = resolveWeaponAppearanceRecipe('weapon_rifle', seed)
    expect(a.baseHue).not.toBe(b.baseHue)
  })

  it('defaults legacy (seedless) items to a stable standard recipe', () => {
    const recipe = resolveWeaponAppearanceRecipe('weapon_shortsword', null)
    expect(recipe.finishTier).toBe('standard')
    expect(recipe.scratchCount).toBe(0)
    expect(recipe.emissiveStrength).toBe(0)
    expect(resolveWeaponAppearanceRecipe('weapon_shortsword', undefined)).toEqual(recipe)
  })

  it('clamps wear and scales scratches/dullness from it', () => {
    const mint = resolveWeaponAppearanceRecipe('weapon_shortsword', { skinSeed: 5, wear: 0, finishTier: 'standard' })
    expect(mint.scratchCount).toBe(0)
    expect(mint.dullness).toBe(0)
    const wrecked = resolveWeaponAppearanceRecipe('weapon_shortsword', { skinSeed: 5, wear: 7, finishTier: 'standard' })
    expect(wrecked.scratchCount).toBe(24)
    expect(wrecked.dullness).toBeCloseTo(0.6)
  })

  it('applies the finish-tier material table', () => {
    const base = { skinSeed: 5, wear: 0 }
    expect(resolveWeaponAppearanceRecipe('weapon_shortsword', { ...base, finishTier: 'standard' }).roughness).toBeCloseTo(0.65)
    expect(resolveWeaponAppearanceRecipe('weapon_shortsword', { ...base, finishTier: 'etched' }).roughness).toBeCloseTo(0.45)
    expect(resolveWeaponAppearanceRecipe('weapon_shortsword', { ...base, finishTier: 'gilded' }).metalness).toBeCloseTo(0.9)
    const voidRecipe = resolveWeaponAppearanceRecipe('weapon_shortsword', { ...base, finishTier: 'void_prismatic' })
    expect(voidRecipe.emissiveStrength).toBeGreaterThan(0)
    expect(voidRecipe.metalness).toBeCloseTo(0.8)
  })

  it('keeps the accent tint visibly distinct from the base tint', () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const recipe = resolveWeaponAppearanceRecipe('weapon_shortsword', { skinSeed: seed * 7919, wear: 0.3, finishTier: 'standard' })
      const linear = Math.abs(recipe.accentHue - recipe.baseHue)
      const circular = Math.min(linear, 1 - linear)
      expect(circular).toBeGreaterThanOrEqual(0.12 - 1e-9)
    }
  })
})

describe('credit metadata carrier', () => {
  it('marks tome/skinned instances as non-stacking', () => {
    expect(hasFrontierPerInstanceRolledMetadata({ tomeState: tomeState() })).toBe(true)
    expect(hasFrontierPerInstanceRolledMetadata({ weaponAppearance: { skinSeed: 3, wear: 0.1, finishTier: 'gilded' } })).toBe(true)
    expect(hasFrontierPerInstanceRolledMetadata({})).toBe(false)
    expect(hasFrontierPerInstanceRolledMetadata(undefined)).toBe(false)
  })

  it('carries valid tome state and skin seeds through sanitization', () => {
    const state = tomeState({ rank: 4, xp: 320, upgrades: { damage: 2 } })
    const bag = sanitizeFrontierCreditedItemMetadata({ tomeState: state })
    expect(bag?.tomeState).toEqual(state)
    const skin = { skinSeed: 77, wear: 0.5, finishTier: 'etched' as const }
    const skinBag = sanitizeFrontierCreditedItemMetadata({ weaponAppearance: skin })
    expect(skinBag?.weaponAppearance).toEqual(skin)
  })

  it('drops malformed payloads whole instead of half-carrying them', () => {
    expect(sanitizeFrontierCreditedItemMetadata({ tomeState: { skillId: 123 } })?.tomeState).toBeUndefined()
    expect(sanitizeFrontierCreditedItemMetadata({ weaponAppearance: { skinSeed: 1, wear: 0, finishTier: 'chrome' } })?.weaponAppearance).toBeUndefined()
    expect(sanitizeFrontierCreditedItemMetadata({ tomeState: { rank: 3 } })).toBeUndefined()
  })
})
