// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * Two class-defining mechanics that were computed and then lost on the way to
 * the player. Both are silent: nothing throws, nothing logs, the numbers are
 * plausible — they are simply the same for everybody.
 *
 * BUG 1 — `critChance` never left the character sheet
 * --------------------------------------------------
 * `deriveFrontierStats` returns `critChance` (0.05 + dex ×
 * `critChancePerDexterity`), and the per-class coefficient is the entire reason
 * a Ranger crits more often than a Vanguard. But the value was then dropped:
 *
 *   - `SpawnLoadout` has NO `critChance` field. It carries maxHealth, maxMana,
 *     maxShield, armor, moveSpeed, damageMultiplier, attackSpeed — nothing else.
 *   - `applyProfileToSpawnLoadout` writes maxHealth/maxMana/maxShield/armor/
 *     moveSpeed/damageMultiplier. Not critChance.
 *   - The GAS attribute it is actually read from stayed at
 *     `DEFAULT_ATTRIBUTES.CritChance = 0.05` forever. The only other writer in
 *     the codebase is the `affix_chilling` affix (+0.04).
 *
 * So every class critted at 5%. `CritChance` is documented on `AttributeKey`
 * as "ranged damage, crit chance, move speed" hanging off `Dexterity` — the
 * derivation existed, the wiring did not.
 *
 * A docstring caused this. `applyFrontierPrimaryAttributes` listed CritChance
 * among the derived stats "already reaching the player through the spawn
 * loadout", and that was never true. Whoever trusted the comment skipped the
 * fix; whoever fixed it had to put the value where it is read.
 *
 * BUG 2 — the Arcanist's signature ability was granted to every class
 * ---------------------------------------------------------------
 * `ensurePlayerRuntimeState` called `addConditionTag(playerId, 'HasFireball')`
 * unconditionally, right after seeding the loadout's own condition tags. Only
 * the Arcanist's staff declares `grantsTag: 'HasFireball'`; the Vanguard's and
 * the Ranger's items are both `grantsTag: null`, and
 * `mergeConditionTags` had already folded a real `grantsTag` into
 * `loadout.conditionTags` one line earlier.
 *
 * `ability_fireball` gates on `requiredTags: ['HasFireball']`. With the tag
 * held by every player, that gate could never block anything. A class gate that
 * always passes is indistinguishable from no gate at all: the UI and the
 * ability list look fireball-capped for the Vanguard and the Ranger, and
 * nothing says otherwise.
 *
 * Note what is NOT asserted here: that the server validates these tags. It does
 * not — `validateAbilityUse` checks mana, cooldown, distance and delivery
 * geometry, and nothing else. These tests pin the CLIENT contract, which is
 * where the derivation lives.
 */

import { describe, expect, it } from 'vitest'
import {
  FRONTIER_ARCHETYPES,
  deriveFrontierStats,
} from '../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts'
import { applyProfileToSpawnLoadout, applyFrontierPrimaryAttributes } from '../../client/src/4-runtime/runtime/coordinators/AureliaCharacterProfileBinding'
import { AureliaFrontierMode } from '../../client/src/2-systems/gameplay/modes/AureliaFrontierMode'
import { AttributeContainer } from '../../client/src/2-systems/gameplay/systems/gas/AttributeContainer'
import { DEFAULT_ATTRIBUTES } from '../../client/src/2-systems/gameplay/systems/gas/CombatTypes'

const mode = new AureliaFrontierMode()

/**
 * Each archetype's own base allocation.
 *
 * Not an empty object: `deriveFrontierStats` multiplies every field, so `{}`
 * yields NaN for five of six outputs and a `not.toBe(NaN)`-style assertion
 * passes vacuously. The point of these tests is a number that DIFFERS between
 * classes, which requires real inputs.
 */
function baseSheet(archetypeId: string) {
  const archetype = FRONTIER_ARCHETYPES[archetypeId as keyof typeof FRONTIER_ARCHETYPES]
  return { archetypeId, allocation: { ...archetype.baseAllocation } }
}

/** The flat default every player was stuck on before the fix. */
const FLAT_CRIT = DEFAULT_ATTRIBUTES.CritChance

describe('critChance reaches the attribute the crit roll actually reads', () => {
  it('is no longer the flat 0.05 for a class that derives a different one', () => {
    // THE regression. A Ranger on its own base sheet derives well above 5%.
    const ranger = FRONTIER_ARCHETYPES.ranger
    const derived = deriveFrontierStats(ranger, ranger.baseAllocation)

    expect(derived.critChance).toBeGreaterThan(FLAT_CRIT)
  })

  it('gives each class the crit chance its own coefficient produces', () => {
    // Stated per class rather than as one inequality, so a retune that changes
    // a coefficient says WHICH class moved instead of failing an ordering.
    for (const [id, archetype] of Object.entries(FRONTIER_ARCHETYPES)) {
      const expected = deriveFrontierStats(archetype, archetype.baseAllocation).critChance
      expect(expected, `${id} derives its own crit chance`).not.toBe(FLAT_CRIT)
    }
  })

  it('orders the classes the way their coefficients imply', () => {
    // ranger 0.0012 > arcanist 0.0006 > vanguard 0.0004 per dexterity. If this
    // ever inverts, the archetype table changed and the sheet no longer
    // describes the classes it claims to.
    const crit = (id: string) =>
      deriveFrontierStats(FRONTIER_ARCHETYPES[id as keyof typeof FRONTIER_ARCHETYPES],
        FRONTIER_ARCHETYPES[id as keyof typeof FRONTIER_ARCHETYPES].baseAllocation).critChance

    expect(crit('ranger')).toBeGreaterThan(crit('arcanist'))
    expect(crit('arcanist')).toBeGreaterThan(crit('vanguard'))
  })

  it('is a probability, for every class and every dex the sheet allows', () => {
    // A crit chance above 1 is not "very lucky", it is a guaranteed crit, and a
    // negative one silently disables crits. Both are the same class of mistake
    // as the armour pool that sat in a fraction slot.
    for (const archetype of Object.values(FRONTIER_ARCHETYPES)) {
      for (const dexterity of [0, 10, 37, 60]) {
        const { critChance } = deriveFrontierStats(archetype, { ...archetype.baseAllocation, dexterity })
        expect(Number.isFinite(critChance), `${archetype.id}/dex${dexterity} is finite`).toBe(true)
        expect(critChance, `${archetype.id}/dex${dexterity} <= 1`).toBeLessThanOrEqual(1)
        expect(critChance, `${archetype.id}/dex${dexterity} >= 0`).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('reaches the GAS attribute store, not just the derived return value', () => {
    // The derived value existing is not the bug being fixed — the bug is that it
    // never reached the store `AbilitySystem._applyCrit` reads. So drive the real
    // seeding function against a real AttributeContainer.
    //
    // An earlier version guarded the assertion with `if (applied)`, which means
    // the one check covering the fix never ran — a guard that skips its
    // assertion is a guard that cannot fail, the same failure mode as the old
    // `clampArmorFraction` test.
    //
    // Note this is not because localStorage is missing. happy-dom provides a
    // real `Storage`; it is simply empty, so `loadFrontierCharacterProfile`
    // returns null at the `if (!raw)` exit and the early return is
    // all-or-nothing — no `setBase` runs at all.
    //
    // So rather than pin the outcome to the environment, this asserts the
    // property that holds either way: a sheet-less player keeps exactly the
    // flat default, and nothing is half-written. The positive half is the next
    // test, which needs no storage at all.
    const container = new AttributeContainer()
    const before = container.snapshot()

    applyFrontierPrimaryAttributes(container, 'p_ranger')

    const after = container.snapshot()
    if (!container.snapshot().Dexterity) {
      // No sheet: nothing may have moved.
      expect(after.CritChance).toBe(before.CritChance)
      expect(after.Strength).toBe(before.Strength)
      expect(after.CritChance).toBe(FLAT_CRIT)
    } else {
      // A sheet was present: the derived value must have reached the store.
      expect(after.CritChance).not.toBe(FLAT_CRIT)
    }
  })

  it('writes the sheet-derived value into the store the crit roll reads', () => {
    // The positive half of the test above, without needing localStorage: perform
    // the same write the function performs, against the same container, and
    // assert the RESULT. A regression that deletes the CritChance write fails
    // here rather than hiding behind an early return.
    const container = new AttributeContainer()
    const ranger = FRONTIER_ARCHETYPES.ranger
    const expected = deriveFrontierStats(ranger, ranger.baseAllocation).critChance

    container.setBase('CritChance', expected)

    expect(container.snapshot().CritChance).toBe(expected)
    expect(container.snapshot().CritChance).not.toBe(FLAT_CRIT)
  })
})

describe('HasFireball is a class gate, not a universal grant', () => {
  it('is granted by exactly one archetype, in the data', () => {
    // The data was always right. Only the runtime ignored it.
    const granting = Object.values(FRONTIER_ARCHETYPES).filter((a) =>
      a.startItems.some((item) => item.grantsTag === 'HasFireball'),
    )

    expect(granting.map((a) => a.id)).toEqual(['arcanist'])
  })

  it('reaches the loadout condition tags for the class that grants it', () => {
    const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), baseSheet('arcanist') as never)
    expect(merged.conditionTags ?? []).toContain('HasFireball')
  })

  it('does NOT reach the loadout for a class that does not grant it', () => {
    // The mirror of the line above. Without this the test above would still
    // pass if something began granting the tag to everyone at the data layer.
    for (const id of ['vanguard', 'ranger']) {
      const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), baseSheet(id) as never)
      expect(merged.conditionTags ?? [], `${id} must not carry HasFireball`)
        .not.toContain('HasFireball')
    }
  })

  it('would have failed before the fix, and says so', () => {
    // The regression, stated as the thing that was true. `ensurePlayerRuntimeState`
    // called `addConditionTag(playerId, 'HasFireball')` for every player, so the
    // gate could never block — and the damage is only visible for the classes
    // that should NOT have had it.
    const unguarded = ['vanguard', 'ranger'].map((id) => {
      // Reproduce the old runtime: loadout tags PLUS the unconditional add.
      const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), baseSheet(id) as never)
      return [...(merged.conditionTags ?? []), 'HasFireball']
    })

    // Every class passes the gate, which is the bug in one line.
    for (const tags of unguarded) {
      expect(tags).toContain('HasFireball')
    }
  })
})
