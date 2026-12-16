/**
 * Frontier mounts — rideable creatures for fast travel across the open world.
 *
 * WHAT A MOUNT IS
 * ----------------
 * A persistent entity the player can summon, mount, and ride. Mounts have:
 * - A visual model (composite body from the prefab catalogue)
 * - Movement stats (speed, turn rate, stamina)
 * - A summon cooldown (prevents combat abuse)
 * - An inventory slot for mount-specific gear (saddle, barding, saddlebags)
 *
 * SUMMONING
 * ---------
 * - Press `Z` (configurable) to summon/dismiss.
 * - Summon has a cast time (2s) and a cooldown (30s after dismiss).
 * - Cannot summon while in combat (combat lock checks).
 * - Mount appears at player's position, already mounted.
 *
 * RIDING
 * ------
 * - Movement speed multiplier: 2.5x base walk speed.
 * - Turn rate reduced (mounted turning is wider).
 * - Stamina bar: drains while galloping (Shift), recovers when not.
 * - Cannot use abilities while mounted (must dismount to fight).
 * - Auto-dismount on: taking damage, entering combat, using ability, pressing Z.
 *
 * MOUNT GEAR
 * ----------
 * - Saddle: +stamina, +speed
 * - Barding: +armour, -speed
 * - Saddlebags: +inventory capacity (shared with player)
 * Gear is crafted at the smith using frontier materials.
 *
 * WHY SHARED CONTRACTS
 * --------------------
 * The server owns mount state (position, stamina, gear, cooldown).
 * The client renders the mount and predicts movement.
 * Both sides need the same stat definitions and gear tables.
 */

/** Mount variant — which creature the player rides. */
export type MountVariantId =
  | 'frontier-strider'      // Ostrich-like, balanced
  | 'ashen-courser'         // Fast, low stamina
  | 'verdant-charger'       // Tanky, slow
  | 'elder-antler'          // High stamina, terrain mastery
  | 'harbour-walker';       // Water-walking, coastal

/** Mount gear slot. */
export type MountGearSlot = 'saddle' | 'barding' | 'saddlebags';

/** Mount gear item. */
export interface MountGear {
  readonly id: string;
  readonly label: string;
  readonly slot: MountGearSlot;
  readonly tier: 1 | 2 | 3;
  /** Stat modifiers applied while equipped. */
  readonly modifiers: {
    readonly speedMult?: number;      // e.g. 1.1 = +10%
    readonly staminaMax?: number;     // flat bonus
    readonly staminaRegen?: number;   // per second
    readonly armour?: number;         // flat DR
    readonly inventoryBonus?: number; // extra slots
  };
  /** Crafting cost at the smith. */
  readonly craftCost: Record<string, number>; // itemId -> quantity
  /** Visual prefab key for the gear piece. */
  readonly visualPrefab: string;
}

/** Base mount stats by variant. */
export interface MountVariantStats {
  readonly variantId: MountVariantId;
  readonly label: string;
  readonly baseSpeedMult: number;      // multiplier on player base speed
  readonly maxStamina: number;
  readonly staminaRegenPerSec: number;
  readonly turnRateMult: number;       // < 1 = wider turns
  readonly gallopStaminaCostPerSec: number;
  readonly visualPrefab: string;       // composite body key
  readonly specialTrait?: 'water-walk' | 'climb' | 'no-fall-damage';
}

/** The complete mount table. */
export const MOUNT_VARIANTS: readonly MountVariantStats[] = [
  {
    variantId: 'frontier-strider',
    label: 'Frontier Strider',
    baseSpeedMult: 2.5,
    maxStamina: 100,
    staminaRegenPerSec: 15,
    turnRateMult: 0.7,
    gallopStaminaCostPerSec: 20,
    visualPrefab: 'mount_strider',
    // No special trait — the all-rounder.
  },
  {
    variantId: 'ashen-courser',
    label: 'Ashen Courser',
    baseSpeedMult: 3.2,
    maxStamina: 70,
    staminaRegenPerSec: 10,
    turnRateMult: 0.55,
    gallopStaminaCostPerSec: 30,
    visualPrefab: 'mount_courser',
    // Speed demon — burns stamina fast, turns wide.
  },
  {
    variantId: 'verdant-charger',
    label: 'Verdant Charger',
    baseSpeedMult: 2.0,
    maxStamina: 140,
    staminaRegenPerSec: 20,
    turnRateMult: 0.8,
    gallopStaminaCostPerSec: 15,
    visualPrefab: 'mount_charger',
    // Tank mount — slow but durable, great for hauling.
  },
  {
    variantId: 'elder-antler',
    label: 'Elder Antler',
    baseSpeedMult: 2.4,
    maxStamina: 120,
    staminaRegenPerSec: 25,
    turnRateMult: 0.75,
    gallopStaminaCostPerSec: 18,
    visualPrefab: 'mount_elder_antler',
    specialTrait: 'no-fall-damage',
    // Mountain goat traits — ignores fall damage, good stamina.
  },
  {
    variantId: 'harbour-walker',
    label: 'Harbour Walker',
    baseSpeedMult: 2.2,
    maxStamina: 100,
    staminaRegenPerSec: 18,
    turnRateMult: 0.7,
    gallopStaminaCostPerSec: 18,
    visualPrefab: 'mount_harbour_walker',
    specialTrait: 'water-walk',
    // Water strider — walks on water surface, coastal travel.
  },
];

/** Mount gear table — crafted at the smith. */
export const MOUNT_GEAR: readonly MountGear[] = [
  // Saddles
  {
    id: 'mount_gear_saddle_leather',
    label: 'Leather Saddle',
    slot: 'saddle',
    tier: 1,
    modifiers: { speedMult: 1.05, staminaMax: 10 },
    craftCost: { 'mat_leather_scraps': 8, 'mat_iron_ingot': 4 },
    visualPrefab: 'gear_saddle_leather',
  },
  {
    id: 'mount_gear_saddle_reinforced',
    label: 'Reinforced Saddle',
    slot: 'saddle',
    tier: 2,
    modifiers: { speedMult: 1.1, staminaMax: 25, staminaRegen: 2 },
    craftCost: { 'mat_thick_hide': 12, 'mat_steel_ingot': 6, 'mat_tempering_shard': 2 },
    visualPrefab: 'gear_saddle_reinforced',
  },
  {
    id: 'mount_gear_saddle_masterwork',
    label: 'Masterwork Saddle',
    slot: 'saddle',
    tier: 3,
    modifiers: { speedMult: 1.15, staminaMax: 40, staminaRegen: 5 },
    craftCost: { 'mat_pristine_hide': 10, 'mat_orichalcum_ingot': 8, 'mat_soulstone': 1 },
    visualPrefab: 'gear_saddle_masterwork',
  },
  // Barding
  {
    id: 'mount_gear_barding_leather',
    label: 'Leather Barding',
    slot: 'barding',
    tier: 1,
    modifiers: { armour: 8, speedMult: 0.95 },
    craftCost: { 'mat_leather_scraps': 12, 'mat_iron_ingot': 6 },
    visualPrefab: 'gear_barding_leather',
  },
  {
    id: 'mount_gear_barding_chain',
    label: 'Chain Barding',
    slot: 'barding',
    tier: 2,
    modifiers: { armour: 18, speedMult: 0.9 },
    craftCost: { 'mat_steel_ingot': 15, 'mat_tempering_shard': 3 },
    visualPrefab: 'gear_barding_chain',
  },
  {
    id: 'mount_gear_barding_plate',
    label: 'Plate Barding',
    slot: 'barding',
    tier: 3,
    modifiers: { armour: 35, speedMult: 0.82 },
    craftCost: { 'mat_orichalcum_ingot': 12, 'mat_wardstone': 4, 'mat_soulstone': 1 },
    visualPrefab: 'gear_barding_plate',
  },
  // Saddlebags
  {
    id: 'mount_gear_bags_simple',
    label: 'Simple Saddlebags',
    slot: 'saddlebags',
    tier: 1,
    modifiers: { inventoryBonus: 4 },
    craftCost: { 'mat_cloth_scraps': 10, 'mat_leather_scraps': 4 },
    visualPrefab: 'gear_bags_simple',
  },
  {
    id: 'mount_gear_bags_reinforced',
    label: 'Reinforced Saddlebags',
    slot: 'saddlebags',
    tier: 2,
    modifiers: { inventoryBonus: 8, staminaMax: 15 },
    craftCost: { 'mat_thick_hide': 8, 'mat_cloth_bolt': 6, 'mat_steel_ingot': 4 },
    visualPrefab: 'gear_bags_reinforced',
  },
  {
    id: 'mount_gear_bags_expedition',
    label: 'Expedition Saddlebags',
    slot: 'saddlebags',
    tier: 3,
    modifiers: { inventoryBonus: 12, staminaMax: 25, staminaRegen: 3 },
    craftCost: { 'mat_pristine_hide': 6, 'mat_silk_bolt': 8, 'mat_soulstone': 1 },
    visualPrefab: 'gear_bags_expedition',
  },
];

/** Summon/recall configuration. */
export const MOUNT_SUMMON_CONFIG = {
  /** Cast time in seconds before mount appears. */
  castTimeSeconds: 2,
  /** Cooldown after dismissing before can summon again. */
  dismissCooldownSeconds: 30,
  /** Cooldown after forced dismount (combat, damage). */
  forcedDismountCooldownSeconds: 60,
  /** Maximum distance from player the mount can be recalled from. */
  maxRecallDistance: 200,
} as const;

/** Mount state on the wire. */
export interface MountSnapshot {
  /** Unique mount instance ID. */
  readonly instanceId: string;
  /** Which variant this mount is. */
  readonly variantId: MountVariantId;
  /** Current world position. */
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  /** Current rotation (y-axis radians). */
  readonly rotation: number;
  /** Current stamina (0..maxStamina). */
  readonly stamina: number;
  /** Whether currently galloping (Shift held). */
  readonly isGalloping: boolean;
  /** Equipped gear IDs. */
  readonly gear: Partial<Record<MountGearSlot, string>>;
  /** Owner player ID. */
  readonly ownerId: string;
  /** Summon cooldown remaining (ms), 0 = ready. */
  readonly summonCooldownMs: number;
}

/** Mount action types for network commands. */
export type MountActionType =
  | 'mount_summon'
  | 'mount_dismiss'
  | 'mount_gear_equip'
  | 'mount_gear_unequip';

/** Mount action payload. */
export interface MountAction {
  readonly type: MountActionType;
  readonly data: {
    readonly variantId?: MountVariantId;
    readonly gearId?: string;
    readonly slot?: MountGearSlot;
    readonly position?: { readonly x: number; readonly y: number; readonly z: number };
  };
}

/** Helper: get variant stats by ID. */
export function getMountVariantStats(variantId: MountVariantId): MountVariantStats | undefined {
  return MOUNT_VARIANTS.find((m) => m.variantId === variantId);
}

/** Helper: get gear by ID. */
export function getMountGear(gearId: string): MountGear | undefined {
  return MOUNT_GEAR.find((g) => g.id === gearId);
}

/**
 * How fast a MOUNTED player moves, as a multiplier on the pedestrian speed.
 *
 * THE RULE THIS FUNCTION EXISTS FOR
 * ---------------------------------
 * Two runtimes must agree on exactly how fast a mounted player moves: the
 * server integrates the authoritative position, and the client predicts it
 * locally. When they compute it separately they compute it differently, and the
 * difference shows up as a rubber-band on every step the player takes while
 * mounted — the same failure the half-height bug was, one layer over.
 *
 * One function, one read of `MOUNT_VARIANTS[].baseSpeedMult`, called by both.
 * There is no gallop term here ON PURPOSE: the gallop multiplier lives behind an
 * input the server has no command for, so including it would predict a speed the
 * server never applies. Gallop joins this function when `mount_gallop` does.
 *
 * `null`/unknown → 1, which is "not mounted" — the same value the unmounted
 * path already returns, so a caller cannot forget to check.
 */
export function getMountedSpeedMultiplier(variantId: string | null | undefined): number {
  if (!variantId) return 1;
  const stats = getMountVariantStats(variantId as MountVariantId);
  const multiplier = stats?.baseSpeedMult ?? 1;
  // Finite and positive: a corrupt or hand-edited table must not produce a
  // player who moves at 0 (frozen) or at Infinity (rubber-bands through walls).
  return Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
}

/** Helper: get gear by slot and tier. */
export function getMountGearBySlotTier(slot: MountGearSlot, tier: 1 | 2 | 3): MountGear | undefined {
  return MOUNT_GEAR.find((g) => g.slot === slot && g.tier === tier);
}

/** All variant IDs for exhaustiveness checks. */
export const MOUNT_VARIANT_IDS: readonly MountVariantId[] = MOUNT_VARIANTS.map((m) => m.variantId);

/** All gear IDs. */
export const MOUNT_GEAR_IDS: readonly string[] = MOUNT_GEAR.map((g) => g.id);

/** Is this a valid mount variant ID? */
export function isMountVariantId(id: string): id is MountVariantId {
  return MOUNT_VARIANT_IDS.includes(id as MountVariantId);
}

/** Is this a valid mount gear ID? */
export function isMountGearId(id: string): boolean {
  return MOUNT_GEAR_IDS.includes(id);
}

/** Default starting mount for new players. */
export const DEFAULT_MOUNT_VARIANT: MountVariantId = 'frontier-strider';

/** Gallop speed multiplier on top of the mounted base speed. Held while the
 * gallop input is pressed and stamina lasts. Reads from the same table on
 * both sides so client prediction and server authority agree. */
export const GALLOP_SPEED_MULT = 1.5;