/**
 * Frontier grind items — the vocabulary of the persistent-world item economy.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The frontier already had three item vocabularies that could not see
 * each other: `equipment.ts` (slots and the coarse `ItemCategory`),
 * `frontier-loot.ts` (the six rolled affixes) and the two hand-kept
 * catalogs (server `itemCatalog.ts`, client `FALLBACK_ITEM_CATALOG`).
 * The grind economy — charms, enhancement materials, runes — needed a
 * home where BOTH sides read one list, because a charm that exists only
 * in the server catalog is a drop the client cannot render, and a charm
 * that exists only in the client catalog is a drop the server refuses
 * to credit. That is the fourteen-id failure `itemCatalog.ts` documents,
 * and this file is the vocabulary that keeps the new families out of it.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * EFFECTS. A charm's bonus is DATA here (kind + magnitude) and an
 * effect in the client's effect table, exactly as the six affixes are:
 * identity is shared so a server-side drop and the client's renderer
 * cannot disagree about WHAT a charm is, while which attribute it moves
 * stays client work. See the header of `frontier-loot.ts` for the same
 * split, made for the same reason.
 *
 * GEAR RARITY, TOO, IS NOT INVENTED HERE. Today a gear drop's rarity
 * is expressed by its affix roll (1–2 affixes, elite-gated). A
 * per-definition rarity axis for weapons and armour is the next step,
 * and adding one here without the roll that uses it would be a correct
 * answer to a question nobody asks yet.
 */

import { type EnemyVariantId } from './enemy-variants';
import { type FrontierLootAffixId } from './frontier-loot';
import { type ItemCategory } from './equipment';

// ─────────────────────────────────────────────────────────────────────────────
// Rarity
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The four rarity tiers a grind item can carry.
 *
 * Charms and materials are AUTHORED at a rarity; gear is not — see the
 * file header. A rarity on a charm is a statement about how often the
 * loot pool should hand it out, which is loot-table data, not an effect.
 */
export type FrontierRarityId = 'common' | 'uncommon' | 'rare' | 'unique';

// ─────────────────────────────────────────────────────────────────────────────
// Charm sizes and the charm area
// ─────────────────────────────────────────────────────────────────────────────

/** The three charm sizes, in the brief's vocabulary. */
export type FrontierCharmSizeId = 'small' | 'large' | 'grand';

/**
 * A footprint in inventory grid cells.
 *
 * `w` is columns, `h` is rows — the same axes `CatalogItem.gridW`
 * uses, so a charm renders at the size it occupies without a second
 * coordinate convention.
 */
export interface FrontierItemFootprint {
  readonly w: number;
  readonly h: number;
}

/**
 * The three charm footprints. Small 1×1, large 1×2, grand 1×3.
 *
 * APPEND ONLY. A charm definition names its size by id, so changing a
 * footprint here changes every charm of that size at once — which is the
 * point, and also why the sizes are data rather than per-charm numbers:
 * "a large charm is twice a small one" is one rule, not eight.
 */
export const FRONTIER_CHARM_SIZES: Readonly<Record<FrontierCharmSizeId, FrontierItemFootprint>> = {
  small: { w: 1, h: 1 },
  large: { w: 1, h: 2 },
  grand: { w: 1, h: 3 },
};

/**
 * The charm area: 4 columns × 5 rows, twenty fields.
 *
 * A bounded area rather than the main grid, because a charm that
 * competes with consumables for the same cells is either mandatory (no
 * decision) or crowded (no room for the potions a grind build carries).
 * The area is DATA so a future charm-inventory UI renders from the same
 * constant the placement rule reads — one number, not two.
 */
export const FRONTIER_CHARM_AREA: FrontierItemFootprint = { w: 4, h: 5 };

/**
 * The cell index of (x, y) in an area: row-major, `y * area.w + x`.
 *
 * The one arithmetic both the placement rule and a UI's click-picking
 * need. A consumer that invents its own indexing will disagree with
 * this one about which cell a click landed on.
 */
export function charmAreaCellIndex(x: number, y: number, area: FrontierItemFootprint): number {
  return y * area.w + x;
}

/**
 * Can a charm with `footprint` be placed at (x, y) in `area`?
 *
 * PURE and TOTAL: out-of-bounds is `false`, not a throw, because a
 * drag preview asks this question every frame with the cursor half
 * outside the area. `occupied` is a set of `charmAreaCellIndex` values.
 *
 * This is the whole placement rule — no rotation, no overlap merging,
 * no auto-sort. A charm that does not fit where you put it is a
 * placement the player should see refused, not one the system quietly
 * relocates.
 */
export function canPlaceCharmInArea(
  area: FrontierItemFootprint,
  footprint: FrontierItemFootprint,
  x: number,
  y: number,
  occupied: ReadonlySet<number>,
): boolean {
  if (x < 0 || y < 0) return false;
  if (x + footprint.w > area.w || y + footprint.h > area.h) return false;
  for (let dx = 0; dx < footprint.w; dx += 1) {
    for (let dy = 0; dy < footprint.h; dy += 1) {
      if (occupied.has(charmAreaCellIndex(x + dx, y + dy, area))) return false;
    }
  }
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Charms
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a charm does, as data.
 *
 * A CLOSED union on purpose: an open `{ stat: string; value: number }`
 * would let a typo'd stat name render as "does nothing" forever, which
 * is the black-hole classifier shape this project guards against. Each
 * kind names its own fields, so an unknown kind is unrepresentable and
 * a consumer's `switch` is exhaustiveness-checked.
 */
export type FrontierCharmBonus =
  /** +percent damage against one enemy family (the zone roster's variant ids). */
  | { readonly kind: 'damage_vs_family'; readonly family: EnemyVariantId; readonly percent: number }
  /** +percent experience from kills. */
  | { readonly kind: 'xp_gain'; readonly percent: number }
  /** +percent weapon stability / recoil control. */
  | { readonly kind: 'stability'; readonly percent: number }
  /** +percent fire resistance. */
  | { readonly kind: 'fire_resist'; readonly percent: number }
  /** +percent material yield from kills. */
  | { readonly kind: 'loot_quantity'; readonly percent: number }
  /** +percent damage while below `belowHealthPercent` of max health. */
  | { readonly kind: 'low_health_damage'; readonly belowHealthPercent: number; readonly percent: number }
  /** +percent critical chance. */
  | { readonly kind: 'crit_chance'; readonly percent: number }
  /**
   * Grants a fixed pair of equipment affixes — the grand charm's
   * build-defining roll, reusing the existing affix universe rather
   * than inventing a second one.
   */
  | { readonly kind: 'affix_pair'; readonly affixes: readonly [FrontierLootAffixId, FrontierLootAffixId] }
  /** +percent maximum health. */
  | { readonly kind: 'max_health'; readonly percent: number }
  /** +percent movement speed. */
  | { readonly kind: 'move_speed'; readonly percent: number }
  /** +percent movement speed while on an authored road. */
  | { readonly kind: 'move_speed_on_road'; readonly percent: number };

export interface FrontierCharmDefinition {
  /** Catalog id: `charm_` prefix, snake_case. */
  readonly id: string;
  readonly label: string;
  readonly size: FrontierCharmSizeId;
  readonly rarity: FrontierRarityId;
  readonly description: string;
  /**
   * What the charm costs its wearer, in one line. Rendered next to the
   * bonus — a charm with a downside and no visible downside is a trap
   * the player only finds by equipping it.
   */
  readonly tradeoff: string | null;
  readonly bonuses: readonly FrontierCharmBonus[];
}

/**
 * The authored charm roster.
 *
 * Charms are NAMED items with fixed bonuses — unique-style, not
 * rolled — because the grind loop the brief asks for is "find THIS
 * charm, the one that changes how you fight", not "find another
 * +2% charm". Rolling belongs to gear affixes, which already have
 * their own system.
 *
 * Each charm also has a HOME ZONE in `frontier-zone-loot.ts` — the
 * one district where it drops concentrated — which is what keeps an
 * old, low-level zone worth visiting at high level.
 */
export const FRONTIER_CHARM_DEFINITIONS: readonly FrontierCharmDefinition[] = [
  {
    id: 'charm_hunters_tooth',
    label: "Hunter's Tooth",
    size: 'small',
    rarity: 'common',
    description: '+20% damage against decay husks.',
    tradeoff: null,
    bonuses: [
      { kind: 'damage_vs_family', family: 'decay-husk', percent: 20 },
    ],
  },
  {
    id: 'charm_pilgrims_mark',
    label: "Pilgrim's Mark",
    size: 'small',
    rarity: 'common',
    description: '+10% experience from kills.',
    tradeoff: null,
    bonuses: [{ kind: 'xp_gain', percent: 10 }],
  },
  {
    id: 'charm_black_iron_fragment',
    label: 'Black-Iron Fragment',
    size: 'small',
    rarity: 'common',
    description: '+15% weapon stability and recoil control.',
    tradeoff: null,
    bonuses: [{ kind: 'stability', percent: 15 }],
  },
  {
    id: 'charm_ashen_heart',
    label: 'Ashen Heart',
    size: 'small',
    rarity: 'uncommon',
    description: '+20% fire resistance.',
    tradeoff: 'The heart is cold. -5% maximum health.',
    bonuses: [{ kind: 'fire_resist', percent: 20 }],
  },
  {
    id: 'charm_fortune_seal',
    label: 'Fortune Seal',
    size: 'large',
    rarity: 'rare',
    description: '+10% material yield from kills.',
    tradeoff: null,
    bonuses: [{ kind: 'loot_quantity', percent: 10 }],
  },
  {
    id: 'charm_martyrs_token',
    label: "Martyr's Token",
    size: 'large',
    rarity: 'rare',
    description: '+25% damage while below 35% maximum health.',
    tradeoff: 'It asks you to stay hurt.',
    bonuses: [
      { kind: 'low_health_damage', belowHealthPercent: 35, percent: 25 },
    ],
  },
  {
    id: 'charm_hollow_eye',
    label: 'Hollow Eye',
    size: 'large',
    rarity: 'rare',
    description: '+8% critical chance.',
    tradeoff: 'The eye sees too much. -10% maximum health.',
    bonuses: [{ kind: 'crit_chance', percent: 8 }],
  },
  {
    id: 'charm_ancient_sigil',
    label: 'Ancient Sigil',
    size: 'grand',
    rarity: 'unique',
    description: 'Grants the affixes of the Ox and of the Lion together.',
    tradeoff: 'None. That is why it is unique.',
    bonuses: [
      { kind: 'affix_pair', affixes: ['of_the_ox', 'of_the_lion'] },
    ],
  },
  {
    id: 'charm_crownspire_signet',
    label: "Crownspire Signet",
    size: 'grand',
    rarity: 'unique',
    description: 'The King\'s own seal. +10% damage against titans.',
    tradeoff: 'None. That is why it is unique.',
    bonuses: [
      { kind: 'damage_vs_family', family: 'jungle-titan', percent: 10 },
    ],
  },
  {
    id: 'charm_titan_bulwark',
    label: 'Titan Bulwark',
    size: 'large',
    rarity: 'rare',
    description: 'Forged from wicker and stone. +15% maximum health.',
    tradeoff: 'The stone weighs you down. -10% movement speed.',
    bonuses: [
      { kind: 'max_health', percent: 15 },
      { kind: 'move_speed', percent: -10 },
    ],
  },
  {
    id: 'charm_wayfarers_mark',
    label: "Wayfarer's Mark",
    size: 'small',
    rarity: 'uncommon',
    description: 'A traveler\'s token. +5% movement speed on roads.',
    tradeoff: null,
    bonuses: [
      { kind: 'move_speed_on_road', percent: 5 },
    ],
  },
];

/** Charm definitions by id — the lookup the classifier and the UI share. */
export const FRONTIER_CHARM_DEFINITIONS_BY_ID: ReadonlyMap<string, FrontierCharmDefinition> =
  new Map(FRONTIER_CHARM_DEFINITIONS.map((charm) => [charm.id, charm]));

/** Is this id one of the authored charms? */
export function isFrontierCharmItemId(id: string): boolean {
  return FRONTIER_CHARM_DEFINITIONS_BY_ID.has(id);
}

// ─────────────────────────────────────────────────────────────────────────────
// Enhancement materials
// ─────────────────────────────────────────────────────────────────────────────

export interface FrontierMaterialDefinition {
  /** Catalog id: `material_` prefix, snake_case. */
  readonly id: string;
  readonly label: string;
  readonly rarity: FrontierRarityId;
  /** Stack cap, mirrored into both catalogs — one number, two renders. */
  readonly maxStack: number;
  readonly description: string;
}

/**
 * The four enhancement materials.
 *
 * These are the smith's reagents: the standard consumable, the
 * corruption shield, the cleanse and the luck boost. The RULES that
 * consume them live in the server's `FrontierSmithRoll.ts` — a material
 * whose rule lived here would be a rule the client could edit, and a
 * client that can edit its own odds rolls better.
 */
export const FRONTIER_MATERIAL_DEFINITIONS: readonly FrontierMaterialDefinition[] = [
  {
    id: 'material_tempering_shard',
    label: 'Tempering Shard',
    rarity: 'common',
    maxStack: 20,
    description: 'The smith\'s standard reagent. Every enhancement attempt above +3 consumes one.',
  },
  {
    id: 'material_wardstone',
    label: 'Wardstone',
    rarity: 'rare',
    maxStack: 10,
    description: 'Protects ONE enhancement attempt from corruption. Consumed only when it blocks.',
  },
  {
    id: 'material_purification_seal',
    label: 'Purification Seal',
    rarity: 'rare',
    maxStack: 5,
    description: 'Cleanses a corrupted item back to usability. Rare, and never cheap.',
  },
  {
    id: 'material_catalyst',
    label: 'Catalyst',
    rarity: 'uncommon',
    maxStack: 10,
    description: 'Raises one enhancement attempt\'s success chance by 15%. Consumed on the attempt.',
  },
  {
    id: 'material_soulstone',
    label: 'Soulstone',
    rarity: 'unique',
    maxStack: 5,
    description: 'A guaranteed +1. Fused from a Tempering Shard and a Wardstone at a soulstone station.',
  },
  {
    id: 'material_titan_heart',
    label: 'Titan Heart',
    rarity: 'unique',
    maxStack: 3,
    description: 'The still-warm core of a jungle titan. The smith says it pulses like a second sun.',
  },
];

/** Material definitions by id. */
export const FRONTIER_MATERIAL_DEFINITIONS_BY_ID: ReadonlyMap<string, FrontierMaterialDefinition> =
  new Map(FRONTIER_MATERIAL_DEFINITIONS.map((material) => [material.id, material]));

/** Is this id one of the four enhancement materials? */
export function isFrontierMaterialItemId(id: string): boolean {
  return FRONTIER_MATERIAL_DEFINITIONS_BY_ID.has(id);
}

// ─────────────────────────────────────────────────────────────────────────────
// Runes
// ─────────────────────────────────────────────────────────────────────────────

export interface FrontierRuneDefinition {
  /** Catalog id: `rune_` prefix, snake_case. */
  readonly id: string;
  readonly label: string;
  readonly rarity: FrontierRarityId;
  readonly maxStack: number;
  /**
   * The modifier the rune sockets onto gear, as a modifier NAME.
   *
   * There is no socket system yet, so this is the structure the
   * socketing rules will read — declared now so a rune dropped today
   * already says what it is, rather than becoming meaningful in a later
   * build with no memory of its own definition.
   */
  readonly modifies: string;
  readonly description: string;
}

/**
 * The authored rune roster.
 *
 * Runes are the build-variety axis: they let a player change WHAT A
 * WEAPON DOES without a new weapon class per build. The socket rules
 * (which items take which runes, what a socket costs) are the next
 * step; the vocabulary is here so those rules have something to read.
 */
export const FRONTIER_RUNE_DEFINITIONS: readonly FrontierRuneDefinition[] = [
  {
    id: 'rune_elemental',
    label: 'Elemental Rune',
    rarity: 'uncommon',
    maxStack: 5,
    modifies: 'elemental_damage',
    description: 'Sockets elemental damage onto a weapon.',
  },
  {
    id: 'rune_recoil',
    label: 'Recoil Mod',
    rarity: 'common',
    maxStack: 5,
    modifies: 'stability',
    description: 'Sockets recoil control onto a weapon.',
  },
  {
    id: 'rune_lifesteal',
    label: 'Lifesteal Inscription',
    rarity: 'rare',
    maxStack: 5,
    modifies: 'lifesteal',
    description: 'Sockets lifesteal onto a weapon.',
  },
  {
    id: 'rune_titan_strength',
    label: 'Titan Strength',
    rarity: 'rare',
    maxStack: 3,
    modifies: 'melee_damage',
    description: 'Sockets crushing melee damage onto a weapon. Made from a Titan Heart shard.',
  },
];

/** Rune definitions by id. */
export const FRONTIER_RUNE_DEFINITIONS_BY_ID: ReadonlyMap<string, FrontierRuneDefinition> =
  new Map(FRONTIER_RUNE_DEFINITIONS.map((rune) => [rune.id, rune]));

/** Is this id one of the authored runes? */
export function isFrontierRuneItemId(id: string): boolean {
  return FRONTIER_RUNE_DEFINITIONS_BY_ID.has(id);
}

// ─────────────────────────────────────────────────────────────────────────────
// The classifier
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The grind families: the categories this module adds meaning to.
 *
 * `consumable`, `ammo` and `key` are deliberately absent — those are
 * the catalog's own `type` field's business, and a classifier that
 * guessed them from ids would be a second, worse copy of the catalog.
 */
export type FrontierItemFamily = Extract<ItemCategory, 'weapon' | 'armor' | 'charm' | 'rune' | 'material'>;

/**
 * Which grind family an item id belongs to.
 *
 * TOTAL and never throwing: an id that matches no convention is
 * `'misc'`, which is the catalog's own bucket for "none of the above"
 * (`gold_small`, `rune_shard` and friends are all `misc` today), so
 * the answer is never a lie — it is the same answer the catalog would
 * give.
 *
 * The three new families are resolved by REGISTRY MEMBERSHIP, not
 * prefix, because their ids are authored constants — an exact lookup
 * cannot be fooled, and it cannot drift from the definitions. The two
 * gear families keep the PREFIX convention `isFrontierAffixableItem`
 * already owns, so the two classifiers cannot disagree about what
 * carries affixes: whatever this calls a weapon or an armour is
 * affixable, and whatever it calls anything else is not.
 */
export function classifyFrontierItem(itemId: string): FrontierItemFamily | 'misc' {
  // Hostile input first: the classifier runs on save-file and
  // wire data, and `null.startsWith` is a crash, not an answer.
  if (typeof itemId !== 'string') return 'misc';
  if (FRONTIER_CHARM_DEFINITIONS_BY_ID.has(itemId)) return 'charm';
  if (FRONTIER_RUNE_DEFINITIONS_BY_ID.has(itemId)) return 'rune';
  if (FRONTIER_MATERIAL_DEFINITIONS_BY_ID.has(itemId)) return 'material';
  if (itemId.startsWith('weapon_')) return 'weapon';
  if (itemId.startsWith('armor_')) return 'armor';
  return 'misc';
}

/**
 * The footprint a grind item occupies in the main grid.
 *
 * Charms occupy their charm size; everything else is the catalog's own
 * `gridW`/`gridH`, which this module does not duplicate — the caller
 * has the catalog entry. Returns null for ids this module does not
 * know, rather than guessing a size: a wrong size is a charm that
 * renders overlapping its neighbours.
 */
export function frontierItemFootprint(itemId: string): FrontierItemFootprint | null {
  const charm = FRONTIER_CHARM_DEFINITIONS_BY_ID.get(itemId);
  if (charm) return FRONTIER_CHARM_SIZES[charm.size];
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Consumables
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A consumable item — health potions, mana potions, scrolls, food, and the
 * like. Effects live in the client's effect table and the server's consume
 * handler; this file owns ONLY the identity, so client and server agree on
 * what exists.
 */
export interface FrontierConsumableDefinition {
  readonly id: string;
  readonly label: string;
  readonly rarity: 'common' | 'uncommon' | 'rare';
  readonly maxStack: number;
  /** Seconds of cooldown before another consumable can be used. */
  readonly cooldownSeconds: number;
  /** Description shown in the item tooltip. */
  readonly description: string;
}

/** All authored consumables. */
export const FRONTIER_CONSUMABLE_DEFINITIONS: readonly FrontierConsumableDefinition[] = [
  {
    id: 'consumable_health_potion_small',
    label: 'Minor Health Potion',
    rarity: 'common',
    maxStack: 10,
    cooldownSeconds: 5,
    description: 'Restores 60 HP over 3 seconds. Bitter, but effective.',
  },
  {
    id: 'consumable_health_potion',
    label: 'Health Potion',
    rarity: 'uncommon',
    maxStack: 8,
    cooldownSeconds: 5,
    description: 'Restores 150 HP over 5 seconds. The adventurer\'s staple.',
  },
  {
    id: 'consumable_health_potion_large',
    label: 'Greater Health Potion',
    rarity: 'rare',
    maxStack: 5,
    cooldownSeconds: 5,
    description: 'Restores 350 HP over 8 seconds. Brewed from sunwell dew.',
  },
  {
    id: 'consumable_mana_potion_small',
    label: 'Minor Mana Potion',
    rarity: 'common',
    maxStack: 10,
    cooldownSeconds: 5,
    description: 'Restores 40 Mana over 3 seconds. Tastes of ozone.',
  },
  {
    id: 'consumable_mana_potion',
    label: 'Mana Potion',
    rarity: 'uncommon',
    maxStack: 8,
    cooldownSeconds: 5,
    description: 'Restores 100 Mana over 5 seconds. Essential for casters.',
  },
  {
    id: 'consumable_antidote',
    label: 'Antidote',
    rarity: 'uncommon',
    maxStack: 5,
    cooldownSeconds: 0,
    description: 'Clears poison and blight afflictions. Smells of mint and regret.',
  },
  {
    id: 'consumable_scroll_recall',
    label: 'Scroll of Recall',
    rarity: 'rare',
    maxStack: 3,
    cooldownSeconds: 10,
    description: 'Teleports the bearer to their bound hearthstone. Single use.',
  },
  {
    id: 'consumable_ration',
    label: 'Travel Ration',
    rarity: 'common',
    maxStack: 20,
    cooldownSeconds: 10,
    description: 'Dried meat and hard bread. Restores 20 HP over 10 seconds.',
  },
];

/** Consumable definitions by id. */
export const FRONTIER_CONSUMABLE_DEFINITIONS_BY_ID: ReadonlyMap<string, FrontierConsumableDefinition> =
  new Map(FRONTIER_CONSUMABLE_DEFINITIONS.map((item) => [item.id, item]));

/** Is this id one of the consumables? */
export function isFrontierConsumableItemId(id: string): boolean {
  return FRONTIER_CONSUMABLE_DEFINITIONS_BY_ID.has(id);
}

/** Consumable items should also classify as consumable (extend the family if needed). */
export function classifyFrontierConsumable(itemId: string): 'consumable' | 'misc' {
  return FRONTIER_CONSUMABLE_DEFINITIONS_BY_ID.has(itemId) ? 'consumable' : 'misc';
}
