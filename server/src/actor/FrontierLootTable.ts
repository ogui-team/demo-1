/**
 * FrontierLootTable — server-authoritative drops.
 *
 * WHY THIS IS SERVER-SIDE AND NOT A SHARED CONSTANT
 * -------------------------------------------------
 * A drop table is only "shared" in the sense of a number in a file. What makes
 * it authoritative is *who rolls it*: if the client rolls, a modified client
 * rolls better, and the server cannot detect the difference because it never
 * saw the roll. That is the entire argument, and it is why the plan puts loot
 * in Phase 4 rather than treating it as data.
 *
 * Determinism: every roll comes from the injected PRNG, never `Math.random()`.
 * Two clients that both re-derive a drop must agree on it, and the mob's death
 * is already a server event, so the roll must be reproducible from the seed.
 *
 * THIS DELIBERATELY DOES NOT YET INCLUDE THE SMITHY (+1..+12)
 * -----------------------------------------------------------
 * The forge roll is a separate problem: it consumes per-item metadata that the
 * inventory grid does not currently carry over the wire. Rolling it here
 * without that would mean trusting a client-sent metadata bag, which is worse
 * than not having the feature. See the plan's Phase 4 and its open question 4.
 */

import {
  PACK_ARCHETYPES_BY_ID,
  type FrontierLootDrop,
  type PackMobArchetype,
} from './FrontierPackRuntime';
import { type Vec3 } from '../sessionContracts';
import {
  decodeFrontierAffixMask,
  isFrontierAffixableItem,
  rollFrontierAffixMask,
  type EnemyVariantId,
  type FrontierZoneLootAxes,
} from '@shared/contracts';

export interface LootEntry {
  itemId: string;
  /** Relative weight. Not normalised — the sum is what matters. */
  weight: number;
  minQuantity: number;
  maxQuantity: number;
}

export interface LootTable {
  id: string;
  entries: LootEntry[];
  /** Chance that a mob drops nothing at all, in [0, 1]. */
  nothingChance: number;
  /** How many rolls this table gets per kill. */
  rollsPerKill: number;
}

/**
 * The three non-elite tables.
 *
 * Numbers are deliberately conservative and unremarkable. Balance is deferred;
 * what matters for the sprint is that the mechanism is server-side, bounded and
 * reproducible. A drop table tuned to be exciting is a drop table that has to be
 * re-tuned twice — once for feel, once for economy — and the economy half is
 * Phase 4's problem.
 */
export const LOOT_TABLES: readonly LootTable[] = [
  {
    id: 'loot_low',
    nothingChance: 0.35,
    rollsPerKill: 1,
    entries: [
      { itemId: 'weapon_knife', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'gold_small', weight: 54, minQuantity: 3, maxQuantity: 12 },
      { itemId: 'health_small', weight: 25, minQuantity: 1, maxQuantity: 2 },
      { itemId: 'ammo_9mm', weight: 20, minQuantity: 4, maxQuantity: 16 },
      // The grind economy's floor: every kill in the meadow is a
      // chance at the +4-and-up reagent, so the shard economy
      // starts where the Safe band ends.
      { itemId: 'material_tempering_shard', weight: 18, minQuantity: 1, maxQuantity: 2 },
    ],
  },
  {
    id: 'loot_mid',
    nothingChance: 0.2,
    rollsPerKill: 1,
    entries: [
      { itemId: 'gold_medium', weight: 45, minQuantity: 8, maxQuantity: 30 },
      { itemId: 'health_medium', weight: 25, minQuantity: 1, maxQuantity: 3 },
      // ── The light band, fourteen weapons at 1 each ────────────────────────
      // REDISTRIBUTED, THEN EXTENDED. The weapon budget in this table was 12 —
      // the single `weapon_scimitar` row that used to hold all of it — and it
      // was first spread across twelve weapons at 1 apiece. The 2026-10-26
      // additions are `weapon_dagger` and `weapon_club`, the lightest melee
      // pair; their two points are paid for out of the 9mm row below, so the
      // total weight stays 118 and every other row keeps its absolute weight.
      // Only the gear share changes: 12/118 → 14/118.
      //
      // What changed for a player: the mid band used to roll a scimitar and
      // nothing else. It now rolls the light end of the roster — the starter
      // sidearms, the daggers, the early melee, the caster staves.
      { itemId: 'weapon_pistol', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_shotgun', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_karambit', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_jadeDagger', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_dagger', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_shortsword', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_shortswordDawn', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_macuahuitl', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_club', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_machinePistol', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_revolver', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_poisonBlowgun', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_spiritSwarmStaff', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_spiritLantern', weight: 1, minQuantity: 1, maxQuantity: 1 },
      // 18 → 16: the two points that pay for the new melee rows.
      { itemId: 'ammo_9mm', weight: 16, minQuantity: 10, maxQuantity: 40 },
      { itemId: 'material_tempering_shard', weight: 12, minQuantity: 1, maxQuantity: 3 },
      // The first small charms. Low weight against the gold row,
      // because a charm that drops every third kill is not a
      // reward, it is furniture.
      { itemId: 'charm_hunters_tooth', weight: 3, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'charm_pilgrims_mark', weight: 3, minQuantity: 1, maxQuantity: 1 },
    ],
  },
  {
    id: 'loot_high',
    nothingChance: 0.12,
    rollsPerKill: 2,
    entries: [
      { itemId: 'gold_large', weight: 40, minQuantity: 25, maxQuantity: 90 },
      // ── The middle band, fifteen weapons at 1 each ────────────────────────
      // The weapon budget is 15, exactly what the lone `weapon_bow` row used to
      // hold, now spread across fifteen. Table total and gear share unchanged;
      // `armor_leather`'s 15 is untouched beside it.
      //
      // The melee core of the roster and the working guns: the swords, the
      // polearms, the repeaters and the scatters, with the longbow in the
      // middle of them.
      { itemId: 'weapon_longsword', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_bastardSword', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_runicAxe', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_halberdEclipse', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_warScythe', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_cenoteScythe', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_sunDiscGlaive', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_soulLanternMace', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_repeater', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_scatterGun', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_autoShotgun', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_nailgun', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_jungleCrossbow', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_quetzalBow', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_fireStaff', weight: 1, minQuantity: 1, maxQuantity: 1 },
      // Domain-8 content weapons — high tier, droppable from high-level mobs.
      { itemId: 'weapon_crownsword', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_longbow', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_warden_stave', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_merchant_dagger', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'armor_leather', weight: 15, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'health_large', weight: 15, minQuantity: 2, maxQuantity: 4 },
      { itemId: 'ammo_rifle', weight: 15, minQuantity: 20, maxQuantity: 80 },
      { itemId: 'material_tempering_shard', weight: 8, minQuantity: 2, maxQuantity: 4 },
      // The corruption shield enters the economy here, where the
      // High-stakes band begins to threaten it.
      { itemId: 'material_wardstone', weight: 6, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'charm_fortune_seal', weight: 3, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'charm_ashen_heart', weight: 2, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'material_catalyst', weight: 2, minQuantity: 1, maxQuantity: 1 },
    ],
  },
  {
    id: 'loot_elite',
    nothingChance: 0,
    rollsPerKill: 3,
    entries: [
      { itemId: 'gold_elite', weight: 30, minQuantity: 100, maxQuantity: 400 },
      // ── The heavy band, fourteen weapons at 1 each ────────────────────────
      // Budget 14, the old `weapon_bow` row's weight, spread across fourteen.
      // Everything else in this table is untouched, so the elite kill is worth
      // exactly what it was — it just stops being worth the same bow every time.
      { itemId: 'weapon_rifle', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_smg', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_burstRifle', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_marksmanRifle', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_grenadeLauncher', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_flareGun', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_arcProjector', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_flamethrower', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_plasmaCarbine', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_stoneHammer', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_warHammer', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_glaive', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_boneCudgel', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_boneCaster', weight: 1, minQuantity: 1, maxQuantity: 1 },
      // Domain-8 content weapons — elite tier, droppable from elite mobs.
      { itemId: 'weapon_titan_breaker', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_wayfarer_reis', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_recurveBow', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'weapon_duelingPistol', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'armor_chain', weight: 14, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'potion_focus', weight: 12, minQuantity: 1, maxQuantity: 3 },
      { itemId: 'potion_heal', weight: 12, minQuantity: 1, maxQuantity: 3 },
      { itemId: 'rune_shard', weight: 10, minQuantity: 1, maxQuantity: 2 },
      { itemId: 'health_large', weight: 8, minQuantity: 3, maxQuantity: 6 },
      { itemId: 'material_tempering_shard', weight: 10, minQuantity: 3, maxQuantity: 6 },
      // The elite economy: the reagents the endgame grind is
      // made of, at weights that make an elite worth the walk.
      { itemId: 'material_wardstone', weight: 10, minQuantity: 1, maxQuantity: 2 },
      { itemId: 'material_catalyst', weight: 6, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'material_purification_seal', weight: 4, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'charm_hollow_eye', weight: 4, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'charm_martyrs_token', weight: 3, minQuantity: 1, maxQuantity: 1 },
      // One in a hundred elite kills, roughly. The grand charm is
      // a build-defining event. It had a signature home in
      // `elder-grove` until that district was removed (2026-10-10,
      // unreachable under the measured forest gradient); it now drops
      // at this base rate everywhere elite.
      { itemId: 'charm_ancient_sigil', weight: 1, minQuantity: 1, maxQuantity: 1 },
    ],
  },
];

export const LOOT_TABLES_BY_ID: ReadonlyMap<string, LootTable> = new Map(
  LOOT_TABLES.map((table) => [table.id, table]),
);

/**
 * Cooldown before a dropped item may be picked up, in milliseconds.
 *
 * Exists so two players cannot both grab the same corpse. Without it the loser's
 * pick silently fails after they already saw the loot window open, which reads
 * as a bug rather than as the rule it is.
 */
export const PICKUP_COOLDOWN_MS = 2500;

export interface RolledDrop {
  itemId: string;
  quantity: number;
}

/**
 * Roll one kill's drops.
 *
 * `roll` is the injected PRNG, NOT a fresh one: a per-call PRNG would make the
 * result depend on how many times this function had been called, which is
 * exactly the reproducibility the caller is trying to preserve.
 */
export function rollLootTable(tableId: string, roll: () => number): RolledDrop[] {
  const table = LOOT_TABLES_BY_ID.get(tableId);
  if (!table) return [];

  const out: RolledDrop[] = [];
  for (let attempt = 0; attempt < table.rollsPerKill; attempt += 1) {
    if (roll() < table.nothingChance) continue;

    const entry = pickWeighted(table.entries, roll);
    if (!entry) continue;

    const quantity = entry.minQuantity + Math.floor(roll() * (entry.maxQuantity - entry.minQuantity + 1));
    if (quantity <= 0) continue;
    out.push({ itemId: entry.itemId, quantity });
  }
  return out;
}

/**
 * Weighted pick over a table's entries.
 *
 * Returns null for an empty table rather than throwing, because a table with no
 * entries is a content bug, and a thrown error in a loot roll would take the
 * session down rather than dropping an empty corpse.
 *
 * Generic over the row shape: a loot-table entry carries quantities, a zone
 * bonus-pool entry does not, and the only field the pick reads is `weight`.
 * Two copies of the walk would be the second source of truth this file's
 * header is at pains to avoid.
 */
function pickWeighted<T extends { readonly weight: number }>(
  entries: readonly T[],
  roll: () => number,
): T | null {
  if (entries.length === 0) return null;

  let total = 0;
  for (const entry of entries) total += entry.weight;
  if (total <= 0) return null;

  let ticket = roll() * total;
  for (const entry of entries) {
    ticket -= entry.weight;
    if (ticket <= 0) return entry;
  }
  // Float drift can leave a residual ticket past the last entry; the last entry
  // is then the correct answer, not an error.
  return entries[entries.length - 1];
}

/**
 * Build the loot roller the pack runtime takes as a port.
 *
 * THE DROP LANDS AT THE POSITION IT IS GIVEN, VERBATIM.
 *
 * That position is the mob's FEET: `FrontierPackRuntime` seats every mob on the
 * walkable surface each tick (`snapToWalkableSurface`, which writes
 * `position.y = getWalkableSurfaceHeightAt(x, z)`), and the death position is a
 * copy of that. Subtracting `archetype.halfExtents.y` here — as this used to —
 * buried every drop 0.9–1.5 m below the terrain it came from: the loot table
 * re-derived "feet" from a value that was already feet.
 *
 * This file has no notion of a mob, and that is exactly why it must not do
 * feet/centre arithmetic on the coordinate it is handed. The convention lives
 * where the number is created (the pack runtime), not where it is consumed.
 *
 * WHAT IS ROLLED HERE, AND WHY IT IS ROLLED HERE
 * ----------------------------------------------
 * Affixes, for an elite's gear, at the moment of the drop. This is the piece that
 * used to be missing on the server, and the consequence was that the whole affix
 * and branding system was singleplayer-only: `FrontierLootService` runs off
 * `DUMMY_ENEMY_KILLED`, which the local `DummyEnemySystem` emits, so in multiplayer —
 * where the server simulates the pack — it never fired and an elite dropped a plain
 * item. Two modes, two very different drops.
 *
 * Rolling here fixes the parity AND the ownership question at once: the roll is
 * decided by the authority that simulates the mob, from the same RNG the rest of
 * the pack uses, and it rides out on the drop. Nobody re-rolls it later.
 *
 * The singleplayer behaviour this mirrors is deliberately partial, and the gap is
 * named rather than quietly papered over: `FrontierLootService.rollEliteDrop` pays a
 * gold BONUS on top of the base award and rolls an independent consumable. Neither
 * exists here. Those are loot-table design decisions, not missing wiring, so they are
 * left alone — see `docs/SCALE_AUDIT_30_POINTS.md` point 16.
 *
 * `enhancementLevel: 0` is not the same as absent, and that is the point:
 * `ServerInventoryWriter` treats a missing level as a stackable plain item and a
 * present one as a distinct instance. An affixed weapon has to be its own inventory
 * entry or it would stack with a plain one and the affixes would belong to whichever
 * copy the player picked up first.
 *
 * No `isCorrupted`: in singleplayer that comes from the anvil
 * (`FrontierAlchemySystem`), never from a drop, and inventing a drop-side corruption
 * roll would be a difficulty change.
 *
 * THE GRIND ECONOMY (2026-10-09)
 * ---------------------------------
 * The four tables above now carry the charm and material rows
 * (`frontier-items.ts` owns the definitions, both catalogs
 * carry the entries — see `itemCatalog.ts`'s fourteen-id
 * failure for why a table row without a catalog entry is a
 * drop that can never be picked up). The zone-level economy —
 * per-district bonus pools and family trickle drops — is
 * `rollZoneBonusLoot` below, on the axes from
 * `frontier-zone-loot.ts`.
 */
export function createLootRoller(
  nextWorldObjectId: () => string,
): (archetype: PackMobArchetype, position: Vec3, roll: () => number) => FrontierLootDrop[] {
  return (archetype, position, roll) => {
    const tableId = archetype.lootTableId;
    if (!LOOT_TABLES_BY_ID.has(tableId)) return [];

    const isElite = archetype.eliteModifierId !== null;

    return rollLootTable(tableId, roll).map((drop) => {
      // Rolled per DROP, not per mob: one elite can drop two things, and only the
      // gear one carries affixes. A husk gets none — the same tiering
      // `FrontierLootService.rollDrop` applies when it splits elite from ordinary.
      const affixes = isElite && isFrontierAffixableItem(drop.itemId)
        ? decodeFrontierAffixMask(rollFrontierAffixMask(roll))
        : undefined;

      return {
        itemId: drop.itemId,
        quantity: drop.quantity,
        position: { x: position.x, y: position.y, z: position.z },
        worldObjectId: nextWorldObjectId(),
        ...(affixes === undefined
          ? {}
          : {
              enhancementLevel: 0,
              isCorrupted: false,
              affixes,
              sourceTableId: tableId,
            }),
      };
    });
  };
}

/**
 * The archetype lookup the loot path needs, re-exported so a session wiring
 * both modules does not have to import two places for one concept.
 */
export { PACK_ARCHETYPES_BY_ID };

// ─────────────────────────────────────────────────────────────────────────────
// The zone bonus roll
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Roll a zone's own contribution to a kill: the family trickle
 * drop and the zone bonus pool, over and above the mob's own
 * drop table.
 *
 * The two axes are independent, so one kill can pay both: a
 * decay-husk in Sunwell Meadow can drop its shard AND the
 * zone's bonus charm. The family trickle is checked FIRST and
 * `break`s on its first match — a mob belongs to one family,
 * and two matching `familyDrops` rows for one family would be
 * an authoring error, not a double drop.
 *
 * `familyId` is an `EnemyVariantId` — the zone roster's
 * variant axis — because that is the family vocabulary both
 * the zone table and the pack archetype matrix already speak.
 *
 * INTEGRATION POINT, DELIBERATELY NOT WIRED YET:
 * `FrontierPackRuntime.damageMob` (FrontierPackRuntime.ts)
 * knows the archetype and the death position, but the mob
 * record does not carry its spawning zone, so this function
 * cannot be called there today without the spawner stamping
 * the zone onto the mob first. That stamping is the next
 * step; the function is exported and tested so the wiring is
 * a call, not a design. The loot TABLE rows above are the
 * path that is live today — every zone's mobs already farm
 * charms and materials through their archetype's table.
 */
export function rollZoneBonusLoot(
  axes: FrontierZoneLootAxes,
  familyId: EnemyVariantId,
  roll: () => number,
): RolledDrop[] {
  const out: RolledDrop[] = [];

  for (const familyDrop of axes.familyDrops) {
    if (familyDrop.family !== familyId) continue;
    if (roll() < familyDrop.chance) {
      out.push({ itemId: familyDrop.itemId, quantity: 1 });
    }
    // The first matching family row answers for the family,
    // whether it rolled or not.
    break;
  }

  if (roll() < axes.bonusDropChance) {
    const entry = pickWeighted(axes.bonusPool, roll);
    if (entry) out.push({ itemId: entry.itemId, quantity: 1 });
  }

  return out;
}
