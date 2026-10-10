/**
 * Frontier zone loot axes — why each district keeps its own economy.
 *
 * THE FOUR AXES
 * -------------
 * A zone is not just "mobs of level N". The grind loop needs four
 * independent reasons for a district to exist:
 *
 *   1. ENEMY LEVEL  — the zone's own `level`, already authored in
 *      `world/aurelia-zones.ts`, which fixes the XP base and the
 *      tier of gear the zone's mobs can carry.
 *   2. ENEMY FAMILY — the zone roster's variant ids, which fix the
 *      family-specific trickle drops below.
 *   3. ZONE LOOT    — a per-zone bonus pool of charms and materials,
 *      rolled on top of the mob's own drop table.
 *   4. RARITY OF
 *      ENCOUNTER    — elites, already modelled by
 *      `eliteModifierId` on the pack archetypes; the elite table is
 *      the high end of every tier's pool.
 *
 * This module owns axes 2 and 3. It is DATA, and it lives in
 * shared-contracts for the same reason the zone table does: the server
 * rolls it, and a client that wants to render "this district is known
 * for X" has to read the same table the server rolled from, or the two
 * disagree about why the player is standing there.
 *
 * WHY A DERIVED TABLE AND NOT 27 AUTHORED ROWS
 * --------------------------------------------
 * Every zone gets its axes from its level band, and NINE zones carry
 * an authored SIGNATURE — one item that drops concentrated there and
 * nowhere else. That is the design that keeps a level-3 district
 * relevant at level 17: the reason to go back is a specific charm,
 * not the XP. Hand-authoring all 27 rows would make the defaults
 * invisible; deriving them makes the signature the only thing a
 * designer has to think about, and the signature map below is the
 * whole authored content of this file.
 */

import { type EnemyVariantId } from './enemy-variants';
import {
  FRONTIER_CHARM_DEFINITIONS_BY_ID,
  FRONTIER_MATERIAL_DEFINITIONS_BY_ID,
} from './frontier-items';

/** The level bands the zone table already speaks. */
export type FrontierZoneTier = 'low' | 'mid' | 'high' | 'elite';

/**
 * The tier a zone's level puts it in.
 *
 * The boundaries are the loot table bands the pack archetypes already
 * use (`loot_low` … `loot_elite`), so a zone's axes and its mobs'
 * drop tables agree about which tier they are in by construction.
 */
export function frontierZoneTierForLevel(level: number): FrontierZoneTier {
  if (level >= 10) return 'elite';
  if (level >= 6) return 'high';
  if (level >= 3) return 'mid';
  return 'low';
}

/** One weighted row of a zone's bonus pool. */
export interface FrontierZoneLootPoolEntry {
  readonly itemId: string;
  /** Relative weight, not normalised — the same convention `LootTable` uses. */
  readonly weight: number;
}

/** A per-family trickle drop: one item this zone's mobs drop by family. */
export interface FrontierZoneFamilyDrop {
  /** The zone roster's variant id — the family axis. */
  readonly family: EnemyVariantId;
  readonly itemId: string;
  /** Per-kill chance, in [0, 1]. */
  readonly chance: number;
}

/**
 * Everything a zone's loot economy is, in one object.
 *
 * `lootTableId` is the table the zone's MOBS roll (via their
 * archetype band); `bonusPool` and `familyDrops` are the zone's own
 * contribution on top. Keeping them on one record is the point: a
 * consumer reading "what does this zone drop" should not have to
 * join three tables to answer.
 */
export interface FrontierZoneLootAxes {
  readonly zoneId: string;
  readonly tier: FrontierZoneTier;
  readonly lootTableId: string;
  /** Per-kill chance of one bonus drop from `bonusPool`. */
  readonly bonusDropChance: number;
  readonly bonusPool: readonly FrontierZoneLootPoolEntry[];
  readonly familyDrops: readonly FrontierZoneFamilyDrop[];
  /**
   * This zone's signature item — the one it is known for. Present in
   * `bonusPool` at its boosted weight; null only for a zone with no
   * authored signature, which today is every zone but the nine below.
   */
  readonly signatureItemId: string | null;
}

/**
 * The default axes per tier.
 *
 * Pools are weighted relative to their own tier only — a mid-zone
 * pool weighting `charm_hunters_tooth` at 8 against `material_wardstone`
 * at 10 says "these two are both findable here", which is all a
 * weight is for.
 */
const TIER_DEFAULT_AXES: Readonly<Record<FrontierZoneTier, Omit<FrontierZoneLootAxes, 'zoneId' | 'signatureItemId'>>> = {
  low: {
    tier: 'low',
    lootTableId: 'loot_low',
    bonusDropChance: 0.1,
    bonusPool: [
      { itemId: 'material_tempering_shard', weight: 60 },
      { itemId: 'charm_hunters_tooth', weight: 12 },
      { itemId: 'charm_pilgrims_mark', weight: 12 },
      { itemId: 'charm_black_iron_fragment', weight: 8 },
    ],
    familyDrops: [
      { family: 'decay-husk', itemId: 'material_tempering_shard', chance: 0.08 },
      { family: 'canopy-stalker', itemId: 'charm_hunters_tooth', chance: 0.04 },
      { family: 'rot-mask', itemId: 'rune_shard', chance: 0.04 },
      { family: 'bog-witch', itemId: 'material_catalyst', chance: 0.03 },
      { family: 'rootscourge', itemId: 'material_wardstone', chance: 0.03 },
      { family: 'nightmare-raptor', itemId: 'charm_hunters_tooth', chance: 0.03 },
      { family: 'bog-fiend', itemId: 'material_tempering_shard', chance: 0.03 },
      { family: 'ash-covenant', itemId: 'rune_shard', chance: 0.03 },
      { family: 'drowned-court', itemId: 'material_wardstone', chance: 0.03 },
      { family: 'obsidian-choir', itemId: 'material_catalyst', chance: 0.03 },
      { family: 'harpy-clutch', itemId: 'charm_hunters_tooth', chance: 0.03 },
      { family: 'sun-adept', itemId: 'charm_pilgrims_mark', chance: 0.03 },
      { family: 'caiman-warden', itemId: 'material_wardstone', chance: 0.03 },
      { family: 'drake-ascendant', itemId: 'charm_ancient_sigil', chance: 0.03 },
      { family: 'kraken-tide', itemId: 'charm_ashen_heart', chance: 0.03 },
      { family: 'jungle-titan', itemId: 'material_wardstone', chance: 0.03 },
      { family: 'blood-monarch', itemId: 'charm_fortune_seal', chance: 0.03 },
      { family: 'abyssal-lords', itemId: 'material_soulstone', chance: 0.03 },
    ],
  },
  mid: {
    tier: 'mid',
    lootTableId: 'loot_mid',
    bonusDropChance: 0.12,
    bonusPool: [
      { itemId: 'material_tempering_shard', weight: 40 },
      { itemId: 'material_wardstone', weight: 10 },
      { itemId: 'charm_hunters_tooth', weight: 8 },
      { itemId: 'charm_pilgrims_mark', weight: 8 },
      { itemId: 'charm_black_iron_fragment', weight: 8 },
      { itemId: 'charm_fortune_seal', weight: 8 },
      { itemId: 'charm_ashen_heart', weight: 6 },
      { itemId: 'material_catalyst', weight: 4 },
    ],
    familyDrops: [
      { family: 'decay-husk', itemId: 'material_tempering_shard', chance: 0.07 },
      { family: 'canopy-stalker', itemId: 'charm_hunters_tooth', chance: 0.05 },
      { family: 'rot-mask', itemId: 'rune_shard', chance: 0.05 },
      { family: 'bog-witch', itemId: 'material_catalyst', chance: 0.04 },
      { family: 'rootscourge', itemId: 'material_wardstone', chance: 0.04 },
      { family: 'nightmare-raptor', itemId: 'charm_fortune_seal', chance: 0.04 },
      { family: 'bog-fiend', itemId: 'material_tempering_shard', chance: 0.04 },
      { family: 'ash-covenant', itemId: 'rune_shard', chance: 0.04 },
      { family: 'drowned-court', itemId: 'material_wardstone', chance: 0.04 },
      { family: 'obsidian-choir', itemId: 'material_catalyst', chance: 0.04 },
      { family: 'harpy-clutch', itemId: 'charm_hunters_tooth', chance: 0.04 },
      { family: 'sun-adept', itemId: 'charm_pilgrims_mark', chance: 0.04 },
      { family: 'caiman-warden', itemId: 'material_wardstone', chance: 0.04 },
      { family: 'drake-ascendant', itemId: 'charm_ancient_sigil', chance: 0.04 },
      { family: 'kraken-tide', itemId: 'charm_ashen_heart', chance: 0.04 },
      { family: 'jungle-titan', itemId: 'material_wardstone', chance: 0.04 },
      { family: 'blood-monarch', itemId: 'charm_fortune_seal', chance: 0.04 },
      { family: 'abyssal-lords', itemId: 'material_soulstone', chance: 0.04 },
    ],
  },
  high: {
    tier: 'high',
    lootTableId: 'loot_high',
    bonusDropChance: 0.14,
    bonusPool: [
      { itemId: 'material_tempering_shard', weight: 25 },
      { itemId: 'material_wardstone', weight: 16 },
      { itemId: 'charm_fortune_seal', weight: 10 },
      { itemId: 'charm_ashen_heart', weight: 8 },
      { itemId: 'charm_martyrs_token', weight: 8 },
      { itemId: 'material_catalyst', weight: 10 },
      { itemId: 'charm_hollow_eye', weight: 6 },
      { itemId: 'material_purification_seal', weight: 3 },
    ],
    familyDrops: [
      { family: 'decay-husk', itemId: 'material_tempering_shard', chance: 0.06 },
      { family: 'canopy-stalker', itemId: 'charm_hunters_tooth', chance: 0.06 },
      { family: 'rot-mask', itemId: 'rune_shard', chance: 0.06 },
      { family: 'bog-witch', itemId: 'material_catalyst', chance: 0.05 },
      { family: 'rootscourge', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'nightmare-raptor', itemId: 'charm_ashen_heart', chance: 0.05 },
      { family: 'bog-fiend', itemId: 'material_tempering_shard', chance: 0.05 },
      { family: 'ash-covenant', itemId: 'rune_shard', chance: 0.05 },
      { family: 'drowned-court', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'obsidian-choir', itemId: 'material_catalyst', chance: 0.05 },
      { family: 'harpy-clutch', itemId: 'charm_hunters_tooth', chance: 0.05 },
      { family: 'sun-adept', itemId: 'charm_pilgrims_mark', chance: 0.05 },
      { family: 'caiman-warden', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'drake-ascendant', itemId: 'charm_ancient_sigil', chance: 0.05 },
      { family: 'kraken-tide', itemId: 'charm_ashen_heart', chance: 0.05 },
      { family: 'jungle-titan', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'blood-monarch', itemId: 'charm_fortune_seal', chance: 0.05 },
      { family: 'abyssal-lords', itemId: 'material_soulstone', chance: 0.05 },
    ],
  },
  elite: {
    tier: 'elite',
    lootTableId: 'loot_elite',
    bonusDropChance: 0.2,
    bonusPool: [
      { itemId: 'material_tempering_shard', weight: 30 },
      { itemId: 'material_wardstone', weight: 20 },
      { itemId: 'material_catalyst', weight: 14 },
      { itemId: 'charm_hollow_eye', weight: 12 },
      { itemId: 'charm_martyrs_token', weight: 10 },
      { itemId: 'material_purification_seal', weight: 10 },
      { itemId: 'charm_ancient_sigil', weight: 3 },
    ],
    familyDrops: [
      { family: 'decay-husk', itemId: 'material_tempering_shard', chance: 0.06 },
      { family: 'canopy-stalker', itemId: 'charm_hunters_tooth', chance: 0.06 },
      { family: 'rot-mask', itemId: 'rune_shard', chance: 0.06 },
      { family: 'bog-witch', itemId: 'material_catalyst', chance: 0.05 },
      { family: 'rootscourge', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'nightmare-raptor', itemId: 'charm_ashen_heart', chance: 0.05 },
      { family: 'bog-fiend', itemId: 'material_tempering_shard', chance: 0.05 },
      { family: 'ash-covenant', itemId: 'rune_shard', chance: 0.05 },
      { family: 'drowned-court', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'obsidian-choir', itemId: 'material_catalyst', chance: 0.05 },
      { family: 'harpy-clutch', itemId: 'charm_hunters_tooth', chance: 0.05 },
      { family: 'sun-adept', itemId: 'charm_pilgrims_mark', chance: 0.05 },
      { family: 'caiman-warden', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'drake-ascendant', itemId: 'charm_ancient_sigil', chance: 0.05 },
      { family: 'kraken-tide', itemId: 'charm_ashen_heart', chance: 0.05 },
      { family: 'jungle-titan', itemId: 'material_wardstone', chance: 0.05 },
      { family: 'blood-monarch', itemId: 'charm_fortune_seal', chance: 0.05 },
      { family: 'abyssal-lords', itemId: 'material_soulstone', chance: 0.05 },
    ],
  },
};

/**
 * The signature zones.
 *
 * Each entry is the reason an old district stays on the map: the
 * signature item's weight is ADDED to its tier pool entry, so the
 * zone drops it concentrated while every other zone of the same tier
 * still finds it at the base rate.
 *
 * Every signature item must already exist in its tier's pool; the
 * builder below enforces that rather than silently appending, because
 * an appended entry would carry the base weight, not the boosted one,
 * and the signature would quietly be weaker than intended.
 */
const ZONE_SIGNATURES: ReadonlyMap<string, { readonly itemId: string; readonly bonusWeight: number }> =
  new Map([
    ['sunwell-meadow', { itemId: 'charm_hunters_tooth', bonusWeight: 30 }],
    ['willowmere-orchard', { itemId: 'charm_pilgrims_mark', bonusWeight: 30 }],
    ['old-road', { itemId: 'charm_black_iron_fragment', bonusWeight: 25 }],
    ['ash-wastes', { itemId: 'charm_ashen_heart', bonusWeight: 30 }],
    ['harvest-folds', { itemId: 'charm_fortune_seal', bonusWeight: 25 }],
    ['high-kirk', { itemId: 'charm_martyrs_token', bonusWeight: 25 }],
    ['tide-wrack', { itemId: 'charm_hollow_eye', bonusWeight: 25 }],
    ['grey-harbour', { itemId: 'material_purification_seal', bonusWeight: 20 }],
  ]);

/**
 * The axes for a zone, derived from its level and its authored signature.
 *
 * TOTAL and PURE: any `{ id, level }` gets a complete answer, because
 * the tier defaults cover every level and the signature map is optional
 * content on top. There is no "unknown zone" branch to black-hole —
 * the caller either passes a real zone or is passing a test double,
 * and both get the same honest derivation.
 */
export function zoneLootAxesFor(zone: {
  readonly id: string;
  readonly level: number;
}): FrontierZoneLootAxes {
  const tier = frontierZoneTierForLevel(zone.level);
  const base = TIER_DEFAULT_AXES[tier];
  const signature = ZONE_SIGNATURES.get(zone.id);

  let bonusPool = base.bonusPool;
  if (signature) {
    // Boost the signature's existing pool entry. `map` preserves order,
    // so the pool's authored ordering (the "what is common here" axis)
    // survives the edit.
    let boosted = false;
    bonusPool = base.bonusPool.map((entry) => {
      if (entry.itemId !== signature.itemId) return entry;
      boosted = true;
      return { itemId: entry.itemId, weight: entry.weight + signature.bonusWeight };
    });
    // The builder refuses to invent a pool entry: a signature whose
    // item is not in its tier pool is an authoring error, and an
    // exception here is the loud failure that a silent append would
    // hide. Every signature above is checked into its tier by
    // `test/shared/frontier-zone-loot.test.ts`.
    if (!boosted) {
      throw new Error(
        `zone ${zone.id}: signature ${signature.itemId} is not in the ${tier} bonus pool`,
      );
    }
  }

  return {
    zoneId: zone.id,
    tier,
    lootTableId: base.lootTableId,
    bonusDropChance: base.bonusDropChance,
    bonusPool,
    familyDrops: base.familyDrops,
    signatureItemId: signature?.itemId ?? null,
  };
}

/**
 * Every pool entry and family drop of every tier resolves to an item
 * both catalogs know.
 *
 * Exported for the test that pins it, and for a designer adding a row:
 * an id that resolves to nothing is a drop that rolls, credits, and
 * cannot be picked up — the fourteen-id failure again, one row at a
 * time.
 */
export function frontierZoneLootPoolItemIds(axes: FrontierZoneLootAxes): readonly string[] {
  const ids: string[] = [];
  for (const entry of axes.bonusPool) ids.push(entry.itemId);
  for (const drop of axes.familyDrops) ids.push(drop.itemId);
  if (axes.signatureItemId) ids.push(axes.signatureItemId);
  return ids;
}

/**
 * Is this id a grind item the zone pools can legally contain?
 *
 * Charms and materials only — the family trickle also drops
 * `rune_shard`, which predates this module and is a sellable
 * collectible, so the check admits it by name rather than by family.
 * A closed list, not a prefix guess: `rune_` prefixed ids that are
 * NOT `rune_shard` (the three socket runes) are not loot-pool items
 * yet, and admitting them would promise drops the pools never make.
 */
export function isFrontierZoneLootItemId(itemId: string): boolean {
  if (itemId === 'rune_shard') return true;
  return FRONTIER_CHARM_DEFINITIONS_BY_ID.has(itemId)
    || FRONTIER_MATERIAL_DEFINITIONS_BY_ID.has(itemId);
}
