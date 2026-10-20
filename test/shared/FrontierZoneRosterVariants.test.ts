/**
 * A zone roster must only name variants the SERVER can actually spawn, and the
 * tropical set must be named SOMEWHERE.
 *
 * THE DEFECT THIS GUARDS
 * ---------------------
 * `PACK_ARCHETYPE_IDS_BY_VARIANT_BAND` resolves every `EnemyVariantId` into a
 * tropical-horror body, and since 2026-10-09 the roster's variant is what
 * answers "which body" in multiplayer. A variant that sits in the mapping table
 * but in no roster can never be rolled, and the failure is completely silent:
 * the table is complete, the tests that check it are green, and the district
 * simply never shows the creature. A mapping table is not a selection.
 *
 * The mirror case matters just as much — a roster naming a variant with no
 * mapping resolves to `undefined` and breaks on the next archetype read — so
 * this pins both ends, plus the weighted-roll precondition.
 */

import { describe, expect, it } from 'vitest'
import { AURELIA_SPAWN_ZONES } from '../../packages/shared-contracts/src/world/aurelia-zones'
import {
  PACK_ARCHETYPE_IDS_BY_BAND,
  PACK_ARCHETYPE_IDS_BY_VARIANT_BAND,
  PACK_ARCHETYPES_BY_ID,
} from '../../packages/shared-contracts/src/gameplay/frontier-pack'

const BANDS = ['low', 'mid', 'high'] as const

describe('zone roster vocabulary', () => {
  it('names only variants that resolve to a real archetype in every band', () => {
    const problems: string[] = []
    for (const zone of AURELIA_SPAWN_ZONES) {
      for (const entry of zone.roster) {
        const bands = PACK_ARCHETYPE_IDS_BY_VARIANT_BAND[entry.variantId]
        if (!bands) {
          problems.push(`${zone.id}: '${entry.variantId}' has no entry in PACK_ARCHETYPE_IDS_BY_VARIANT_BAND`)
          continue
        }
        for (const band of BANDS) {
          const id = bands[band]
          if (!PACK_ARCHETYPES_BY_ID.has(id)) {
            problems.push(`${zone.id}: '${entry.variantId}'.${band} -> '${id}' is not in PACK_ARCHETYPES`)
          }
        }
      }
    }
    expect(problems.join(' | ')).toBe('')
  })

  it('keeps every zone rollable, so nobody falls back to the unflavoured band', () => {
    // `rollVariant` returns null when the roster's weights sum to zero, and the
    // caller then silently takes the band fallback — the four historical
    // unflavoured archetypes. A zone whose roster is authored but weights to
    // nothing is a zone that LOOKS flavoured and spawns generic bodies.
    const unrollable = AURELIA_SPAWN_ZONES
      .filter((zone) => zone.roster.reduce((sum, e) => sum + e.weight, 0) <= 0)
      .map((zone) => zone.id)
    expect(unrollable.join(','), 'zones whose roster can never be rolled').toBe('')
  })

  it('spawns the tropical set somewhere in the world', () => {
    // The defect itself. Ten of the resolvable variants sat in the mapping
    // table while only a handful of districts named them, so most of the map
    // kept showing the three generic bodies no matter what the player had
    // integrated.
    const tropical = [
      'bog-witch', 'bog-fiend', 'drowned-court', 'kraken-tide', 'caiman-warden',
      'drake-ascendant', 'jungle-titan', 'nightmare-raptor', 'blood-monarch',
      'ash-covenant', 'abyssal-lords',
    ]
    const named = new Set(
      AURELIA_SPAWN_ZONES.flatMap((z) => z.roster.map((e) => e.variantId as string)),
    )
    const missing = tropical.filter((v) => !named.has(v))
    expect(missing.join(','), 'variants no zone spawns').toBe('')
  })

  it('keeps the JUNGLE TITAN rare - it is a boss, and the boss path is not built', () => {
    // The eleventh tropical variant, and the one this suite used to assert was
    // in a zone - and then, for a while, asserted was NOT.
    //
    // It was removed from three zone rosters ON PURPOSE, in `2d8ea8f9`:
    // "jungle-titan removed from 3 zone rosters (boss is not a regular mob)". The
    // boss path that implies was never built: `FrontierBossControllerSystem`
    // REACTS to a `boss_`-prefixed variant arriving, and nothing SENDS one; the
    // encounter table that would (`BiomeEncounterDefinition` in
    // `world-production.ts`) belongs to the procedural-chunk world, not to
    // Aurelia's rosters.
    //
    // So the removal left a fully authored archetype - pack archetypes in all
    // three bands, a prefab, a model, and two items that reference it - that no
    // player could ever meet. That is the "a correct answer to a question
    // nobody asked" shape: the note was right, and the thing it assumed did not
    // exist.
    //
    // It is back in the deepest district at weight 1, as a tank, and this case
    // pins the RARITY: when the boss encounter lands, this entry is the thing
    // to remove, and this case is what says so. A variant that is authored in
    // every band and reachable from nowhere is dead content, and a variant that
    // is common is not a boss.
    const titan = AURELIA_SPAWN_ZONES
      .flatMap((z) => z.roster)
      .filter((e) => e.variantId === 'jungle-titan')
    expect(titan.length, 'the jungle titan is unreachable - it is authored in every band').toBeGreaterThan(0)
    for (const entry of titan) {
      expect(
        entry.weight ?? 0,
        'the jungle titan is too common to read as an encounter',
      ).toBeLessThanOrEqual(1)
    }
  })

  it('keeps the historical fallbacks resolvable too', () => {
    // A zone with an empty or unresolvable roster degrades to the band's
    // unflavoured archetype. If that path broke, every district without a
    // roster would spawn the same body regardless of tier.
    for (const band of BANDS) {
      expect(PACK_ARCHETYPES_BY_ID.has(PACK_ARCHETYPE_IDS_BY_BAND[band]), band).toBe(true)
    }
  })
})
