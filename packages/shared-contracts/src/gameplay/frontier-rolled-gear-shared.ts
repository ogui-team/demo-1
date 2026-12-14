/**
 * Shared rolled-gear data/helpers for Aurelia/frontier mob drops.
 *
 * WHY THIS EXISTS
 * ---------------
 * The server is authoritative and must roll deterministic per-instance gear
 * metadata (GAS rarity/affixes, D2 affixes, +level, corruption, identity). The
 * GAS template `affixPool` mapping used to live only in client GAS data
 * (`client/.../gas/data/items.ts`), so the server could not resolve
 * template-specific pools and had to fall back to a generic pool. That created
 * parity friction and a second place for affix-pool intent to drift.
 *
 * This module holds ONLY the pure, server-safe data/logic both sides need:
 * - fallback GAS affix pool
 * - template/base item id -> GAS affixPool map (extracted from GAS items data)
 * - affix-pool resolution
 * - deterministic drop-seed derivation
 * - rollable frontier gear eligibility (id-shape based)
 * - shared GAS rarity/affix-tier/enhancement/corruption roll mechanics
 *
 * Client-only presentation/ability/render fields remain client-owned.
 */

import { isFrontierAffixableItem } from './frontier-loot';
import {
  parseTomeInstanceState,
  parseWeaponAppearanceSeed,
  type TomeInstanceState,
  type WeaponAppearanceSeed,
} from '../items/ItemContracts';

/** Minimal PRNG interface accepted by shared roll helpers. */
export interface FrontierRollRng {
  next(): number;
}

/** GAS rarity tiers used for rolled frontier gear. */
export type FrontierGasRarity = 'Common' | 'Magic' | 'Rare' | 'Unique' | 'Legendary';
/** GAS affix tier buckets used by the roll. */
export type FrontierAffixTier = 'Minor' | 'Major' | 'Exalted';
/** One rolled GAS affix (JSON-serialisable, server/client compatible). */
export interface FrontierGasAffixRoll {
  templateId: string;
  tier: number | string;
  rollMultiplier: number;
}

/** Verified GAS affix ids used when an item has no template pool. */
export const FRONTIER_FALLBACK_GAS_AFFIX_POOL: readonly string[] = [
  'affix_savage',
  'affix_swift',
  'affix_piercing',
  'affix_staggering',
  'affix_reinforced',
  'affix_chilling',
  'affix_overclocked',
  'affix_vampiric',
];

/** Rarity weights (sum 100). Common is the floor; high tiers stay aspirational. */
export const FRONTIER_GAS_RARITY_WEIGHTS: ReadonlyArray<readonly [FrontierGasRarity, number]> = [
  ['Common', 44],
  ['Magic', 31],
  ['Rare', 16],
  ['Unique', 7],
  ['Legendary', 2],
];

export const FRONTIER_GAS_RARITY_AFFIX_COUNT: Readonly<Record<FrontierGasRarity, number>> = {
  Common: 0,
  Magic: 1,
  Rare: 2,
  Unique: 3,
  Legendary: 4,
};

export const FRONTIER_GAS_AFFIX_TIER_RANGES: Readonly<Record<FrontierAffixTier, readonly [number, number]>> = {
  Minor: [0.7, 0.9],
  Major: [0.9, 1.1],
  Exalted: [1.1, 1.4],
};

/**
 * Template/base item id -> GAS affixPool (server-safe, data-only).
 * Extracted from client GAS items data; empty pools omitted.
 * Keep in sync with `client/src/2-systems/gameplay/systems/gas/data/items.ts`
 * when template pools change (or regenerate).
 */
export const FRONTIER_GAS_TEMPLATE_AFFIX_POOLS: Readonly<Record<string, readonly string[]>> = {
  base_pistol: ['affix_savage', 'affix_swift', 'affix_vampiric'],
  base_shotgun: ['affix_savage', 'affix_swift', 'affix_reinforced'],
  base_grenade_launcher: ['affix_savage', 'affix_reinforced'],
  base_flare_gun: ['affix_swift', 'affix_vampiric'],
  base_necromancy_tome: ['affix_swift', 'affix_savage'],
  base_arcane_offhand: ['affix_swift', 'affix_reinforced'],
  tome_ice_lance: ['affix_fortified', 'affix_chilling'],
  tome_fire_imp: ['affix_overclocked', 'affix_vampiric'],
  tome_ice_golem: ['affix_fortified', 'affix_chilling'],
  tome_frost_nova: ['affix_swift', 'affix_chilling'],
  tome_fireball: ['affix_swift', 'affix_volatile'],
  tome_poison_seed: ['affix_chilling', 'affix_volatile'],
  base_assault_rifle: ['affix_savage', 'affix_swift', 'affix_vampiric', 'affix_volatile', 'affix_staggering'],
  weapon_smg: ['affix_savage', 'affix_swift', 'affix_staggering', 'affix_overclocked', 'affix_volatile'],
  weapon_pistol: ['affix_savage', 'affix_piercing'],
  weapon_shotgun: ['affix_staggering', 'affix_savage'],
  weapon_macuahuitl: ['affix_savage', 'affix_staggering'],
  weapon_shortsword: ['affix_savage', 'affix_swift'],
  weapon_longsword: ['affix_savage', 'affix_staggering', 'affix_reinforced'],
  weapon_dagger: ['affix_swift', 'affix_piercing'],
  weapon_club: ['affix_staggering', 'affix_reinforced'],
  weapon_rifle: ['affix_piercing', 'affix_savage', 'affix_overclocked'],
  base_sniper_rifle: ['affix_piercing', 'affix_savage', 'affix_chilling', 'affix_corrupted'],
  tome_arcane_advanced: ['affix_swift', 'affix_fortified', 'affix_chilling'],
  tome_poison: ['affix_swift', 'affix_staggering', 'affix_vampiric'],
  tome_holy: ['affix_reinforced', 'affix_fortified', 'affix_lifesurge'],
  accessory_dash_ring: ['affix_swift', 'affix_fortified', 'affix_lifesurge'],
  accessory_summoner_ring: ['affix_corrupted', 'affix_vampiric', 'affix_staggering'],
  weapon_incinerator_gauntlet: ['affix_overclocked', 'affix_savage', 'affix_bastion'],
  tome_storm_loop: ['affix_overclocked', 'affix_chilling', 'affix_bastion'],
  accessory_guardian_prism: ['affix_bastion', 'affix_fortified', 'affix_lifesurge'],
  sigil_meteor: ['affix_savage'],
  sigil_glacial_verdict: ['affix_fortified'],
  sigil_skyfall: ['affix_savage'],
  sigil_solar_pillar: ['affix_fortified', 'affix_savage'],
  sigil_shroud: ['affix_swift', 'affix_overclocked'],
  sigil_arcane_stride: ['affix_swift'],
  sigil_death_bolt: ['affix_savage'],
  sigil_grasp_of_void: ['affix_swift', 'affix_vampiric'],
  sigil_repulsor_burst: ['affix_fortified', 'affix_lifesurge'],
  codex_hexmark: ['affix_swift', 'affix_savage'],
  sigil_orbital_wards: ['affix_swift', 'affix_fortified'],
  sigil_aether_turret: ['affix_swift', 'affix_savage'],
  sigil_seeking_missiles: ['affix_savage', 'affix_swift'],
  sigil_stormlance: ['affix_savage'],
  sigil_cinder_vortex: ['affix_savage', 'affix_fortified'],
  sigil_frostbound_aura: ['affix_swift'],
  sigil_chain_scythe: ['affix_savage', 'affix_swift'],
  sigil_warding_totem: ['affix_fortified'],
  sigil_rupture_charge: ['affix_swift'],
  sigil_glacial_prison: ['affix_savage', 'affix_fortified'],
  tome_it_follows: ['affix_savage', 'affix_swift', 'affix_vampiric'],
  tome_crash_zoom: ['affix_swift', 'affix_volatile'],
  tome_hallucinogenic_spore: ['affix_savage', 'affix_reinforced', 'affix_corrupted'],
  tome_cursed_coconut: ['affix_volatile', 'affix_staggering', 'affix_savage'],
  tome_voodoo_radio: ['affix_swift', 'affix_overclocked', 'affix_lifesurge'],
  tome_ragdoll_slip: ['affix_savage', 'affix_chilling', 'affix_staggering'],
  tome_mirrored_dimension: ['affix_overclocked', 'affix_bastion', 'affix_fortified'],
  tome_distress_rocket: ['affix_savage', 'affix_lifesurge'],
  tome_ego_banner: ['affix_reinforced', 'affix_vampiric', 'affix_bastion'],
  tome_cursed_bait: ['affix_volatile', 'affix_corrupted', 'affix_staggering'],
  tome_soul_tether: ['affix_lifesurge', 'affix_reinforced', 'affix_vampiric'],
  tome_herd_rodeo: ['affix_swift', 'affix_overclocked', 'affix_volatile'],
  tome_blood_mage: ['affix_vampiric', 'affix_volatile'],
  tome_arcane_archer: ['affix_piercing', 'affix_chilling'],
  tome_necromancer: ['affix_corrupted', 'affix_lifesurge'],
  tome_paladin: ['affix_fortified', 'affix_bastion'],
  tome_berserker: ['affix_staggering', 'affix_overclocked'],
  tome_druid: ['affix_chilling', 'affix_reinforced'],
  tome_illusionist: ['affix_staggering', 'affix_volatile'],
  tome_technomancer: ['affix_piercing', 'affix_overclocked'],
  weapon_rifle_ar: ['affix_savage', 'affix_piercing'],
  weapon_knife: ['affix_swift', 'affix_piercing'],
  weapon_revolver: ['affix_savage', 'affix_chilling'],
  weapon_machinePistol: ['affix_swift', 'affix_overclocked'],
  weapon_repeater: ['affix_piercing', 'affix_savage'],
  weapon_marksmanRifle: ['affix_piercing', 'affix_chilling'],
  weapon_scatterGun: ['affix_staggering', 'affix_savage'],
  weapon_autoShotgun: ['affix_staggering', 'affix_overclocked'],
  weapon_nailgun: ['affix_savage', 'affix_overclocked'],
  weapon_arcProjector: ['affix_chilling', 'affix_volatile'],
  weapon_flamethrower: ['affix_chilling', 'affix_overclocked'],
  weapon_plasmaCarbine: ['affix_piercing', 'affix_volatile'],
  weapon_warScythe: ['affix_staggering', 'affix_savage'],
  weapon_glaive: ['affix_staggering', 'affix_reinforced'],
  weapon_boneCudgel: ['affix_staggering', 'affix_reinforced'],
  weapon_stoneHammer: ['affix_staggering', 'affix_reinforced'],
  weapon_karambit: ['affix_swift', 'affix_piercing'],
  weapon_spiritLantern: ['affix_chilling', 'affix_swift'],
  weapon_boneCaster: ['affix_chilling', 'affix_savage'],
  weapon_shortswordDawn: ['affix_savage', 'affix_swift'],
  weapon_bastardSword: ['affix_staggering', 'affix_savage'],
  weapon_runicAxe: ['affix_staggering', 'affix_reinforced'],
  weapon_halberdEclipse: ['affix_staggering', 'affix_reinforced'],
  weapon_warHammer: ['affix_staggering', 'affix_reinforced'],
  weapon_jadeDagger: ['affix_swift', 'affix_piercing'],
  weapon_cenoteScythe: ['affix_chilling', 'affix_staggering'],
  weapon_sunDiscGlaive: ['affix_staggering', 'affix_savage'],
  weapon_jungleCrossbow: ['affix_piercing', 'affix_savage'],
  weapon_fireStaff: ['affix_chilling', 'affix_volatile'],
  weapon_soulLanternMace: ['affix_staggering', 'affix_reinforced'],
  weapon_crownsword: ['affix_staggering', 'affix_reinforced'],
  weapon_wayfarer_reis: ['affix_piercing', 'affix_savage'],
  weapon_titan_breaker: ['affix_staggering', 'affix_reinforced'],
  weapon_warden_stave: ['affix_chilling', 'affix_swift'],
  weapon_merchant_dagger: ['affix_swift', 'affix_piercing'],
  weapon_scimitar: ['affix_swift', 'affix_savage'],
  weapon_bow: ['affix_piercing', 'affix_savage'],
  weapon_quetzalBow: ['affix_swift', 'affix_piercing'],
  weapon_longbow: ['affix_piercing', 'affix_savage'],
  weapon_recurveBow: ['affix_swift', 'affix_piercing'],
  weapon_duelingPistol: ['affix_savage', 'affix_swift'],
  weapon_burstRifle: ['affix_piercing', 'affix_overclocked'],
  tome_storm: ['affix_chilling', 'affix_volatile'],
  tome_shadow_clone: ['affix_staggering', 'affix_volatile'],
  tome_earth_shatter: ['affix_reinforced', 'affix_staggering'],
  tome_nature_bloom: ['affix_chilling', 'affix_reinforced'],
  tome_void_rift: ['affix_volatile', 'affix_chilling'],
  tome_arcane_volley: ['affix_piercing', 'affix_volatile'],
  tome_laser_bolt: ['affix_piercing', 'affix_overclocked'],
  tome_root_grasp: ['affix_reinforced', 'affix_staggering'],
  tome_snowstorm: ['affix_chilling', 'affix_reinforced'],
  tome_spirit_walk: ['affix_staggering', 'affix_volatile'],
  tome_curse_of_one: ['affix_volatile', 'affix_chilling'],
  weapon_spiritSwarmStaff: ['affix_savage', 'affix_chilling'],
  weapon_poisonBlowgun: ['affix_chilling', 'affix_volatile'],
};

/** Resolve the GAS affix pool for an item id (shared template map first, then fallback). */
export function resolveFrontierGasAffixPool(itemId: string): readonly string[] {
  const pool = FRONTIER_GAS_TEMPLATE_AFFIX_POOLS[itemId];
  if (pool && pool.length > 0) return pool;
  return FRONTIER_FALLBACK_GAS_AFFIX_POOL;
}

/**
 * Derive a stable 32-bit seed for one drop from the main RNG stream plus a salt.
 * Must match client/server roll behavior for a given stream.
 */
export function deriveFrontierDropSeed(next: () => number, salt: number): number {
  const a = Math.floor(next() * 0xffffffff) >>> 0;
  return ((a ^ Math.imul(salt >>> 0, 0x9e3779b1)) >>> 0) || 1;
}

/** True when a dropped item id should receive a per-instance rolled payload. */
export function isRollableFrontierGearId(itemId: string | null | undefined): itemId is string {
  if (typeof itemId !== 'string' || itemId.length === 0) return false;
  if (itemId.startsWith('gold_')) return false;
  if (itemId.startsWith('ammo_') || itemId.startsWith('health_') || itemId.startsWith('potion_')) return false;
  if (itemId.startsWith('material_') || itemId.startsWith('charm_') || itemId.startsWith('rune_')) return false;
  if (itemId === 'bandage' || itemId.endsWith('_elixir') || itemId.startsWith('consumable_')) return false;
  return isFrontierAffixableItem(itemId) || itemId.startsWith('weapon_') || itemId.startsWith('tome_') || itemId.startsWith('armor_') || itemId.startsWith('base_');
}

export function rollFrontierGasRarity(random: FrontierRollRng): FrontierGasRarity {
  const roll = random.next() * 100;
  let acc = 0;
  for (const [rarity, weight] of FRONTIER_GAS_RARITY_WEIGHTS) {
    acc += weight;
    if (roll < acc) return rarity;
  }
  return 'Common';
}

export function rollFrontierAffixTier(random: FrontierRollRng, level: number): FrontierAffixTier {
  const roll = random.next();
  if (level >= 15) return roll < 0.2 ? 'Exalted' : 'Major';
  if (level >= 7) return roll < 0.5 ? 'Major' : 'Minor';
  return 'Minor';
}

export function rollFrontierGasAffixMultiplier(random: FrontierRollRng, tier: FrontierAffixTier): number {
  const [min, max] = FRONTIER_GAS_AFFIX_TIER_RANGES[tier];
  return min + random.next() * (max - min);
}

export function pickFrontierGasAffixes(
  random: FrontierRollRng,
  pool: readonly string[],
  count: number,
  tier: FrontierAffixTier,
): FrontierGasAffixRoll[] {
  const out: FrontierGasAffixRoll[] = [];
  const remaining = pool.length > 0 ? [...pool] : [...FRONTIER_FALLBACK_GAS_AFFIX_POOL];
  for (let i = 0; i < count && remaining.length > 0; i++) {
    const idx = Math.floor(random.next() * remaining.length);
    const [picked] = remaining.splice(idx, 1);
    out.push({ templateId: picked, tier, rollMultiplier: rollFrontierGasAffixMultiplier(random, tier) });
  }
  return out;
}

/** Marketable-by-chance enhancement roll: most drops +0, rarer rolls can arrive pre-plused. */
export function rollFrontierEnhancementLevel(random: FrontierRollRng, rarity: FrontierGasRarity): number {
  const gate =
    rarity === 'Legendary' ? 0.55 : rarity === 'Unique' ? 0.4 : rarity === 'Rare' ? 0.22 : rarity === 'Magic' ? 0.1 : 0.04;
  if (random.next() >= gate) return 0;
  const r = random.next();
  if (r < 0.45) return 1 + Math.floor(random.next() * 3); // 1-3
  if (r < 0.75) return 4 + Math.floor(random.next() * 3); // 4-6
  if (r < 0.92) return 7 + Math.floor(random.next() * 3); // 7-9
  if (r < 0.985) return 10 + Math.floor(random.next() * 2); // 10-11
  return 12;
}

/** Corruption is a rare marketable modifier, more likely on high-plus/high-rarity. */
export function rollFrontierCorruption(random: FrontierRollRng, rarity: FrontierGasRarity, level: number): boolean {
  if (level <= 0) return false;
  const chance = (rarity === 'Legendary' ? 0.18 : rarity === 'Unique' ? 0.12 : rarity === 'Rare' ? 0.07 : 0.03) + level * 0.006;
  return random.next() < chance;
}

/** Deterministic UUID-shaped id from a PRNG stream (stable per seed/stream). */
export function deterministicFrontierUuid(random: FrontierRollRng): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (random.next() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Deterministic visual color seed from a PRNG stream (append after existing draws to preserve roll parity). */
export function rollFrontierColorSeed(random: FrontierRollRng): number {
  return (Math.floor(random.next() * 0xffffffff) >>> 0) || 1;
}

// ── Rolled/credited item metadata (server+client parity) ─────────────────────

/** Max enhancement level for rolled/credited frontier gear. */
export const MAX_FRONTIER_ENHANCEMENT_LEVEL = 12;

/**
 * Whitelisted metadata carried by server-credited / authoritative rolled items.
 * Must stay compatible with server inventory credit and client readers.
 */
export interface FrontierCreditedItemMetadata {
  /** Schema version: 1=legacy D2/smith, 2=seeded marketable rolled gear. */
  version?: number;
  /** Stable per-drop identity; present => distinct non-stacking instance. */
  instanceId?: string;
  seed?: number;
  colorSeed?: number;
  rarity?: string;
  baseItemId?: string;
  /** GAS rarity/affixes (marketability/equip metadata). */
  gasAffixes?: FrontierGasAffixRoll[];
  /** Smith/drop enhancement level, 0..MAX_FRONTIER_ENHANCEMENT_LEVEL. */
  enhancementLevel?: number;
  /** Set by corruption path; blocks until cleansed where applicable. */
  isCorrupted?: boolean;
  /** Rolled D2/frontier affix ids (opaque strings to inventory). */
  affixes?: string[];
  /** Which drop/table produced this, for analytics and rebuilds. */
  sourceTableId?: string;
  /**
   * Spell-tome progression carried by THIS instance (rank/xp/upgrades).
   * Present => never stacks: two tomes of the same id are different books.
   * Parsed strictly on the way in (see `parseTomeInstanceState`).
   */
  tomeState?: TomeInstanceState;
  /**
   * Rolled weapon skin seed carried by THIS instance. Present => never
   * stacks: two swords of the same template wear differently. Parsed
   * strictly on the way in (see `parseWeaponAppearanceSeed`).
   */
  weaponAppearance?: WeaponAppearanceSeed;
}

/**
 * True when metadata carries per-instance state that stacking would destroy.
 * Mirrors server inventory writer semantics (do not add colorSeed/baseItemId-only
 * here without also updating server credit behavior).
 */
export function hasFrontierPerInstanceRolledMetadata(
  metadata: FrontierCreditedItemMetadata | undefined | null,
): boolean {
  if (!metadata) return false;
  return (
    metadata.enhancementLevel !== undefined
    || metadata.isCorrupted !== undefined
    || (metadata.affixes !== undefined && metadata.affixes.length > 0)
    || metadata.sourceTableId !== undefined
    || typeof metadata.instanceId === 'string'
    || typeof metadata.seed === 'number'
    || typeof metadata.rarity === 'string'
    || (Array.isArray(metadata.gasAffixes) && metadata.gasAffixes.length > 0)
    || metadata.tomeState !== undefined
    || metadata.weaponAppearance !== undefined
    || metadata.version === 2
  );
}

/**
 * Sanitize untrusted metadata into the whitelisted subset that may be credited/
 * carried by authoritative drops/inventory. Matches server
 * `sanitizeCreditedItemMetadata` semantics for multiplayer parity:
 * - unknown fields dropped
 * - invalid enhancementLevel omitted (not clamped); server credit rejects
 *   out-of-range levels when per-instance metadata is credited
 * - returns undefined when nothing valid survives
 */
export function sanitizeFrontierCreditedItemMetadata(raw: unknown): FrontierCreditedItemMetadata | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const metadata = raw as Record<string, unknown>;

  const bag: FrontierCreditedItemMetadata = {};
  const level = metadata.enhancementLevel;
  if (typeof level === 'number' && Number.isInteger(level) && level >= 0 && level <= MAX_FRONTIER_ENHANCEMENT_LEVEL) {
    bag.enhancementLevel = level;
  }
  if (typeof metadata.isCorrupted === 'boolean') {
    bag.isCorrupted = metadata.isCorrupted;
  }
  if (Array.isArray(metadata.affixes)) {
    bag.affixes = metadata.affixes.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0 && entry.length <= 64);
  }
  if (typeof metadata.sourceTableId === 'string' && metadata.sourceTableId.length > 0 && metadata.sourceTableId.length <= 64) {
    bag.sourceTableId = metadata.sourceTableId;
  }

  // v2 rolled/marketable identity. Whitelisted and validated.
  const version = metadata.version;
  if (typeof version === 'number' && (version === 1 || version === 2)) bag.version = version;
  if (typeof metadata.instanceId === 'string' && metadata.instanceId.length > 0 && metadata.instanceId.length <= 128) {
    bag.instanceId = metadata.instanceId;
  }
  if (typeof metadata.seed === 'number' && Number.isFinite(metadata.seed)) {
    bag.seed = metadata.seed >>> 0;
  }
  if (typeof metadata.colorSeed === 'number' && Number.isFinite(metadata.colorSeed)) {
    bag.colorSeed = metadata.colorSeed >>> 0;
  }
  if (typeof metadata.rarity === 'string' && metadata.rarity.length > 0 && metadata.rarity.length <= 32) {
    bag.rarity = metadata.rarity;
  }
  if (typeof metadata.baseItemId === 'string' && metadata.baseItemId.length > 0 && metadata.baseItemId.length <= 128) {
    bag.baseItemId = metadata.baseItemId;
  }
  if (Array.isArray(metadata.gasAffixes)) {
    const gas = metadata.gasAffixes
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return null;
        const e = entry as Record<string, unknown>;
        if (typeof e.templateId !== 'string' || !e.templateId || e.templateId.length > 64) return null;
        const tierRaw = e.tier;
        const tier = typeof tierRaw === 'number' && Number.isFinite(tierRaw)
          ? Math.max(1, Math.min(5, Math.floor(tierRaw)))
          : (typeof tierRaw === 'string' && tierRaw.length <= 24 ? tierRaw : 1);
        const rollMultiplier = typeof e.rollMultiplier === 'number' && Number.isFinite(e.rollMultiplier)
          ? Math.min(8, Math.max(0, e.rollMultiplier))
          : 1;
        return { templateId: e.templateId, tier, rollMultiplier } as FrontierGasAffixRoll;
      })
      .filter((e): e is FrontierGasAffixRoll => e !== null)
      .slice(0, 16);
    if (gas.length > 0) bag.gasAffixes = gas;
  }

  // Tome progression + weapon skin seed ride through the strict instance
  // parsers: a malformed payload is dropped whole, never half-carried into
  // an authoritative inventory.
  const tomeState = parseTomeInstanceState(metadata.tomeState);
  if (tomeState) bag.tomeState = tomeState;
  const weaponAppearance = parseWeaponAppearanceSeed(metadata.weaponAppearance);
  if (weaponAppearance) bag.weaponAppearance = weaponAppearance;

  if (Object.keys(bag).length === 0) return undefined;
  return bag;
}
