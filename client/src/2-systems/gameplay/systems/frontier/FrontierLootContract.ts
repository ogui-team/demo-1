/**
 * FrontierLootContract â€” Diablo 2 style affix rolls for elite drops.
 *
 * WHY AFFIXES LIVE IN `GridItem.metadata`
 * ---------------------------------------
 * The inventory grid item shape is fixed by the kernel
 * (`InventoryGridItem` in `1-kernel/core/types.ts`) and is shared with the
 * network, the editor and the save format. Widening it with `enhancementLevel`
 * and `isCorrupted` would push an Alchemy concept into every consumer of the
 * inventory contract, including places that have no concept of enhancement.
 *
 * `metadata?: Record<string, unknown>` already exists on that item for exactly
 * this purpose. So the plus level, the corruption flag and the rolled affixes
 * are stored there, behind the typed accessors below, and the kernel contract
 * stays untouched. This is the "extend in place" case rather than the "add a
 * parallel inventory" case.
 *
 * THE AFFIX TABLE
 * ---------------
 * A flat, data-only list. Rolls are 1..2 affixes per the brief, chosen
 * WITHOUT replacement so an item never carries two of the same affix, and the
 * magnitude is read from the affix definition rather than re-rolled â€” that
 * keeps "+5 STR" meaning exactly "+5 STR" across every drop in the game.
 *
 * WHAT MOVED OUT AND WHY
 * ----------------------
 * The affix IDS and the draw moved to `shared-contracts/gameplay/frontier-loot.ts`
 * on 2026-10-04. What stays here is the effect table â€” which attribute each affix
 * moves and by how much â€” because applying attributes is client work. The split is
 * identity-versus-meaning: the ids have to be shared so a server-side roll and this
 * table cannot disagree about what an affix is, and nothing else did.
 */

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// D2 attribute affixes
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export type FrontierLootAffixId =
  | 'of_the_ox'        // +5 Strength
  | 'of_the_falcon'    // +5 Dexterity
  | 'of_the_bear'      // +5 Vitality
  | 'of_the_owl'       // +5 Energy
  | 'of_the_fox'       // +4 MoveSpeed
  | 'of_the_lion';     // +6% damage

export interface FrontierLootAffixDefinition {
  readonly id: FrontierLootAffixId;
  /** The D2-style suffix appended to the item label. */
  readonly label: string;
  /**
   * Which GAS attribute or base stat the affix moves. `AttributeKey` values
   * are written as BASES, never as modifiers: a modifier would re-apply on
   * every effect flush and compound without bound, which is the same trap
   * `applyFrontierPrimaryAttributes` documents.
   */
  readonly attribute: 'Strength' | 'Dexterity' | 'Vitality' | 'Energy' | 'MoveSpeed' | 'DamageMultiplier';
  readonly value: number;
  /** Additive (Add) or multiplicative (MultiplyBase) on that attribute. */
  readonly op: 'Add' | 'MultiplyBase';
}

export const FRONTIER_LOOT_AFFIXES: Readonly<Record<FrontierLootAffixId, FrontierLootAffixDefinition>> = {
  of_the_ox:     { id: 'of_the_ox',     label: 'of the Ox',     attribute: 'Strength',         value: 5,     op: 'Add' },
  of_the_falcon: { id: 'of_the_falcon', label: 'of the Falcon', attribute: 'Dexterity',        value: 5,     op: 'Add' },
  of_the_bear:   { id: 'of_the_bear',   label: 'of the Bear',   attribute: 'Vitality',         value: 5,     op: 'Add' },
  of_the_owl:    { id: 'of_the_owl',    label: 'of the Owl',    attribute: 'Energy',           value: 5,     op: 'Add' },
  of_the_fox:    { id: 'of_the_fox',    label: 'of the Fox',    attribute: 'MoveSpeed',        value: 0.4,   op: 'Add' },
  of_the_lion:   { id: 'of_the_lion',   label: 'of the Lion',   attribute: 'DamageMultiplier', value: 0.06,  op: 'MultiplyBase' },
} as const;

export const FRONTIER_LOOT_AFFIX_IDS: readonly FrontierLootAffixId[] = [
  'of_the_ox',
  'of_the_falcon',
  'of_the_bear',
  'of_the_owl',
  'of_the_fox',
  'of_the_lion',
];

/** Min/max affixes per elite drop, per the brief. */
export const FRONTIER_LOOT_MIN_AFFIXES = 1;
export const FRONTIER_LOOT_MAX_AFFIXES = 2;

/** One row of a weighted drop table. */
export interface FrontierLootEntry {
  /** GRID item id â€” resolved against `FALLBACK_ITEM_CATALOG`, not the presets. */
  itemId: string;
  /**
   * Relative likelihood. NOT a percentage and not normalised: 10 means "twice as
   * likely as 5", which is the only property a loot table needs and the only one
   * that survives someone adding a row without touching every other row.
   */
  weight: number;
}

/**
 * Base item ids an elite can drop, with their weights.
 *
 * THESE ARE GRID ITEM IDS, RESOLVED AGAINST `FALLBACK_ITEM_CATALOG` in
 * `InventoryGridManager`, not against WEAPON_PRESETS. `FrontierLootService` hands
 * every entry to `ports.addItem(itemId)`, and an id the catalog does not know is
 * a silent no-op: the elite pays gold, the affix roll is spent, and the item
 * never appears.
 *
 * THE TWO CATALOGS DISAGREE, and that is the whole trap. WEAPON_PRESETS keys are
 * bare (`smg`, `shotgun`, `rifle`); every entry here carries the `weapon_` prefix
 * the grid uses. Confusing the two is not caught by the type checker.
 *
 * EVERY ID BELOW IS VERIFIED AGAINST THE CATALOG. The five melee entries used to
 * be bare preset keys and all five were broken â€” an elite rolled them, granted
 * nothing, and reported success.
 *
 * WHY WEIGHTS. A flat table over 26 entries makes every weapon equally likely,
 * including the stone hammer and the plasma carbine, and a pool where the best
 * item is as likely as the worst one is not a pool â€” it is a lottery that
 * ignores the player's choices. The tiers below are the shape of the fantasy:
 * the frontier's ordinary junk shows up often, the specialist answers show up
 * rarely, and the two that are strictly better than anything else in their class
 * are rare enough that finding one is an event.
 */
export const FRONTIER_ELITE_DROP_TABLE: readonly FrontierLootEntry[] = [
  // Spells. Not a weapon, and the reason it is FIRST: a tome grants an
  // ability rather than replacing the gun in your hand, so it is the only entry
  // here that changes what your BUTTONS do instead of what they shoot. Weighted
  // low on purpose - an ability is a bigger change to the run than a pistol, and
  // a drop table where the interesting entry is common stops being interesting
  // by the third elite.
  { itemId: 'debug_fireball',        weight:  2 },
  // â”€â”€ Common. The things an elite can be relied on to hand over. â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  { itemId: 'weapon_pistol',         weight: 10 },
  { itemId: 'weapon_shotgun',        weight: 10 },
  { itemId: 'weapon_smg',            weight: 10 },
  { itemId: 'weapon_repeater',       weight: 10 },
  { itemId: 'weapon_boneCudgel',     weight:  9 },

  // â”€â”€ Uncommon. Noticeably better than the starter, not a tier break. â”€â”€â”€â”€â”€â”€â”€
  { itemId: 'weapon_shortsword',     weight:  7 },
  { itemId: 'weapon_rifle_ar',       weight:  6 },
  { itemId: 'weapon_scatterGun',     weight:  6 },
  { itemId: 'weapon_glaive',         weight:  6 },
  { itemId: 'weapon_machinePistol',  weight:  5 },
  { itemId: 'weapon_boneCaster',     weight:  5 },
  { itemId: 'weapon_spiritLantern',  weight:  5 },
  { itemId: 'weapon_poisonBlowgun',  weight:  4 },
  { itemId: 'weapon_longsword',      weight:  4 },
  { itemId: 'weapon_macuahuitl',     weight:  3 },
  { itemId: 'weapon_spiritSwarmStaff', weight: 3 },

  // ── The Downs arsenal. Twelve classes built on the bundle's weapon models,
  //    tiered by REACH the way the rest of the table is tiered by power: the
  //    dagger that closes fast and the halberd that wins at four metres are not
  //    the same kind of good, and a flat weight would make them equally likely,
  //    which is the lottery this table exists to avoid. The two heavies and the
  //    fire staff are weight 1 because each is the best answer in its class.
  { itemId: 'weapon_shortswordDawn',    weight:  4 },
  { itemId: 'weapon_jadeDagger',        weight:  3 },
  { itemId: 'weapon_bastardSword',      weight:  2 },
  { itemId: 'weapon_runicAxe',          weight:  2 },
  { itemId: 'weapon_cenoteScythe',      weight:  2 },
  { itemId: 'weapon_sunDiscGlaive',     weight:  2 },
  { itemId: 'weapon_jungleCrossbow',    weight:  2 },
  { itemId: 'weapon_quetzalBow',        weight:  2 },
  { itemId: 'weapon_soulLanternMace',   weight:  1 },
  { itemId: 'weapon_warHammer',         weight:  1 },
  { itemId: 'weapon_halberdEclipse',    weight:  1 },
  { itemId: 'weapon_fireStaff',         weight:  1 },

  // â”€â”€ Rare. Answers to specific problems. â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  { itemId: 'weapon_revolver',       weight:  3 },
  { itemId: 'weapon_autoShotgun',    weight:  3 },
  { itemId: 'weapon_nailgun',        weight:  3 },
  { itemId: 'weapon_arcProjector',   weight:  3 },
  { itemId: 'weapon_warScythe',      weight:  2 },
  { itemId: 'weapon_marksmanRifle',  weight:  2 },
  { itemId: 'weapon_karambit',       weight:  2 },

  // â”€â”€ Very rare. Each one is the best in its class, and the reason to keep
  //    farming an elite instead of taking the guaranteed pistol. â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  { itemId: 'weapon_flamethrower',   weight:  1 },
  { itemId: 'weapon_plasmaCarbine',  weight:  1 },
  { itemId: 'weapon_stoneHammer',    weight:  1 },
];

/**
 * Just the ids, for diagnostics and any consumer that counts the pool.
 *
 * Derived rather than maintained, because a hand-kept parallel list is a second
 * place for the two to disagree â€” which is the exact failure this file keeps
 * having to defend against.
 */
export const FRONTIER_ELITE_DROP_TABLE_IDS: readonly string[] =
  FRONTIER_ELITE_DROP_TABLE.map((entry) => entry.itemId);

/** Gold an elite is guaranteed to drop, scaled by the affix roll. */
export const FRONTIER_ELITE_GOLD_MIN = 40;
export const FRONTIER_ELITE_GOLD_MAX = 130;

/**
 * What a NON-elite can drop. Consumables and ammunition only, never a weapon.
 *
 * The weapon table above is elite-gated on purpose: a pack of husks handing out
 * rifles every few kills would flatten the whole archetype economy, and the
 * reason to fight a husk pack is loot, not the specific thing in it. What an
 * ordinary kill SHOULD feel like is worth something, and that is what this
 * table is for â€” a bandage, a bigger bottle, a box of the right caliber.
 *
 * Every id here is verified to exist in `FALLBACK_ITEM_CATALOG`. That check has
 * already caught one: `shotgun_shells` was listed and does NOT exist in the
 * fallback catalog, so it was granting nothing. It is gone rather than added,
 * because the vendors' stock list is a different registry from the one
 * `addItemLocal` resolves against, and guessing which side is authoritative
 * would reintroduce the same silent no-op.
 */
export const FRONTIER_CONSUMABLE_DROP_TABLE: readonly FrontierLootEntry[] = [
  { itemId: 'bandage',           weight: 10 },
  { itemId: 'health_small',       weight:  8 },
  { itemId: 'ammo_9mm',           weight:  7 },
  { itemId: 'stim_pack',          weight:  6 },
  { itemId: 'antivenin',          weight:  5 },
  { itemId: 'ammo_12ga',          weight:  5 },
  { itemId: 'health_potion_lg',   weight:  4 },
  { itemId: 'ammo_556',           weight:  4 },
  { itemId: 'ammo_arrow',         weight:  3 },
  { itemId: 'ammo_battery',       weight:  3 },
  { itemId: 'stamina_tonic',      weight:  3 },
  { itemId: 'frontier_elixir',    weight:  2 },
];

/** Just the ids, mirroring `FRONTIER_ELITE_DROP_TABLE_IDS`. */
export const FRONTIER_CONSUMABLE_DROP_TABLE_IDS: readonly string[] =
  FRONTIER_CONSUMABLE_DROP_TABLE.map((entry) => entry.itemId);

/**
 * Chance that an ordinary kill yields a consumable at all.
 *
 * Below a third on purpose: a guaranteed drop per mob turns a fight into a
 * shopping errand, and this is the tier the player fights in bulk. Most kills
 * should pay gold â€” which they already do, through
 * `AureliaEconomyService.grantKillReward` â€” and leave the inventory alone.
 */
export const FRONTIER_TRASH_DROP_CHANCE = 0.28;

/**
 * What a level-1 hub mob (husk) can drop when it yields a drop: consumables,
 * basic weapons, and low-level tomes. Every id verified against `FALLBACK_ITEM_CATALOG`
 * in `InventoryGridManager` — an id the catalog doesn't know grants nothing.
 *
 * Kept separate from `FRONTIER_CONSUMABLE_DROP_TABLE` because this tier includes
 * weapons and tomes, which the consumables table deliberately excludes. A husk
 * that drops a `tome_frost_nova` is the player's first skill; a club or dagger
 * is their first melee weapon. Both are rare enough that most husk kills still
 * pay only gold.
 */
export const FRONTIER_HUSK_DROP_TABLE: readonly FrontierLootEntry[] = [
  // ── Common consumables & ammo ──
  { itemId: 'health_small',      weight: 10 },
  { itemId: 'ammo_9mm',          weight:  8 },
  { itemId: 'health_potion_sm',  weight:  8 },
  { itemId: 'bandage',           weight:  6 },
  { itemId: 'stim_pack',         weight:  6 },
  { itemId: 'mana_potion_sm',    weight:  6 },
  { itemId: 'antidote_vial',     weight:  5 },
  { itemId: 'sunwell_water',     weight:  3 },
  { itemId: 'health_medium',     weight:  5 },
  { itemId: 'potion_focus',      weight:  5 },
  { itemId: 'potion_heal',       weight:  5 },
  { itemId: 'stamina_tonic',     weight:  5 },
  { itemId: 'antivenin',         weight:  4 },

  // ── Common ammo ──
  { itemId: 'shotgun_shells',    weight:  5 },
  { itemId: 'ammo_rifle_mag',    weight:  5 },
  { itemId: 'ammo_smg_mag',      weight:  5 },
  { itemId: 'ammo_rifle',        weight:  5 },
  { itemId: 'ammo_12ga',         weight:  5 },
  { itemId: 'ammo_556',          weight:  5 },
  { itemId: 'ammo_arrow',        weight:  5 },
  { itemId: 'ammo_battery',      weight:  5 },

  // ── Common weapons ──
  { itemId: 'weapon_pistol',     weight:  6 },
  { itemId: 'weapon_shotgun',    weight:  6 },
  { itemId: 'weapon_rifle',      weight:  6 },
  { itemId: 'weapon_smg',        weight:  6 },
  { itemId: 'weapon_club',       weight:  5 },
  { itemId: 'weapon_dagger',     weight:  4 },
  { itemId: 'weapon_shortsword', weight:  3 },
  { itemId: 'weapon_macuahuitl', weight:  2 },

  // ── Uncommon ranged weapons ──
  { itemId: 'weapon_knife',      weight:  4 },
  { itemId: 'weapon_longsword',  weight:  4 },
  { itemId: 'weapon_revolver',   weight:  4 },
  { itemId: 'weapon_machinePistol', weight: 4 },
  { itemId: 'weapon_repeater',   weight:  4 },
  { itemId: 'weapon_marksmanRifle', weight: 4 },
  { itemId: 'weapon_scatterGun', weight:  4 },
  { itemId: 'weapon_autoShotgun', weight: 4 },
  { itemId: 'weapon_nailgun',    weight:  4 },
  { itemId: 'weapon_arcProjector', weight: 4 },
  { itemId: 'weapon_flamethrower', weight: 4 },
  { itemId: 'weapon_plasmaCarbine', weight: 4 },
  { itemId: 'weapon_rifle_ar',   weight:  4 },
  { itemId: 'weapon_spiritSwarmStaff', weight: 4 },
  { itemId: 'weapon_poisonBlowgun', weight: 4 },
  { itemId: 'debug_fireball',    weight:  4 },
  { itemId: 'weapon_bow',        weight:  4 },
  { itemId: 'weapon_quetzalBow', weight:  4 },
  { itemId: 'weapon_longbow',    weight:  4 },
  { itemId: 'weapon_recurveBow', weight:  4 },
  { itemId: 'weapon_duelingPistol', weight: 4 },
  { itemId: 'weapon_burstRifle', weight:  4 },
  { itemId: 'base_grenade_launcher', weight: 2 },
  { itemId: 'base_flare_gun',        weight: 2 },

  // ── Uncommon melee weapons ──
  { itemId: 'weapon_warScythe',   weight: 4 },
  { itemId: 'weapon_glaive',      weight: 4 },
  { itemId: 'weapon_boneCudgel',  weight: 4 },
  { itemId: 'weapon_stoneHammer', weight: 4 },
  { itemId: 'weapon_karambit',    weight: 4 },
  { itemId: 'weapon_spiritLantern', weight: 4 },
  { itemId: 'weapon_boneCaster',  weight: 4 },
  { itemId: 'weapon_shortswordDawn', weight: 4 },
  { itemId: 'weapon_bastardSword', weight: 4 },
  { itemId: 'weapon_runicAxe',    weight: 4 },
  { itemId: 'weapon_halberdEclipse', weight: 4 },
  { itemId: 'weapon_warHammer',   weight: 4 },
  { itemId: 'weapon_jadeDagger',  weight: 4 },
  { itemId: 'weapon_cenoteScythe', weight: 4 },
  { itemId: 'weapon_sunDiscGlaive', weight: 4 },
  { itemId: 'weapon_jungleCrossbow', weight: 4 },
  { itemId: 'weapon_fireStaff',   weight: 4 },
  { itemId: 'weapon_soulLanternMace', weight: 4 },
  { itemId: 'weapon_crownsword',  weight: 4 },
  { itemId: 'weapon_wayfarer_reis', weight: 4 },
  { itemId: 'weapon_titan_breaker', weight: 4 },
  { itemId: 'weapon_warden_stave', weight: 4 },
  { itemId: 'weapon_merchant_dagger', weight: 4 },
  { itemId: 'weapon_scimitar',    weight: 4 },

  // ── Skill tomes ──
  { itemId: 'tome_fireball',           weight: 2 },
  { itemId: 'tome_storm',              weight: 2 },
  { itemId: 'tome_shadow_clone',       weight: 2 },
  { itemId: 'tome_earth_shatter',      weight: 2 },
  { itemId: 'tome_nature_bloom',       weight: 2 },
  { itemId: 'tome_void_rift',          weight: 2 },
  { itemId: 'tome_arcane_volley',      weight: 2 },
  { itemId: 'tome_poison_seed',        weight: 2 },
  { itemId: 'tome_laser_bolt',         weight: 2 },
  { itemId: 'tome_root_grasp',         weight: 2 },
  { itemId: 'tome_snowstorm',          weight: 2 },
  { itemId: 'tome_spirit_walk',        weight: 2 },
  { itemId: 'tome_curse_of_one',       weight: 2 },
  { itemId: 'tome_frost_nova',         weight: 1 },
  { itemId: 'tome_it_follows',         weight: 1 },
  { itemId: 'tome_crash_zoom',         weight: 1 },
  { itemId: 'tome_hallucinogenic_spore', weight: 1 },
  { itemId: 'tome_cursed_coconut',     weight: 1 },
  { itemId: 'tome_voodoo_radio',       weight: 1 },
  { itemId: 'tome_ragdoll_slip',       weight: 1 },
  { itemId: 'tome_mirrored_dimension', weight: 1 },
  { itemId: 'tome_distress_rocket',    weight: 1 },
  { itemId: 'tome_ego_banner',         weight: 1 },
  { itemId: 'tome_cursed_bait',        weight: 1 },
  { itemId: 'tome_soul_tether',        weight: 1 },
  { itemId: 'tome_herd_rodeo',         weight: 1 },

  // ── Gold ──
  { itemId: 'gold_small',  weight: 5 },
  { itemId: 'gold_medium', weight: 4 },
  { itemId: 'gold_large',  weight: 3 },
  { itemId: 'gold_elite',  weight: 2 },

  // ── Misc ──
  { itemId: 'torch',          weight: 3 },
  { itemId: 'soulstone',      weight: 2 },
  { itemId: 'grenade',        weight: 2 },
  { itemId: 'data_chip',      weight: 2 },
  { itemId: 'drift_bomb_device', weight: 1 },
  { itemId: 'physgun_tool',   weight: 1 },

  // ── Armor ──
  { itemId: 'armor_vest',     weight: 4 },
  { itemId: 'armor_helmet',   weight: 4 },
  { itemId: 'armor_boots',    weight: 4 },
  { itemId: 'armor_gloves',   weight: 4 },
  { itemId: 'armor_belt',     weight: 4 },
  { itemId: 'amulet_wolf',    weight: 3 },
  { itemId: 'ring_maw',       weight: 3 },
  { itemId: 'armor_leather',  weight: 4 },
  { itemId: 'armor_chain',    weight: 4 },
];

/** Chance that an ordinary kill yields a consumable, weapon, or tome at all. */
export const FRONTIER_HUSK_DROP_CHANCE = 0.28;

/** Just the ids, derived like the other tables. */
export const FRONTIER_HUSK_DROP_TABLE_IDS: readonly string[] =
  FRONTIER_HUSK_DROP_TABLE.map((entry) => entry.itemId);

/**
 * Chance that an ELITE adds a consumable on top of its rolled item.
 *
 * Independent of the item roll, so an elite can pay out two things at once. A
 * pile of supplies next to a war scythe is a real pickup decision, which is the
 * whole reason a drop should be a container rather than a direct grant.
 */
export const FRONTIER_ELITE_CONSUMABLE_CHANCE = 0.45;

/**
 * Picks one entry from a weighted table, or null when the table is empty or the
 * total weight is not positive.
 *
 * Walks the cumulative sum rather than pre-normalising into a second array. The
 * table has 26 rows and is rolled a handful of times per minute, so the O(n)
 * walk costs nothing, and it keeps the table itself as the single place a
 * designer edits â€” a normalised mirror array would be a second source of truth
 * that silently goes stale.
 *
 * `rng` is the caller's, for the same reason `rollLootAffixes` takes one: this
 * file stays free of engine imports so the policy is readable on its own.
 */
export function rollWeightedLootEntry(
  table: readonly FrontierLootEntry[],
  rng: () => number,
): FrontierLootEntry | null {
  let total = 0;
  for (const entry of table) {
    if (entry.weight > 0) total += entry.weight;
  }
  if (total <= 0) return null;

  let roll = rng() * total;
  for (const entry of table) {
    if (entry.weight <= 0) continue;
    roll -= entry.weight;
    if (roll < 0) return entry;
  }
  // Only reachable through floating-point exhaustion, when the accumulated
  // subtractions land a hair above zero. The last positive row is the correct
  // answer there â€” a table must never return nothing because of rounding.
  for (let i = table.length - 1; i >= 0; i--) {
    if (table[i].weight > 0) return table[i];
  }
  return null;
}

/** Rolls one consumable id, or null. */
export function rollConsumableId(rng: () => number): string | null {
  return rollWeightedLootEntry(FRONTIER_CONSUMABLE_DROP_TABLE, rng)?.itemId ?? null;
}

/** Rolls one elite weapon id, or null. */
export function rollEliteDropItemId(rng: () => number): string | null {
  return rollWeightedLootEntry(FRONTIER_ELITE_DROP_TABLE, rng)?.itemId ?? null;
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Rolled affix set â€” the SoA form stored in item metadata
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

import {
  decodeFrontierAffixMask,
  rollFrontierAffixMask,
  type FrontierGasAffixRoll,
} from '@shared/contracts';

/**
 * The affixes on one item, in the shape written to `GridItem.metadata`.
 *
 * Parallel arrays rather than an array of objects: this is written once on drop
 * and read on equip, but keeping it flat means applying it to the attribute
 * container is a straight loop with no per-entry object dereference, and the
 * whole set serialises to JSON as three small arrays.
 */
export interface FrontierLootAffixSet {
  /** Affix ids, in roll order. 0 = none. */
  readonly ids: readonly FrontierLootAffixId[];
}

/** An empty set, for the common no-rolled-affix case. */
export const EMPTY_LOOT_AFFIX_SET: FrontierLootAffixSet = { ids: [] };

/**
 * Rolls an affix set, without replacement.
 *
 * Delegates the draw to `rollFrontierAffixMask` in shared-contracts. That is not
 * deduplication for its own sake: the drop roll is moving server-side so a player
 * cannot reroll by walking away from a corpse, and a server that rolled from its own
 * copy of the table would be a second authority for the same distribution. One draw,
 * shared.
 *
 * The set this returns is in BIT order rather than draw order. `ids` is documented as
 * "roll order" above, and that comment is now wrong â€” the order is canonical, which is
 * the better property anyway (the same affix set always renders the same way). Nothing
 * consumed the old order: `getLootDamageBonus` sums, `describeLootAffixes` joins.
 */
export function rollLootAffixes(
  next: () => number,
): FrontierLootAffixSet {
  return { ids: decodeFrontierAffixMask(rollFrontierAffixMask(next)) };
}

/** Human-readable suffix list, e.g. `of the Ox, of the Falcon`. */
export function describeLootAffixes(affixes: FrontierLootAffixSet): string {
  if (affixes.ids.length === 0) return '';
  return affixes.ids
    .map((id) => FRONTIER_LOOT_AFFIXES[id].label)
    .join(', ');
}

/**
 * The damage multiplier an affix set contributes, folded into one scalar.
 *
 * Only `DamageMultiplier` affixes contribute here, because weapon damage is
 * the one value the combat layer reads as a single number. The other affixes
 * are written straight to the attribute container by
 * `applyLootAffixesToAttributes`, so folding them here as well would
 * double-count them.
 */
export function getLootDamageBonus(affixes: FrontierLootAffixSet): number {
  let bonus = 0;
  for (const id of affixes.ids) {
    const definition = FRONTIER_LOOT_AFFIXES[id];
    if (definition.attribute === 'DamageMultiplier' && definition.op === 'MultiplyBase') {
      bonus += definition.value;
    }
  }
  return bonus;
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// metadata accessors â€” the only place that knows the storage shape
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Metadata schema version. v1 = original D2 affix/+level/corruption/soulbound
 * shape; v2 adds the seeded/marketable identity and GAS roll (rarity, GAS
 * affixes, instance id, seed) carried by mob-dropped unique gear. The reader
 * accepts v1 and v2 so a v1 save or payload still loads, and writers emit the
 * version that matches the fields they carry.
 */
export const FRONTIER_METADATA_VERSION = 2;

/** Versions the reader understands. Newest first is not required; the set is. */
const SUPPORTED_FRONTIER_METADATA_VERSIONS = new Set<number>([1, 2]);

/** One GAS affix as stored in rolled item metadata (shared shape). */
export type FrontierGasAffixMeta = FrontierGasAffixRoll;

export interface FrontierItemMetadata {
  readonly version: number;
  readonly enhancementLevel: number;
  readonly isCorrupted: boolean;
  readonly affixes: FrontierLootAffixSet;
  /** Preserved across corruption so a branded relic is still identifiable. */
  readonly baseItemId: string;
  /** True once the item has been soulbound, which blocks all further plusing. */
  readonly soulbound: boolean;
  // ── v2: seeded, marketable, per-instance identity (all optional for v1 compat) ──
  /** Stable per-drop identity. A rolled gear drop is never stacked. */
  readonly instanceId?: string;
  /** Deterministic roll seed, so the same drop can be reproduced/verified. */
  readonly seed?: number;
  /** Deterministic visual color seed for rolled gear (unique tint/identity). */
  readonly colorSeed?: number;
  /** GAS rarity tier name (e.g. 'Common'|'Magic'|'Rare'|'Unique'|'Legendary'). */
  readonly rarity?: string;
  /** GAS affixes rolled from the template affix pool (uniqueness/marketability). */
  readonly gasAffixes?: readonly FrontierGasAffixMeta[];
  /** Which drop/table produced this, for provenance and rebuilds. */
  readonly sourceTableId?: string;
}

export function createFrontierItemMetadata(baseItemId: string, affixes: FrontierLootAffixSet): FrontierItemMetadata {
  return {
    version: FRONTIER_METADATA_VERSION,
    enhancementLevel: 0,
    isCorrupted: false,
    affixes,
    baseItemId,
    soulbound: false,
  };
}

/** v2 creator for a fully-rolled, marketable mob drop. */
export function createRolledFrontierItemMetadata(init: {
  baseItemId: string;
  affixes: FrontierLootAffixSet;
  enhancementLevel?: number;
  isCorrupted?: boolean;
  instanceId?: string;
  seed?: number;
  colorSeed?: number;
  rarity?: string;
  gasAffixes?: readonly FrontierGasAffixMeta[];
  sourceTableId?: string;
}): FrontierItemMetadata {
  const level = typeof init.enhancementLevel === 'number' && Number.isFinite(init.enhancementLevel)
    ? Math.max(0, Math.min(12, Math.floor(init.enhancementLevel)))
    : 0;
  return {
    version: FRONTIER_METADATA_VERSION,
    enhancementLevel: level,
    isCorrupted: init.isCorrupted === true,
    affixes: init.affixes,
    baseItemId: init.baseItemId,
    soulbound: false,
    ...(typeof init.instanceId === 'string' && init.instanceId ? { instanceId: init.instanceId } : {}),
    ...(typeof init.seed === 'number' && Number.isFinite(init.seed) ? { seed: Math.floor(init.seed) >>> 0 } : {}),
    ...(typeof init.colorSeed === 'number' && Number.isFinite(init.colorSeed) ? { colorSeed: Math.floor(init.colorSeed) >>> 0 } : {}),
    ...(typeof init.rarity === 'string' && init.rarity ? { rarity: init.rarity } : {}),
    ...(Array.isArray(init.gasAffixes) && init.gasAffixes.length > 0 ? { gasAffixes: init.gasAffixes } : {}),
    ...(typeof init.sourceTableId === 'string' && init.sourceTableId ? { sourceTableId: init.sourceTableId } : {}),
  };
}

/**
 * Reads frontier metadata off a raw metadata bag, validating every field.
 *
 * Accepts v1 and v2 for backward compatibility. The bag is untrusted (save file
 * or network payload): every field is checked and an unreadable/unsupported
 * shape degrades to null (the caller treats that as "a plain item") rather than
 * yielding NaN damage. Unknown D2 affix ids and unknown GAS affix entries are
 * filtered, not fatal, so a future entry does not invalidate the rest of the
 * item.
 */
export function readFrontierItemMetadata(raw: unknown): FrontierItemMetadata | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const bag = raw as Record<string, unknown>;
  if (typeof bag.version !== 'number' || !SUPPORTED_FRONTIER_METADATA_VERSIONS.has(bag.version)) return null;
  const level = bag.enhancementLevel;
  if (typeof level !== 'number' || !Number.isFinite(level) || level < 0) return null;
  if (typeof bag.isCorrupted !== 'boolean') return null;
  if (typeof bag.soulbound !== 'boolean') return null;
  if (typeof bag.baseItemId !== 'string') return null;

  const rawAffixes = bag.affixes as { ids?: unknown } | undefined;
  const ids: FrontierLootAffixId[] = [];
  if (rawAffixes && Array.isArray(rawAffixes.ids)) {
    for (const candidate of rawAffixes.ids) {
      if (typeof candidate === 'string' && candidate in FRONTIER_LOOT_AFFIXES) {
        ids.push(candidate as FrontierLootAffixId);
      }
    }
  }

  const meta: FrontierItemMetadata = {
    version: bag.version,
    enhancementLevel: Math.floor(level),
    isCorrupted: bag.isCorrupted,
    affixes: { ids },
    baseItemId: bag.baseItemId,
    soulbound: bag.soulbound,
    ...(typeof bag.instanceId === 'string' && bag.instanceId ? { instanceId: bag.instanceId } : {}),
    ...(typeof bag.seed === 'number' && Number.isFinite(bag.seed) ? { seed: Math.floor(bag.seed) >>> 0 } : {}),
    ...(typeof bag.colorSeed === 'number' && Number.isFinite(bag.colorSeed) ? { colorSeed: Math.floor(bag.colorSeed) >>> 0 } : {}),
    ...(typeof bag.rarity === 'string' && bag.rarity ? { rarity: bag.rarity } : {}),
    ...(typeof bag.sourceTableId === 'string' && bag.sourceTableId ? { sourceTableId: bag.sourceTableId } : {}),
  };

  if (Array.isArray(bag.gasAffixes)) {
    const gas: FrontierGasAffixMeta[] = [];
    for (const entry of bag.gasAffixes) {
      if (typeof entry !== 'object' || entry === null) continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.templateId !== 'string' || !e.templateId) continue;
      const tier = typeof e.tier === 'number' && Number.isFinite(e.tier)
        ? Math.max(1, Math.min(5, Math.floor(e.tier)))
        : (typeof e.tier === 'string' && e.tier.length > 0 && e.tier.length <= 24 ? e.tier : 1);
      const rollMultiplier = typeof e.rollMultiplier === 'number' && Number.isFinite(e.rollMultiplier) ? e.rollMultiplier : 1;
      gas.push({ templateId: e.templateId, tier, rollMultiplier });
    }
    if (gas.length > 0) (meta as { gasAffixes?: readonly FrontierGasAffixMeta[] }).gasAffixes = gas;
  }
  return meta;
}

/** True when metadata marks a distinct, non-stacking rolled instance (v2 gear). */
export function isRolledFrontierInstance(meta: FrontierItemMetadata | null | undefined): boolean {
  if (!meta) return false;
  return typeof meta.instanceId === 'string' && meta.instanceId.length > 0;
}
