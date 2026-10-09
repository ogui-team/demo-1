/**
 * The variant × band archetype matrix — the contract that makes a zone's
 * authored roster VISIBLE in multiplayer.
 *
 * Background: the server used to pick `pack_common_low/mid/high` from the
 * tier alone and never read the zone roster, so every district on the 10 km
 * map spawned the same three bodies no matter what its table entry said. The
 * matrix closes that without touching the wire format (`PackMobSnapshot.a`
 * already carries an archetype id), and these pins are what keep it closed:
 *
 *   - a row that drifts its stats is a stealth difficulty change
 *   - a row that reuses a body makes the variant invisible again
 *   - a renamed row makes `getPackArchetypeForVariantBand` return `undefined`
 *     and the next spawn crash on `.id`
 *   - a row inserted at the FRONT of the table silently retargets the
 *     index-based tier-ordering measurements in `FrontierPackMobVisuals`
 *
 * Every case here is written so REINTRODUCING the original bug fails it:
 * emptying the matrix, pointing rows at the band prefab, or re-tuning one
 * row's health.
 */

import { describe, expect, it } from 'vitest'
import {
  PACK_ARCHETYPES,
  PACK_ARCHETYPES_BY_ID,
  PACK_ARCHETYPE_BANDS,
  PACK_ARCHETYPE_IDS_BY_BAND,
  PACK_ARCHETYPE_IDS_BY_VARIANT_BAND,
  getPackArchetypeForBand,
  getPackArchetypeForVariantBand,
} from '../../packages/shared-contracts/src/gameplay/frontier-pack'
import { ENEMY_VARIANT_IDS } from '../../packages/shared-contracts/src/gameplay/enemy-variants'

describe('frontier pack variant matrix', () => {
  it('keeps the historical four tiers as PACK_ARCHETYPES[0..3], in order', () => {
    // `FrontierPackMobVisuals` measures the tier silhouette ordering by INDEX
    // (`PACK_ARCHETYPES[0..3]` against snapshots `{ i: 0..3 }`). If a row is
    // ever inserted at the front, that test begins measuring the wrong bodies
    // while still reporting "ordering holds" — an accidental pass. The pin
    // belongs here, next to the array it constrains.
    expect(PACK_ARCHETYPES.slice(0, 4).map((archetype) => archetype.id)).toEqual([
      'pack_common_low',
      'pack_common_mid',
      'pack_common_high',
      'pack_elite',
    ])
  })

  it('has no duplicate archetype ids', () => {
    // A duplicate id would make `PACK_ARCHETYPES_BY_ID` resolve the LAST row
    // while the server believed it had rolled the first.
    expect(new Set(PACK_ARCHETYPES.map((archetype) => archetype.id)).size)
      .toBe(PACK_ARCHETYPES.length)
  })

  it('resolves every band and every (variant x band) id through both helpers', () => {
    for (const band of PACK_ARCHETYPE_BANDS) {
      expect(PACK_ARCHETYPES_BY_ID.has(PACK_ARCHETYPE_IDS_BY_BAND[band]), band).toBe(true)
      expect(getPackArchetypeForBand(band).id, band).toBe(PACK_ARCHETYPE_IDS_BY_BAND[band])

      for (const variant of ENEMY_VARIANT_IDS) {
        const id = PACK_ARCHETYPE_IDS_BY_VARIANT_BAND[variant][band]
        expect(PACK_ARCHETYPES_BY_ID.has(id), `${variant}/${band} id not in table`).toBe(true)
        expect(getPackArchetypeForVariantBand(variant, band).id, `${variant}/${band}`).toBe(id)
      }
    }
  })

  it('gives every variant row its band twin STATS, so only the looks differ', () => {
    // The design contract: the band answers "how hard", the roster answers
    // "which body". A variant row that quietly re-rolls health or speed makes
    // a district's difficulty unreadable from its level, because the same
    // tier would now mean different things depending on the roster.
    for (const band of PACK_ARCHETYPE_BANDS) {
      const twin = getPackArchetypeForBand(band)
      for (const variant of ENEMY_VARIANT_IDS) {
        const row = getPackArchetypeForVariantBand(variant, band)
        const at = `${variant}/${band}`
        expect(row.maxHealth, at).toBe(twin.maxHealth)
        expect(row.moveSpeed, at).toBe(twin.moveSpeed)
        expect(row.detectionRange, at).toBe(twin.detectionRange)
        expect(row.meleeRange, at).toBe(twin.meleeRange)
        expect(row.halfExtents, at).toEqual(twin.halfExtents)
        expect(row.lootTableId, at).toBe(twin.lootTableId)
        expect(row.eliteModifierId, at).toBe(twin.eliteModifierId)
        expect(row.renderData, at).toEqual(twin.renderData)
      }
    }
  })

  it('gives every variant row a DIFFERENT body than its band twin', () => {
    // The original bug wearing new clothes: a matrix row pointing at the band
    // prefab renders the variant invisible again — the server would roll it,
    // the wire would carry it, and the player would see exactly what they saw
    // before this table existed, with every other assertion still green.
    for (const band of PACK_ARCHETYPE_BANDS) {
      const twin = getPackArchetypeForBand(band)
      for (const variant of ENEMY_VARIANT_IDS) {
        const row = getPackArchetypeForVariantBand(variant, band)
        const at = `${variant}/${band}`
        expect(row.visualPrefab, `${at} has no body`).toBeTruthy()
        expect(row.visualPrefab, `${at} reuses the band body`).not.toBe(twin.visualPrefab)
      }
    }
  })

  it('keeps every body in the WHOLE table unique', () => {
    // The presenter's silhouette contract, pinned at the contract layer too:
    // two archetypes sharing a prefab render identically, and "which one is
    // standing there" is the one piece of information the render exists to
    // give. The client-side `FrontierPackMobVisuals` pins the same property
    // against the prefab CATALOGUE; this one catches it without a client
    // import, on the shared side, where the rows are authored.
    const bodies = PACK_ARCHETYPES.map((archetype) => archetype.visualPrefab)
    expect(new Set(bodies).size, 'two archetypes share a prefab').toBe(bodies.length)
  })

  it('covers all three shared variants in every band', () => {
    // A `Record` over `EnemyVariantId` is exhaustive at compile time, but a
    // future refactor could widen it to `Partial` or `Record<string, …>` and
    // the compiler would stop asking. This asserts the runtime truth: for each
    // of the three variants the matrix names a row in each of the three bands.
    expect(Object.keys(PACK_ARCHETYPE_IDS_BY_VARIANT_BAND).sort())
      .toEqual([...ENEMY_VARIANT_IDS].sort())
    for (const variant of ENEMY_VARIANT_IDS) {
      expect(Object.keys(PACK_ARCHETYPE_IDS_BY_VARIANT_BAND[variant]).sort(), variant)
        .toEqual([...PACK_ARCHETYPE_BANDS].sort())
    }
  })
})
