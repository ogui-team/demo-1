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
  Pcg32RandomImpl,
  FRONTIER_FALLBACK_GAS_AFFIX_POOL,
  FRONTIER_GAS_RARITY_AFFIX_COUNT,
  decodeFrontierAffixMask,
  deriveFrontierDropSeed,
  deterministicFrontierUuid,
  isFrontierAffixableItem,
  isRollableFrontierGearId,
  pickFrontierGasAffixes,
  resolveFrontierGasAffixPool,
  rollFrontierAffixMask,
  rollFrontierAffixTier,
  rollFrontierColorSeed,
  rollFrontierCorruption,
  rollFrontierEnhancementLevel,
  rollFrontierGasRarity,
  type EnemyVariantId,
  type FrontierGasAffixRoll,
  type FrontierGasRarity,
  type FrontierZoneLootAxes,
} from '@shared/contracts';
import {
  PACK_ARCHETYPES_BY_ID,
  type FrontierLootDrop,
  type FrontierLootDropGasAffix,
  type PackMobArchetype,
} from './FrontierPackRuntime';
import { type Vec3 } from '../sessionContracts';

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
      // 54 → 51: three points pay for the three tomes added below, so the
      // table total (and therefore the gold rate) is unchanged.
      { itemId: 'gold_small', weight: 51, minQuantity: 3, maxQuantity: 12 },
      { itemId: 'health_small', weight: 25, minQuantity: 1, maxQuantity: 2 },
      { itemId: 'ammo_9mm', weight: 20, minQuantity: 4, maxQuantity: 16 },
      // Spell tomes (rolled per-instance when dropped). Low weight: a tome is a
      // skill-changing find, not common fodder.
      { itemId: 'tome_fireball', weight: 2, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_frost_nova', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_poison_seed', weight: 2, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_root_grasp', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_acid_spit', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_mirror_shard', weight: 1, minQuantity: 1, maxQuantity: 1 },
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
      // 45 → 35: ten points pay for the ten mid-band tomes added below;
      // the table total is unchanged (`FrontierDropCoverage` pins it).
      { itemId: 'gold_medium', weight: 35, minQuantity: 8, maxQuantity: 30 },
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
      // Mid-tier spell tomes.
      { itemId: 'tome_ice_lance', weight: 2, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_shadow_clone', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_earth_shatter', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_nature_bloom', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_arcane_advanced', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_poison', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_sun_burst', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_laser_bolt', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_ice_golem', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_fire_imp', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_arcane_archer', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_blood_mage', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_druid', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_storm_loop', weight: 1, minQuantity: 1, maxQuantity: 1 },
    ],
  },
  {
    id: 'loot_high',
    nothingChance: 0.12,
    rollsPerKill: 2,
    entries: [
      // 40 → 31: nine points pay for the nine high-band tomes added below;
      // the table total is unchanged (`FrontierDropCoverage` pins it).
      { itemId: 'gold_large', weight: 31, minQuantity: 25, maxQuantity: 90 },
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
      // High-tier spell tomes.
      { itemId: 'tome_storm', weight: 2, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_void_rift', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_arcane_volley', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_holy', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_void_spike', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_chaos_bolt', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_berserker', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_illusionist', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_necromancer', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_paladin', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_technomancer', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_it_follows', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_crash_zoom', weight: 1, minQuantity: 1, maxQuantity: 1 },
    ],
  },
  {
    id: 'loot_elite',
    nothingChance: 0,
    rollsPerKill: 3,
    entries: [
      // 30 → 20: ten points pay for the ten elite-band tomes added below;
      // the table total is unchanged (`FrontierDropCoverage` pins it).
      { itemId: 'gold_elite', weight: 20, minQuantity: 100, maxQuantity: 400 },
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
      // The incinerator gauntlet: its one point is paid out of `armor_chain`
      // below (14 → 13), so the table total and the gear budget both hold.
      { itemId: 'weapon_incinerator_gauntlet', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'armor_chain', weight: 13, minQuantity: 1, maxQuantity: 1 },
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
      // Elite spell tomes (rare, rolled with full identity/affixes/+level/color seed).
      { itemId: 'tome_snowstorm', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_spirit_walk', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_curse_of_one', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_cursed_bait', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_cursed_coconut', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_distress_rocket', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_ego_banner', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_hallucinogenic_spore', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_herd_rodeo', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_mirrored_dimension', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_ragdoll_slip', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_soul_tether', weight: 1, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'tome_voodoo_radio', weight: 1, minQuantity: 1, maxQuantity: 1 },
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

// ── Server-side deterministic rolled gear (v2 parity) ────────────────────────
// Server-authoritative roll at death; metadata persisted on the drop. Shared
// seed/eligibility/pool/roll mechanics come from @shared/contracts so server
// and client use one source of truth.

/** Compat export; canonical source is shared contracts. */
export const SERVER_FALLBACK_GAS_AFFIX_POOL = FRONTIER_FALLBACK_GAS_AFFIX_POOL;
/** Compat export; canonical source is shared contracts. */
export const deriveServerDropSeed = deriveFrontierDropSeed;
/** Compat export; canonical source is shared contracts. */
export const isServerRollableFrontierGear = isRollableFrontierGearId;

export interface ServerRolledGearPayload {
  version: 2;
  instanceId: string;
  seed: number;
  colorSeed?: number;
  rarity: FrontierGasRarity;
  baseItemId: string;
  gasAffixes: FrontierLootDropGasAffix[];
  affixes: string[];
  enhancementLevel: number;
  isCorrupted: boolean;
  sourceTableId: string;
}

/**
 * Deterministic seeded roll for one gear drop. D2 affixes consume from `next`
 * (main stream, same as legacy/client behavior); per-drop identity/GAS/+level
 * consume from a seeded Pcg32 stream so the full drop is reproducible.
 */
export function rollServerGearPayload(
  itemId: string,
  sourceTableId: string,
  next: () => number,
  salt = 0,
): ServerRolledGearPayload | null {
  if (!isRollableFrontierGearId(itemId)) return null;
  const seed = deriveFrontierDropSeed(next, salt);
  const random = new Pcg32RandomImpl(seed);
  const rarity = rollFrontierGasRarity(random);
  const tier = rollFrontierAffixTier(random, 1);
  const gasAffixes = pickFrontierGasAffixes(
    random,
    resolveFrontierGasAffixPool(itemId),
    FRONTIER_GAS_RARITY_AFFIX_COUNT[rarity],
    tier,
  ) as FrontierGasAffixRoll[] as FrontierLootDropGasAffix[];
  const enhancementLevel = rollFrontierEnhancementLevel(random, rarity);
  const isCorrupted = rollFrontierCorruption(random, rarity, enhancementLevel);
  // D2 frontier affixes (BASE stat application) from the main stream.
  const d2Mask = isFrontierAffixableItem(itemId) ? rollFrontierAffixMask(next) : 0;
  const affixes = decodeFrontierAffixMask(d2Mask);
  const instanceId = deterministicFrontierUuid(random);
  const colorSeed = rollFrontierColorSeed(random);
  return {
    version: 2,
    instanceId,
    seed,
    colorSeed,
    rarity,
    baseItemId: itemId,
    gasAffixes,
    affixes,
    enhancementLevel,
    isCorrupted,
    sourceTableId,
  };
}

/**
 * Build the loot roller the pack runtime takes as a port.
 *
 * THE DROP LANDS AT THE POSITION IT IS GIVEN, VERBATIM.
 * (See mob feet/centre convention — the pack runtime owns the number.)
 *
 * WHAT IS ROLLED HERE, AND WHY IT IS ROLLED HERE
 * ----------------------------------------------
 * Deterministic, server-authoritative drop outcomes at death. For rollable gear
 * this emits v2 seeded metadata (GAS rarity/affixes, D2 affixes, +level,
 * corruption, stable instanceId/seed) so the drop is unique/marketable and is a
 * distinct non-stacking instance. The result is persisted on the world-object
 * drop and must not be re-rolled on pickup or hand-drop.
 *
 * Non-rollable items (gold, consumables, ammo, materials, charms, runes) keep
 * plain stackable drops with no per-instance metadata.
 */
export function createLootRoller(
  nextWorldObjectId: () => string,
): (archetype: PackMobArchetype, position: Vec3, roll: () => number) => FrontierLootDrop[] {
  return (archetype, position, roll) => {
    const tableId = archetype.lootTableId;
    if (!LOOT_TABLES_BY_ID.has(tableId)) return [];

    let salt = 0;
    return rollLootTable(tableId, roll).map((drop) => {
      const base: FrontierLootDrop = {
        itemId: drop.itemId,
        quantity: drop.quantity,
        position: { x: position.x, y: position.y, z: position.z },
        worldObjectId: nextWorldObjectId(),
      };
      if (!isServerRollableFrontierGear(drop.itemId)) return base;
      // Per-drop salt keeps multiple gear drops from one kill distinct even
      // when they share the same main-stream position.
      const rolled = rollServerGearPayload(drop.itemId, tableId, roll, salt++);
      if (!rolled) return base;
      return {
        ...base,
        version: rolled.version,
        instanceId: rolled.instanceId,
        seed: rolled.seed,
        colorSeed: rolled.colorSeed,
        rarity: rolled.rarity,
        baseItemId: rolled.baseItemId,
        gasAffixes: rolled.gasAffixes,
        enhancementLevel: rolled.enhancementLevel,
        isCorrupted: rolled.isCorrupted,
        affixes: rolled.affixes,
        sourceTableId: rolled.sourceTableId,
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
