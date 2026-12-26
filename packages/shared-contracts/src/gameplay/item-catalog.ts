/**
 * Item Catalog
 *
 * Single source of truth for every item that can appear in the grid inventory.
 * gridW / gridH are in inventory grid cells (1 cell = 44 × 44 px on the client).
 * color is a CSS colour string used as the icon background.
 * symbol is the short text shown inside the icon.
 *
 * NOT the authority on where a piece of gear goes — that is
 * `EquipmentKind`/`EquipmentSlot` in `@shared/contracts`, and `equipment` below
 * only says this item is that KIND of gear. The client mirrors this file in
 * `FALLBACK_ITEM_CATALOG`, and the two are kept in step by
 * `FrontierLootCatalogSuite` rather than by hand.
 */

import type { EquipmentKind, ItemCategory } from './equipment';
import { MARATHON_CATALOG_ENTRIES } from './tome-marathon';

/**
 * Re-exported so existing importers of `itemCatalog` keep working while the
 * definition lives with the equipment contract both sides need.
 */
export type { ItemCategory };


export interface CatalogItem {
  id:          string;
  label:       string;
  type:        ItemCategory;
  gridW:       number;       // columns in grid
  gridH:       number;       // rows in grid
  maxStack:    number;
  description: string;
  stats?:      Record<string, number>;
  /** CSS background colour for the icon */
  color:       string;
  /** Short text / symbol drawn on the icon */
  symbol:      string;
  /**
   * Present iff this item is wearable. Absent is the normal case, not zero —
   * a `null` here would be a third spelling of "no" alongside undefined and
   * missing, and only one of them survives a JSON round trip predictably.
   */
  equipment?:  EquipmentKind;
}

export const ITEM_CATALOG: CatalogItem[] = [
  // ── Consumables ──────────────────────────────────────────────────────────
  {
    id: 'health_potion_sm', label: 'Health Potion', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 3,
    description: 'Restores 25 HP.', stats: { heal: 25 },
    color: '#2e0808', symbol: 'HP',
  },
  {
    id: 'health_potion_lg', label: 'Full Heal Vial', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 2,
    description: 'Restores 60 HP.', stats: { heal: 60 },
    color: '#4a0c0c', symbol: 'H+',
  },
  {
    id: 'stim_pack', label: 'Stim Pack', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 4,
    description: 'Instantly restores 10 HP.', stats: { heal: 10 },
    color: '#3a1020', symbol: 'STM',
  },
  {
    id: 'mana_potion_sm', label: 'Mana Potion', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 3,
    description: 'Restores 30 MP.', stats: { mana: 30 },
    color: '#082e2e', symbol: 'MP',
  },
  {
    id: 'antidote_vial', label: 'Antidote Vial', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 2,
    description: 'Cures poison and disease.', stats: { cleanse: 1 },
    color: '#1e3a1e', symbol: 'AD',
  },
  {
    id: 'sunwell_water', label: "Sunwell Water", type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'A sip from the Sunwell. +10% max HP for 5 minutes.', stats: { hp_pct: 10 },
    color: '#06b6d4', symbol: 'SW',
  },

  // E25: the drowned-boat easter egg rewards this; it was referenced by the egg
  // but missing from the catalog, which would have paid out an item the client
  // could not render/resolve.
  {
    id: 'tide_toast', label: 'Tide Toast', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'A toasted catch from the deep. Restores a little health and flavor.',
    stats: { hp: 25 },
    color: '#2563eb', symbol: 'TT',
  },

  // ── Weapons ──────────────────────────────────────────────────────────────
  // `equipment: 'weapon'` on every one of these, for the same reason the armor
  // block below carries `equipment`: `InventoryManager.toggleEquip` reads that
  // field and nothing else to decide whether an item is wearable. Without it,
  // `toggleEquip(playerId, pistolId, 'weapon')` answered
  // "weapon_pistol is not equipment" and NO weapon in the game could ever be
  // unequipped or swapped — while `makeDefaultInventory` was equipping a pistol
  // by writing `equipment.weapon` directly, so the catalog and the code that
  // reads it disagreed about the same object.
  {
    id: 'weapon_pistol', label: 'Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: '9 mm sidearm. Accurate at medium range.',
    stats: { damage: 20, range: 30, rateOfFire: 3 },
    color: '#101828', symbol: 'PST',
  },
  {
    id: 'weapon_shotgun', label: 'Shotgun', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Pump-action scatter gun. Devastating at close range.',
    stats: { damage: 60, range: 10, rateOfFire: 1 },
    color: '#1a1a28', symbol: 'SHG',
  },
  {
    id: 'weapon_rifle', label: 'Assault Rifle', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Full-auto rifle. Reliable across distances.',
    stats: { damage: 35, range: 60, rateOfFire: 8 },
    color: '#0c1820', symbol: 'RFL',
  },
  {
    id: 'weapon_rifle_ar', label: 'Assault Rifle', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Drift Bomb attacker rifle loadout.',
    stats: { damage: 35, range: 60, rateOfFire: 8 },
    color: '#0c1820', symbol: 'RFL',
  },
  {
    id: 'weapon_knife', label: 'Combat Knife', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Silent melee. One-hit kill from behind.',
    stats: { damage: 45, range: 1, rateOfFire: 2 },
    color: '#101a1a', symbol: 'KNF',
  },
  {
    id: 'weapon_dagger', label: 'Iron Dagger', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Short, sharp, and honest.',
    stats: { damage: 28, range: 1.5, rateOfFire: 2 },
    color: '#2a3038', symbol: 'DGR',
  },
  {
    id: 'weapon_club', label: 'Oak Club', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A heavy lump of wood. Hits like one.',
    stats: { damage: 34, range: 1.8, rateOfFire: 1.5 },
    color: '#5d4037', symbol: 'CLB',
  },
  {
    id: 'weapon_smg', label: 'SMG', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Compact submachine gun. High rate of fire.',
    stats: { damage: 22, range: 25, rateOfFire: 12 },
    color: '#181828', symbol: 'SMG',
  },

  // ── Frontier archetype kit ────────────────────────────────────────────────
  //
  // The five class start items, mirrored from the client's
  // `FALLBACK_ITEM_CATALOG` (grid sizes and colours match; ids and labels are
  // the contract).
  //
  // They were MISSING here, and that is one half of why every class spawned
  // with pistol + knife: `makeDefaultInventory` builds the starter grid from
  // THIS catalog, and `giveItem`/`giveInstance` refuse an id it does not
  // resolve. An Arcanist's `spiritSwarmStaff` was therefore ungrantable
  // server-side — the client knew the item, the server did not, and the kit the
  // character sheet promised never reached the bag. The client already had all
  // five rows (see `FrontierLootCatalogSuite`'s ids-in-both rule); this is the
  // server catching up, which is the same direction the `frontier_elixir` fix
  // took.
  {
    id: 'weapon_spiritSwarmStaff', label: 'Spirit-Swarm Staff', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'Hex staff that releases spiteful swarms through the canopy.',
    stats: { damage: 28, range: 16, rateOfFire: 2 },
    color: '#162212', symbol: 'SWS',
  },
  {
    id: 'weapon_shortsword', label: 'Frontier Shortsword', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'Balanced one-handed blade. Reliable in close quarters.',
    stats: { damage: 40, range: 3, rateOfFire: 2 },
    color: '#2a3038', symbol: 'SWD',
  },
  {
    id: 'weapon_macuahuitl', label: 'Macuahuitl', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'Volcanic-edged ritual blade for brutal close combat.',
    stats: { damage: 55, range: 3, rateOfFire: 1 },
    color: '#24120d', symbol: 'MAC',
  },
  {
    id: 'weapon_poisonBlowgun', label: 'Poison Blowgun', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'Silent toxin launcher favored by the jungle stalkers.',
    stats: { damage: 18, range: 18, rateOfFire: 1 },
    color: '#102016', symbol: 'PBG',
  },
  {
    id: 'torch', label: 'Wisp Torch', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A warm hand-held flame that lights the surrounding darkness.',
    color: '#6b3512', symbol: 'TOR',
  },

  // ── Skill Tomes ─────────────────────────────────────────────────────────────
  // Tomes are findable books that grant the right to cast a specific skill.
  // A player holding a tome in equipment may cast the skill, regardless of class.
  // Tomes are NOT equipment in the wearable sense — they simply live in the
  // player's inventory/equipment array when carried.
  {
    id: 'tome_fireball', label: 'Tome of Fireball', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A scorched leather book. Grants the right to cast Fireball.',
    stats: {},
    color: '#4a1a1a', symbol: 'FB',
  },
  {
    id: 'tome_necromancy', label: 'Tome of Necromancy', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A gravebound book. Grants the right to cast Necromancer.',
    stats: {},
    color: '#2e1a47', symbol: 'NC',
  },
  {
    id: 'tome_storm', label: 'Tome of Storm', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pages humming with static. Grants the right to cast Storm.',
    stats: {},
    color: '#1a2a4a', symbol: 'ST',
  },
  {
    id: 'tome_shadow_clone', label: 'Tome of Shadow Clone', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Ink-black pages that seem to move. Grants the right to cast Shadow Clone.',
    stats: {},
    color: '#1a1a2a', symbol: 'SC',
  },
  {
    id: 'tome_earth_shatter', label: 'Tome of Earth Shatter', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Stone dust pressed into parchment. Grants the right to cast Earth Shatter.',
    stats: {},
    color: '#2a2a1a', symbol: 'ES',
  },
  {
    id: 'tome_nature_bloom', label: 'Tome of Nature Bloom', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pressed petals between vellum. Grants the right to cast Nature Bloom.',
    stats: {},
    color: '#1a4a1a', symbol: 'NB',
  },
  {
    id: 'tome_void_rift', label: 'Tome of Void Rift', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pages that eat the light around them. Grants the right to cast Void Rift.',
    stats: {},
    color: '#2a0a2a', symbol: 'VR',
  },
  {
    id: 'tome_arcane_volley', label: 'Tome of Arcane Volley', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A treatise bound in starlight. Grants the right to cast Arcane Volley.',
    stats: {},
    color: '#1a1a4a', symbol: 'AV',
  },
  {
    id: 'tome_poison_seed', label: 'Tome of Poison Seed', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A seed pressed between parchment. Grants the right to cast Poison Seed.',
    stats: {},
    color: '#1a3a1a', symbol: 'PS',
  },
  {
    id: 'tome_ice_lance', label: 'Tome of Ice Lance', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A lance of ice frozen into the binding. Grants the right to cast Ice Lance.',
    stats: {},
    color: '#1a3a4a', symbol: 'IL',
  },
  {
    id: 'tome_holy', label: 'Tome of Holy', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Gilded pages that hum with light. Grants the right to cast Holy.',
    stats: {},
    color: '#3a3a1a', symbol: 'HO',
  },
  {
    id: 'tome_laser_bolt', label: 'Tome of Laser Bolt', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A prism-bound treatise. Grants the right to cast Laser Bolt.',
    stats: {},
    color: '#3a1a4a', symbol: 'LB',
  },
  {
    id: 'tome_root_grasp', label: 'Tome of Root Grasp', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Roots woven into vellum. Grants the right to cast Root Grasp.',
    stats: {},
    color: '#2a3a1a', symbol: 'RG',
  },
  {
    id: 'tome_snowstorm', label: 'Tome of Snowstorm', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Frost-rimed pages. Grants the right to cast Snowstorm.',
    stats: {},
    color: '#1a3a4a', symbol: 'SS',
  },
  {
    id: 'tome_spirit_walk', label: 'Tome of Spirit Walk', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Translucent vellum that fades at the edges. Grants the right to cast Spirit Walk.',
    stats: {},
    color: '#3a1a3a', symbol: 'SW',
  },
  {
    id: 'tome_curse_of_one', label: 'Tome of Curse of One', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A single page written in blood. Grants the right to cast Curse of One.',
    stats: {},
    color: '#4a0a0a', symbol: 'CO',
  },
  {
    id: 'tome_frost_nova', label: 'Tome of Frost Nova', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Ice-rimed vellum that crackles when touched. Grants the right to cast Frost Nova.',
    stats: {},
    color: '#1a3a4a', symbol: 'FN',
  },
  {
    id: 'tome_arcane_advanced', label: 'Tome of Arcane Advanced', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Arcane Advanced.',
    stats: {},
    color: '#2a1a47', symbol: 'SH',
  },
  {
    id: 'tome_poison', label: 'Tome of Poison', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Poison.',
    stats: {},
    color: '#2a1a47', symbol: 'SN',
  },
  {
    id: 'tome_ice_golem', label: 'Tome of Ice Golem', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Ice Golem.',
    stats: {},
    color: '#2a1a47', symbol: 'SW',
  },
  {
    id: 'tome_fire_imp', label: 'Tome of Fire Imp', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Fire Imp.',
    stats: {},
    color: '#2a1a47', symbol: 'CO',
  },
  {
    id: 'tome_arcane_archer', label: 'Tome of Arcane Archer', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Arcane Archer.',
    stats: {},
    color: '#2a1a47', symbol: 'IL',
  },
  {
    id: 'tome_berserker', label: 'Tome of Berserker', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Berserker.',
    stats: {},
    color: '#2a1a47', symbol: 'VG',
  },
  {
    id: 'tome_blood_mage', label: 'Tome of Blood Mage', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Blood Mage.',
    stats: {},
    color: '#2a1a47', symbol: 'LA',
  },
  {
    id: 'tome_druid', label: 'Tome of Druid', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Druid.',
    stats: {},
    color: '#2a1a47', symbol: 'LB',
  },
  {
    id: 'tome_illusionist', label: 'Tome of Illusionist', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Illusionist.',
    stats: {},
    color: '#2a1a47', symbol: 'IG',
  },
  {
    id: 'tome_necromancer', label: 'Tome of Necromancer', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Necromancer.',
    stats: {},
    color: '#2a1a47', symbol: 'FI',
  },
  {
    id: 'tome_paladin', label: 'Tome of Paladin', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Paladin.',
    stats: {},
    color: '#2a1a47', symbol: 'AA',
  },
  {
    id: 'tome_storm_loop', label: 'Tome of Storm Loop', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Storm Loop.',
    stats: {},
    color: '#2a1a47', symbol: 'BE',
  },
  {
    id: 'tome_technomancer', label: 'Tome of Technomancer', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Grants the right to cast Technomancer.',
    stats: {},
    color: '#2a1a47', symbol: 'BM',
  },

  // ── Soulstone ───────────────────────────────────────────────────────────────
  // Currency item used to enhance tomes. One soulstone = one enhancement level.
  {
    id: 'soulstone', label: 'Soulstone', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 99,
    description: 'A pulsing crystal shard. Used to enhance skill tomes.',
    stats: {},
    color: '#8800ff', symbol: 'SS',
  },
  // ── Armor ─────────────────────────────────────────────────────────────────
  // `equipment` is what separates these from the coarse `type: 'armor'` the rest
  // of the catalog still uses. Two pieces share that type and occupy different
  // slots, which is exactly why the slot cannot be derived from `type`.
  {
    id: 'armor_vest', label: 'Kevlar Vest', type: 'armor', equipment: 'armor',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Ballistic vest. +50 armor points.',
    stats: { armor: 50 },
    color: '#0c0c1e', symbol: 'VES',
  },
  {
    id: 'armor_helmet', label: 'Helmet', type: 'armor', equipment: 'helm',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Ballistic helmet. +20 armor points.',
    stats: { armor: 20 },
    color: '#0c0c1e', symbol: 'HLM',
  },
  {
    id: 'armor_boots', label: 'Iron Greaves', type: 'armor', equipment: 'boots',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Plated boots. +14 armor, +8% move speed.',
    stats: { armor: 14, moveSpeed: 8 },
    color: '#14101c', symbol: 'BOT',
  },
  {
    id: 'armor_gloves', label: 'Smithing Gauntlets', type: 'armor', equipment: 'gloves',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Heavy leather. +12 armor, +6 strength.',
    stats: { armor: 12, strength: 6 },
    color: '#1c1408', symbol: 'GLV',
  },
  {
    id: 'armor_belt', label: 'Girdle of the Watch', type: 'armor', equipment: 'belt',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'A reinforced girdle. +10 armor, +10 vitality.',
    stats: { armor: 10, vitality: 10 },
    color: '#181008', symbol: 'BLT',
  },
  {
    id: 'amulet_wolf', label: 'Wolf-Amulet', type: 'armor', equipment: 'amulet',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'A cold wolf carved in bone. +9 strength, +9 dexterity.',
    stats: { strength: 9, dexterity: 9 },
    color: '#1a1a10', symbol: 'WLF',
  },
  {
    id: 'ring_maw', label: 'Ring of the Maw', type: 'armor', equipment: 'ring',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'A plain iron band. +7 strength, +7 dexterity.',
    stats: { strength: 7, dexterity: 7 },
    color: '#20180c', symbol: 'RNG',
  },

  // ── Ammo ──────────────────────────────────────────────────────────────────
  {
    id: 'ammo_9mm', label: '9mm Rounds', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 4,
    description: '15-round box of 9 mm pistol ammo.',
    stats: { rounds: 15 },
    color: '#1e180a', symbol: '9MM',
  },
  {
    id: 'ammo_shells', label: 'Shotgun Shells', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: '8-shell box of 12-gauge buckshot.',
    stats: { rounds: 8 },
    color: '#1e1408', symbol: 'SHL',
  },
  {
    id: 'ammo_rifle_mag', label: 'Rifle Magazine', type: 'ammo',
    gridW: 1, gridH: 2, maxStack: 4,
    description: '30-round magazine, 5.56 mm.',
    stats: { rounds: 30 },
    color: '#141e10', symbol: 'MAG',
  },
  {
    id: 'ammo_smg_mag', label: 'SMG Magazine', type: 'ammo',
    gridW: 1, gridH: 2, maxStack: 4,
    description: '25-round SMG magazine, 9 mm.',
    stats: { rounds: 25 },
    color: '#141a1e', symbol: 'SMG',
  },

  // ── Keys ──────────────────────────────────────────────────────────────────
  {
    id: 'key_red', label: 'Red Key', type: 'key',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Opens red-coded security doors.',
    color: '#280000', symbol: 'KEY',
  },
  {
    id: 'key_blue', label: 'Blue Key', type: 'key',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Opens blue-coded security doors.',
    color: '#000028', symbol: 'KEY',
  },
  {
    id: 'key_yellow', label: 'Yellow Key', type: 'key',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Opens yellow-coded security doors.',
    color: '#1e1800', symbol: 'KEY',
  },

  // ── Client pickup aliases (prefab itemId → catalog entry) ────────────────
  // These ids are used by pickup prefab JSONs and must exist in the catalog.
  {
    id: 'health_small', label: 'Health Pack', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 3,
    description: 'Restores 25 HP.',
    stats: { heal: 25 },
    color: '#2e1010', symbol: 'HP',
  },
  {
    id: 'shotgun_shells', label: 'Shotgun Shells', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: '8-shell box of 12-gauge buckshot.',
    stats: { rounds: 8 },
    color: '#1e1408', symbol: 'SHL',
  },

  // ── Frontier loot ids (added 2026-10-02) ───────────────────────────────────
  //
  // WHY THESE EXIST NOW
  // --------------------
  // `FrontierLootTable.LOOT_TABLES` has referenced all fourteen of these ids
  // since the server loot tables were written. None of them was in this catalog,
  // and none was in the client's `FALLBACK_ITEM_CATALOG` either — so the defect
  // was not "the server was missing what the client had", it was "fourteen ids
  // were invented in a drop table and never existed anywhere".
  //
  // The failure was silent and total for the affected rows: the roll succeeded,
  // `buildDropWorldObject` produced a real server-owned world object, the drop
  // replicated to every client and sat on the ground looking perfectly lootable.
  // Picking it up called `creditItem`, which looked the id up in `CATALOG_MAP`,
  // missed, and returned `{ ok: false, reason: 'Unknown item id' }` — and
  // `resolveItemPickup` deliberately does NOT consume a drop whose credit failed.
  // So the corpse kept its loot forever and the pickup was refused with a reason
  // the player never sees. Only `health_small` and `ammo_9mm` of `loot_low` ever
  // worked.
  //
  // Authored here rather than copied, because there was nothing to copy. The
  // client's catalog is a superset of the server's in every other respect; these
  // fourteen were the only ids missing from BOTH.
  //
  // THE GOLD ROWS ARE ONE BALANCE, NOT FOUR
  // ---------------------------------------
  // `gold_small` / `_medium` / `_large` / `_elite` exist so the drop tables can
  // express a per-tier quantity in a single weighted row — a `loot_low` kill
  // rolls 3-12, a `loot_elite` kill rolls 100-400. They are NOT four currencies.
  // `GOLD_ITEM_IDS` below is the authority on that, and the server-side balance
  // check sums every id in it, so a player who has only ever looted elites still
  // has one number to spend. A checker that only counted `gold_coin` would read
  // zero for a player holding 400 elite gold, which is the exact bug this
  // section exists to remove.
  {
    id: 'gold_small', label: 'Gold Coins (small)', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 999,
    description: 'A few coins. Adds to your purse.',
    color: '#2e2405', symbol: 'GLD',
  },
  {
    id: 'gold_medium', label: 'Gold Coins (medium)', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 999,
    description: 'A purse of coins. Adds to your purse.',
    color: '#33290a', symbol: 'GLD',
  },
  {
    id: 'gold_large', label: 'Gold Coins (large)', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 999,
    description: 'A heavy purse. Adds to your purse.',
    color: '#3a2e0d', symbol: 'GLD',
  },
  {
    id: 'gold_elite', label: 'Gold Coins (elite)', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 999,
    description: 'A champion\'s ransom. Adds to your purse.',
    color: '#453612', symbol: 'GLD',
  },
  {
    id: 'health_medium', label: 'Field Dressing', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 3,
    description: 'Restores 45 HP.',
    stats: { heal: 45 },
    color: '#2e1414', symbol: 'HP',
  },
  {
    id: 'health_large', label: 'Trauma Kit', type: 'consumable',
    gridW: 2, gridH: 2, maxStack: 2,
    description: 'Restores 100 HP.',
    stats: { heal: 100 },
    color: '#3a1010', symbol: 'H+',
  },
  {
    id: 'weapon_scimitar', label: 'Scimitar', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Curved frontier blade. Fast in the hand.',
    stats: { damage: 40, range: 1, rateOfFire: 3 },
    color: '#182018', symbol: 'SCM',
  },
  {
    id: 'debug_fireball', label: 'Fireball Tome', type: 'misc',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Spellbook granting the Fireball ability.',
    color: '#3a1a08', symbol: 'FB',
  },
  {
    id: 'weapon_bow', label: 'Longbow', type: 'weapon', equipment: 'weapon',
    gridW: 3, gridH: 1, maxStack: 1,
    description: 'Long-range bow with high damage per shot.',
    stats: { damage: 60, range: 40, rateOfFire: 1 },
    color: '#3a2a1a', symbol: 'BW',
  },

  // The canonical id for that same bow, present here so the server and the
  // client's fallback catalog agree — the client row has existed since the
  // loot expansion, and `resolveCombatWeaponKey('weapon_quetzalBow')` resolves
  // to the `quetzalBow` preset without an alias because the id IS the key.
  //
  // A drop that arrives under either id now registers the same weapon. The
  // two rows above and this one are three names for one longbow, which is one
  // more than a shared contract should carry; see the `bow` alias in
  // `COMBAT_ITEM_ID_ALIASES` for why the legacy ids are kept rather than
  // rewritten out of the drop tables.
  {
    id: 'weapon_quetzalBow', label: 'Quetzal Recurve Bow', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'The only thing here that answers a problem before it arrives.',
    stats: { damage: 42, range: 30, rateOfFire: 1 },
    color: '#4f5a3a', symbol: 'QZB',
  },
  {
    id: 'weapon_longbow', label: 'Crownspire Longbow', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'Heavy draw, longer reach. The archer\'s commit weapon.',
    stats: { damage: 52, range: 46, rateOfFire: 1 },
    color: '#2d3a2a', symbol: 'LGB',
  },
  {
    id: 'weapon_recurveBow', label: 'Frontier Recurve Bow', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Fast draw, lighter punch. Skirmisher\'s choice.',
    stats: { damage: 30, range: 26, rateOfFire: 2 },
    color: '#3a4a2d', symbol: 'RCB',
  },
  {
    id: 'weapon_duelingPistol', label: 'Dueling Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'Semi-auto sidearm. Fast aim, small mag, quick reload.',
    stats: { damage: 18, range: 22, rateOfFire: 2 },
    color: '#182818', symbol: 'DPL',
  },

  // ── The rest of the weapon presets ─────────────────────────────────────────
  //
  // Rows for the presets that had none, in the same shape the client's fallback
  // catalog already carries, so a drop or a grid write of ANY preset id
  // resolves on the server rather than being refused. `type`/`equipment` are
  // what the grid validates; `stats` is display only — the firing numbers come
  // from the preset, as the file header says.
  //
  // The ids are the preset key verbatim, so none of these needs an alias: the
  // resolver strips the prefix and finds the key on the first pass.
  {
    id: 'weapon_burstRifle', label: 'Burst Rifle', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 2, maxStack: 1,
    description: 'Three-round bursts with full-auto behaviour.',
    stats: { damage: 20, range: 65, rateOfFire: 8 },
    color: '#1a2028', symbol: 'BRF',
  },
  {
    id: 'weapon_grenadeLauncher', label: 'Grenade Launcher', type: 'weapon', equipment: 'weapon',
    gridW: 3, gridH: 3, maxStack: 1,
    description: 'Lobbed explosives with a generous arc.',
    stats: { damage: 70, range: 32, rateOfFire: 1 },
    color: '#2a2418', symbol: 'GL',
  },
  {
    id: 'weapon_flareGun', label: 'Flare Gun', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Signals allies and burns what it hits.',
    stats: { damage: 52, range: 40, rateOfFire: 1 },
    color: '#2a1a10', symbol: 'FLR',
  },
  {
    id: 'weapon_longsword', label: 'Longsword', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 4, maxStack: 1,
    description: 'Two-handed reach with a committed swing.',
    stats: { damage: 46, range: 3, rateOfFire: 1 },
    color: '#20242c', symbol: 'LS',
  },
  {
    id: 'weapon_revolver', label: 'Revolver', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Heavy sidearm, six generous rounds.',
    stats: { damage: 34, range: 30, rateOfFire: 2 },
    color: '#201c18', symbol: 'REV',
  },
  {
    id: 'weapon_machinePistol', label: 'Machine Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'One-handed spray with a loud opinion.',
    stats: { damage: 20, range: 25, rateOfFire: 9 },
    color: '#181c20', symbol: 'MP',
  },
  {
    id: 'weapon_repeater', label: 'Repeater', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 2, maxStack: 1,
    description: 'Lever-action carbine, fast between shots.',
    stats: { damage: 28, range: 60, rateOfFire: 5 },
    color: '#1a2028', symbol: 'REP',
  },
  {
    id: 'weapon_marksmanRifle', label: 'Marksman Rifle', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 2, maxStack: 1,
    description: 'Semi-auto precision at mid range.',
    stats: { damage: 42, range: 80, rateOfFire: 3 },
    color: '#181c22', symbol: 'MR',
  },
  {
    id: 'weapon_scatterGun', label: 'Scatter Gun', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 2, maxStack: 1,
    description: 'Wide spread of light pellets.',
    stats: { damage: 26, range: 18, rateOfFire: 2 },
    color: '#1e1a20', symbol: 'SCR',
  },
  {
    id: 'weapon_autoShotgun', label: 'Auto Shotgun', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 2, maxStack: 1,
    description: 'Sustained close-quarters punishment.',
    stats: { damage: 24, range: 16, rateOfFire: 5 },
    color: '#1e1a20', symbol: 'ASG',
  },
  {
    id: 'weapon_nailgun', label: 'Nailgun', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 2, maxStack: 1,
    description: 'Drives nails at an unhelpful speed.',
    stats: { damage: 22, range: 30, rateOfFire: 8 },
    color: '#201c18', symbol: 'NG',
  },
  {
    id: 'weapon_arcProjector', label: 'Arc Projector', type: 'weapon', equipment: 'weapon',
    gridW: 3, gridH: 3, maxStack: 1,
    description: 'Thrown arcs that leap between targets.',
    stats: { damage: 30, range: 26, rateOfFire: 4 },
    color: '#181828', symbol: 'ARC',
  },
  {
    id: 'weapon_flamethrower', label: 'Flamethrower', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 3, maxStack: 1,
    description: 'A cone of flame and nowhere to hide.',
    stats: { damage: 18, range: 14, rateOfFire: 10 },
    color: '#2a1810', symbol: 'FT',
  },
  {
    id: 'weapon_incinerator_gauntlet', label: 'Incinerator Gauntlet', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'A forge-gauntlet that pours cones of fire. Launcher feel, caster reach.',
    stats: {},
    color: '#7a2a12', symbol: 'IG',
  },
  {
    id: 'weapon_plasmaCarbine', label: 'Plasma Carbine', type: 'weapon', equipment: 'weapon',
    gridW: 4, gridH: 2, maxStack: 1,
    description: 'Charged bolts that arrive hot.',
    stats: { damage: 34, range: 55, rateOfFire: 6 },
    color: '#141c28', symbol: 'PLC',
  },
  {
    id: 'weapon_warScythe', label: 'War Scythe', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 4, maxStack: 1,
    description: 'A reaping arc with a long shadow.',
    stats: { damage: 48, range: 4, rateOfFire: 1 },
    color: '#1c2020', symbol: 'WS',
  },
  {
    id: 'weapon_glaive', label: 'Glaive', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 4, maxStack: 1,
    description: 'A blade on a long pole, for keeping distance.',
    stats: { damage: 46, range: 5, rateOfFire: 1 },
    color: '#1c2020', symbol: 'GV',
  },
  {
    id: 'weapon_boneCudgel', label: 'Bone Cudgel', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Crude, heavy, and bluntly effective.',
    stats: { damage: 44, range: 3, rateOfFire: 2 },
    color: '#201c18', symbol: 'BCL',
  },
  {
    id: 'weapon_stoneHammer', label: 'Stone Hammer', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Slow, heavy, and it lands.',
    stats: { damage: 62, range: 3, rateOfFire: 1 },
    color: '#242018', symbol: 'SH',
  },
  {
    id: 'weapon_karambit', label: 'Karambit', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A tiger claw, held backwards.',
    stats: { damage: 26, range: 2, rateOfFire: 5 },
    color: '#201c1c', symbol: 'KRB',
  },
  {
    id: 'weapon_spiritLantern', label: 'Spirit Lantern', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'A caged light that answers spells.',
    stats: { damage: 28, range: 16, rateOfFire: 2 },
    color: '#181c20', symbol: 'SL',
  },
  {
    id: 'weapon_boneCaster', label: 'Bone Caster', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'A spellcaster that spits what it reads.',
    stats: { damage: 30, range: 18, rateOfFire: 2 },
    color: '#201c18', symbol: 'BC',
  },
  {
    id: 'weapon_shortswordDawn', label: 'Shortsword of Dawn', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'A short blade with the morning in it.',
    stats: { damage: 38, range: 3, rateOfFire: 2 },
    color: '#22221c', symbol: 'SD',
  },
  {
    id: 'weapon_bastardSword', label: 'Bastard Sword', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 4, maxStack: 1,
    description: 'Long enough for two hands, short enough for one.',
    stats: { damage: 44, range: 3, rateOfFire: 1 },
    color: '#20222a', symbol: 'BS',
  },
  {
    id: 'weapon_runicAxe', label: 'Runic Axe', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Carved with a warning nobody read.',
    stats: { damage: 52, range: 3, rateOfFire: 1 },
    color: '#221c1a', symbol: 'RA',
  },
  {
    id: 'weapon_halberdEclipse', label: 'Halberd Eclipse', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 4, maxStack: 1,
    description: 'A polearm with a dark edge.',
    stats: { damage: 50, range: 5, rateOfFire: 1 },
    color: '#1a1c22', symbol: 'HE',
  },
  {
    id: 'weapon_warHammer', label: 'War Hammer', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Armour is a suggestion it ignores.',
    stats: { damage: 64, range: 3, rateOfFire: 1 },
    color: '#241f18', symbol: 'WH',
  },
  {
    id: 'weapon_jadeDagger', label: 'Jade Dagger', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Quick, light, and quick again.',
    stats: { damage: 24, range: 2, rateOfFire: 5 },
    color: '#182020', symbol: 'JD',
  },
  {
    id: 'weapon_cenoteScythe', label: 'Cenote Scythe', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 4, maxStack: 1,
    description: 'Reaches through water and armour.',
    stats: { damage: 46, range: 4, rateOfFire: 1 },
    color: '#1a2020', symbol: 'CS',
  },
  {
    id: 'weapon_sunDiscGlaive', label: 'Sun-Disc Glaive', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 4, maxStack: 1,
    description: 'A disc that remembers the sun.',
    stats: { damage: 48, range: 5, rateOfFire: 1 },
    color: '#221e18', symbol: 'SDG',
  },
  {
    id: 'weapon_jungleCrossbow', label: 'Jungle Crossbow', type: 'weapon', equipment: 'weapon',
    gridW: 3, gridH: 2, maxStack: 1,
    description: 'A quiet bolt through the canopy.',
    stats: { damage: 44, range: 45, rateOfFire: 1 },
    color: '#1c2018', symbol: 'JCB',
  },
  {
    id: 'weapon_fireStaff', label: 'Fire Staff', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'A caster staff with a short temper.',
    stats: { damage: 36, range: 22, rateOfFire: 2 },
    color: '#221814', symbol: 'FS',
  },
  {
    id: 'weapon_soulLanternMace', label: 'Soul-Lantern Mace', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'A mace that carries what it has taken.',
    stats: { damage: 56, range: 3, rateOfFire: 1 },
    color: '#201c24', symbol: 'SLM',
  },
  {
    id: 'armor_leather', label: 'Leather Armour', type: 'armor', equipment: 'armor',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Supple boiled hide. Light protection.',
    stats: { damageReduction: 0.15 },
    color: '#241a10', symbol: 'LTH',
  },
  {
    id: 'armor_chain', label: 'Chain Mail', type: 'armor', equipment: 'armor',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Riveted rings. Heavy, and worth it.',
    stats: { damageReduction: 0.3 },
    color: '#1c1c24', symbol: 'CHN',
  },
  {
    id: 'ammo_rifle', label: 'Rifle Cartridges', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: 'Bolt-action cartridges for the long guns.',
    stats: { rounds: 20 },
    color: '#161a10', symbol: '556',
  },
  {
    id: 'potion_focus', label: 'Focus Draught', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Steadies the aim. +10% damage for 60 s.',
    stats: { damageMultiplierBonus: 0.1 },
    color: '#101a28', symbol: 'FOC',
  },
  {
    id: 'potion_heal', label: 'War Tonic', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Knits flesh fast. Restores 60 HP over time.',
    stats: { heal: 60 },
    color: '#1a1028', symbol: 'TON',
  },
  {
    id: 'rune_shard', label: 'Rune Shard', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'A splinter of frontier stonework. Sells well to collectors.',
    color: '#181828', symbol: 'RUN',
  },
  {
    // Copied VERBATIM from the client catalog, which is the only place this item
    // existed until now. Four separate sites name it as the smith's consumable:
    // `FrontierAlchemySystem` spends one on every +roll, `FrontierLootService`
    // drops it from elites, `FrontierQuestContent` pays it on two ladder rungs
    // and the daily, and three vendor rows sell it. Without a server entry the
    // quest reward was ungrantable — `creditItem` would have refused it exactly
    // the way it refused the fourteen above.
    id: 'frontier_elixir', label: 'Refinement Elixir', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'Consumed by the smith when attempting a +roll. Elite champions carry them.',
    color: '#1d2b3a', symbol: 'ELX',
  },

  // ── Grind economy: charms, materials, runes (added 2026-10-09) ──
  //
  // Definitions live in `@shared/contracts` (`frontier-items.ts`) —
  // sizes, rarities, bonuses — because both sides must agree on what
  // a charm IS. This catalog carries the grid footprint and the icon,
  // which is render data. The ids are the contract; a mismatch here
  // is the fourteen-id failure again, caught by `ItemCatalog.test.ts`
  // for every row of `LOOT_TABLES`.
  //
  // Charms occupy their charm size (small 1×1, large 1×2, grand 1×3)
  // and never stack: a charm is an instance, and stacking two
  // different charms would be a second silent economy bug.
  {
    id: 'charm_hunters_tooth', label: "Hunter's Tooth", type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: '+20% damage against decay husks.',
    color: '#2e1a10', symbol: 'HTO',
  },
  {
    id: 'charm_pilgrims_mark', label: "Pilgrim's Mark", type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: '+10% experience from kills.',
    color: '#1a2e1a', symbol: 'PMK',
  },
  {
    id: 'charm_black_iron_fragment', label: 'Black-Iron Fragment', type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: '+15% weapon stability and recoil control.',
    color: '#14141a', symbol: 'BIF',
  },
  {
    id: 'charm_ashen_heart', label: 'Ashen Heart', type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: '+20% fire resistance. -5% maximum health.',
    color: '#2e1414', symbol: 'ASH',
  },
  {
    id: 'charm_fortune_seal', label: 'Fortune Seal', type: 'charm',
    gridW: 1, gridH: 2, maxStack: 1,
    description: '+10% material yield from kills.',
    color: '#2e2a10', symbol: 'FSE',
  },
  {
    id: 'charm_martyrs_token', label: "Martyr's Token", type: 'charm',
    gridW: 1, gridH: 2, maxStack: 1,
    description: '+25% damage while below 35% maximum health.',
    color: '#281420', symbol: 'MTK',
  },
  {
    id: 'charm_hollow_eye', label: 'Hollow Eye', type: 'charm',
    gridW: 1, gridH: 2, maxStack: 1,
    description: '+8% critical chance. -10% maximum health.',
    color: '#181828', symbol: 'HEY',
  },
  {
    id: 'charm_ancient_sigil', label: 'Ancient Sigil', type: 'charm',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'Grants the affixes of the Ox and of the Lion.',
    color: '#2e2405', symbol: 'ASG',
  },
  {
    id: 'charm_crownspire_signet', label: "Crownspire Signet", type: 'charm',
    gridW: 1, gridH: 3, maxStack: 1,
    description: "The King's own seal. +10% damage against titans.",
    color: '#2e2405', symbol: 'CSS',
  },
  {
    id: 'charm_titan_bulwark', label: 'Titan Bulwark', type: 'charm',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Forged from wicker and stone. +15% maximum health.',
    color: '#281420', symbol: 'TBW',
  },
  {
    id: 'charm_wayfarers_mark', label: "Wayfarer's Mark", type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: "A traveler's token. +5% movement speed on roads.",
    color: '#1a2e1a', symbol: 'WMK',
  },
  // The four smith reagents. Stackable, because a shard economy
  // that needed one cell per shard would be an inventory of
  // shards and nothing else.
  {
    id: 'material_tempering_shard', label: 'Tempering Shard', type: 'material',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'Every enhancement attempt above +3 consumes one.',
    color: '#241a10', symbol: 'TSH',
  },
  {
    id: 'material_wardstone', label: 'Wardstone', type: 'material',
    gridW: 1, gridH: 1, maxStack: 10,
    description: 'Protects ONE enhancement attempt from corruption.',
    color: '#1a2030', symbol: 'WST',
  },
  {
    id: 'material_purification_seal', label: 'Purification Seal', type: 'material',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Cleanses a corrupted item. Rare, and never cheap.',
    color: '#20301a', symbol: 'PSE',
  },
  {
    id: 'material_catalyst', label: 'Catalyst', type: 'material',
    gridW: 1, gridH: 1, maxStack: 10,
    description: '+15% success chance on one enhancement attempt.',
    color: '#2e1a2e', symbol: 'CAT',
  },
  // ── E3 gathering materials & crafted goods ─────────────────────────────
  // One shared vocabulary for nodes, recipes and the auction house: the
  // nodes PAY these ids, the recipes SPEND them, traders LIST them. A second
  // spelling anywhere is the two-builders bug with an item id attached.
  {
    id: 'silver_bass', label: 'Silver Bass', type: 'material',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'A silvery lake fish. The base of every tonic worth drinking.',
    color: '#9db8c4', symbol: 'SB',
  },
  {
    id: 'gold_carp', label: 'Gold Carp', type: 'material',
    gridW: 1, gridH: 2, maxStack: 10,
    description: 'A golden carp from the deep water. Bodo pays well for these.',
    color: '#c4a137', symbol: 'GC',
  },
  {
    id: 'cursed_eel', label: 'Cursed Eel', type: 'material',
    gridW: 1, gridH: 2, maxStack: 10,
    description: 'Only bites after dark. Cold, slick, and faintly humming.',
    color: '#3a4a5a', symbol: 'CE',
  },
  {
    id: 'iron_ore', label: 'Iron Ore', type: 'material',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'Raw iron from the ridge veins. Heavy, honest work.',
    color: '#8a6a4a', symbol: 'IO',
  },
  {
    id: 'starsteel_shard', label: 'Starsteel Shard', type: 'material',
    gridW: 1, gridH: 1, maxStack: 10,
    description: 'A splinter of fallen star-metal. It rings when dropped.',
    color: '#b8c4e0', symbol: 'SS',
  },
  {
    id: 'sunroot', label: 'Sunroot', type: 'material',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'A bitter yellow root. The backbone of healing tonics.',
    color: '#c4b037', symbol: 'SR',
  },
  {
    id: 'moonflower', label: 'Moonflower', type: 'material',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'Blooms only at night and in storms. Pale, cold, valuable.',
    color: '#c9d4e8', symbol: 'MF',
  },
  {
    id: 'tonic_robust', label: 'Robust Healing Tonic', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 3,
    description: 'Restores 80 HP. Brewed, not bottled by a factory.',
    color: '#7a2e12', symbol: 'RT', stats: { heal: 80 },
  },
  {
    id: 'draught_arcane', label: 'Arcane Draught', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 3,
    description: 'Restores 60 MP. Tastes faintly of lightning.',
    color: '#123a5a', symbol: 'AD', stats: { mana: 60 },
  },
  {
    id: 'stew_bodo', label: "Bodo's Raid Stew", type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 2,
    description: 'Party feast: +15% max HP for 20 minutes.',
    color: '#8a5a1e', symbol: 'ST', stats: { hp_pct: 15 },
  },
  {
    id: 'elixir_night_hunter', label: 'Night Hunter Elixir', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 2,
    description: 'Night sight and a killer instinct for 15 minutes.',
    color: '#1e2e4a', symbol: 'NH', stats: { heal: 20 },
  },
  {
    id: 'whetstone_starsteel', label: 'Starsteel Whetstone', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Hone a blade on star-metal: +12% weapon damage for 15 minutes.',
    color: '#9aa8c4', symbol: 'WS',
  },
  {
    id: 'polish_prismatic', label: 'Prismatic Polish', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Brings a soulstone setting or blade to a prismatic shine.',
    color: '#c4a8e0', symbol: 'PP',
  },
  {
    id: 'material_soulstone', label: 'Soulstone', type: 'material',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'A guaranteed +1. Fused from a Tempering Shard and a Wardstone.',
    color: '#2e2e10', symbol: 'SSL',
  },
  {
    id: 'material_titan_heart', label: 'Titan Heart', type: 'material',
    gridW: 1, gridH: 1, maxStack: 3,
    description: 'The still-warm core of a jungle titan. The smith says it pulses like a second sun.',
    color: '#2e2e10', symbol: 'THT',
  },
  // The three socket runes. No socket system yet — the entries
  // exist so the ids resolve the day the socketing rules read
  // them, not so a drop of them credits nothing.
  {
    id: 'rune_elemental', label: 'Elemental Rune', type: 'rune',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Sockets elemental damage onto a weapon.',
    color: '#102028', symbol: 'ELR',
  },
  {
    id: 'rune_recoil', label: 'Recoil Mod', type: 'rune',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Sockets recoil control onto a weapon.',
    color: '#181820', symbol: 'RCL',
  },
  {
    id: 'rune_lifesteal', label: 'Lifesteal Inscription', type: 'rune',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Sockets lifesteal onto a weapon.',
    color: '#281018', symbol: 'LFS',
  },
  {
    id: 'rune_titan_strength', label: 'Titan Strength', type: 'rune',
    gridW: 1, gridH: 1, maxStack: 3,
    description: 'Sockets crushing melee damage onto a weapon. Made from a Titan Heart shard.',
    color: '#2e2e10', symbol: 'TTS',
  },

  // ── Tools ──────────────────────────────────────────────────────────────────
  {
    id: 'physgun_tool', label: 'Physics Gun', type: 'misc',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'Gravity manipulation tool. Hold G to grab objects.',
    stats: {},
    color: '#081828', symbol: 'PHY',
  },

  // ── Misc ──────────────────────────────────────────────────────────────────
  {
    id: 'data_chip', label: 'Data Chip', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Encrypted data chip. High value.',
    color: '#081808', symbol: 'DAT',
  },
  {
    id: 'drift_bomb_device', label: 'Drift Bomb', type: 'misc',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Objective charge carried by attackers and planted at the bomb site.',
    color: '#281808', symbol: 'BMB',
  },
  {
    id: 'gold_coin', label: 'Gold', type: 'misc',
    gridW: 1, gridH: 1,
    // 999, raised from 99 on 2026-10-02.
    //
    // The four tiered denominations above are all 999, and `gold_coin` alone at 99
    // meant a player who could afford a 700-gold skill needed EIGHT rows of
    // `gold_coin` to hold it. `addItemLocal` tops up partial stacks first, so
    // those eight rows ate eight cells of a 10x6 grid for what is conceptually one
    // number — and `AureliaEconomyService.removeGold` had to drain across rows to
    // pay a single purchase.
    //
    // The client already said 999 in two places (`GOLD_ITEM_MAX_STACK` and its
    // `FALLBACK_ITEM_CATALOG`), so this also resolves a disagreement where the
    // SERVER was the odd one out. `test/server/ItemCatalog.test.ts` asserted 99
    // and is updated with this — that assertion was pinning the defect.
    //
    // `GoldBalance` sums across rows whatever the cap, so nothing there depended
    // on the old value; only its explanatory comment needed correcting.
    maxStack: 999,
    description: 'Crown currency. Enemies drop it; vendors take it.',
    color: '#1e1600', symbol: 'GLD',
  },
  {
    id: 'grenade', label: 'Frag Grenade', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 3,
    description: 'Explosive device. Cook and throw.',
    stats: { damage: 80, blastRadius: 4 },
    color: '#1a1a10', symbol: 'GRN',
  },

  // ── Mount Gear ──────────────────────────────────────────────────────────────
  // Saddles
  {
    id: 'mount_gear_saddle_leather', label: 'Leather Saddle', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Leather Saddle. +5% speed, +10 max stamina.',
    color: '#5d4e37', symbol: 'SDL',
  },
  {
    id: 'mount_gear_saddle_reinforced', label: 'Reinforced Saddle', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Reinforced Saddle. +10% speed, +25 max stamina, +2 stamina regen.',
    color: '#6b5b47', symbol: 'SD2',
  },
  {
    id: 'mount_gear_saddle_masterwork', label: 'Masterwork Saddle', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Masterwork Saddle. +15% speed, +40 max stamina, +5 stamina regen.',
    color: '#8b7b57', symbol: 'SD3',
  },
  // Barding
  {
    id: 'mount_gear_barding_leather', label: 'Leather Barding', type: 'misc',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Leather Barding. +8 armour, -5% speed.',
    color: '#4a4030', symbol: 'BRL',
  },
  {
    id: 'mount_gear_barding_chain', label: 'Chain Barding', type: 'misc',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Chain Barding. +18 armour, -10% speed.',
    color: '#6a6050', symbol: 'BR2',
  },
  {
    id: 'mount_gear_barding_plate', label: 'Plate Barding', type: 'misc',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Plate Barding. +35 armour, -18% speed.',
    color: '#8a8070', symbol: 'BR3',
  },
  // Saddlebags
  {
    id: 'mount_gear_bags_simple', label: 'Simple Saddlebags', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Simple Saddlebags. +4 inventory slots.',
    color: '#5a4a3a', symbol: 'SBG',
  },
  {
    id: 'mount_gear_bags_reinforced', label: 'Reinforced Saddlebags', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Reinforced Saddlebags. +8 inventory slots, +15 max stamina.',
    color: '#6a5a4a', symbol: 'SB2',
  },
  {
    id: 'mount_gear_bags_expedition', label: 'Expedition Saddlebags', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Expedition Saddlebags. +12 inventory slots, +25 max stamina, +3 stamina regen.',
    color: '#7a6a5a', symbol: 'SB3',
  },
  // ── 70s Tropical Horror Tomes ──
  {
    id: 'tome_it_follows', label: 'Tome of "It Follows"', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A leather-bound grimoire that summons a relentless pursuer.',
    color: '#1a1a2a', symbol: 'IF',
  },
  {
    id: 'tome_crash_zoom', label: "Tome of 'Crash-Zoom'", type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pages that hum with speed. Grants the right to cast Crash-Zoom.',
    color: '#4a2a1a', symbol: 'CZ',
  },
  {
    id: 'tome_hallucinogenic_spore', label: 'Tome of Hallucinogenic Spore', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pressed spores between vellum. Causes targets to see false enemies.',
    color: '#1a3a1a', symbol: 'HS',
  },
  {
    id: 'tome_cursed_coconut', label: 'Tome of Cursed Coconut', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A coconut pressed into parchment. Explodes on impact.',
    color: '#3a2a1a', symbol: 'CC',
  },
  {
    id: 'tome_voodoo_radio', label: 'Tome of Voodoo Radio', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Broadcasts eerie voices that draw nearby mobs.',
    color: '#2a1a3a', symbol: 'VR',
  },
  {
    id: 'tome_sun_burst', label: 'Tome of Sun Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that traps a pocket of dawn. Grants the right to cast Sun Burst.',
    stats: {},
    color: '#ffaa33', symbol: 'SB',
  },
  {
    id: 'tome_void_spike', label: 'Tome of Void Spike', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that hurls splinters of nothing. Grants the right to cast Void Spike.',
    stats: {},
    color: '#4a0a6a', symbol: 'VS',
  },
  {
    id: 'tome_chaos_bolt', label: 'Tome of Chaos Bolt', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire crackling with unstable energy. Grants the right to cast Chaos Bolt.',
    stats: {},
    color: '#6a0a4a', symbol: 'CB',
  },
  {
    id: 'tome_acid_spit', label: 'Tome of Acid Spit', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that spits corrosive bile. Grants the right to cast Acid Spit.',
    stats: {},
    color: '#2a6a0a', symbol: 'AS',
  },
  {
    id: 'tome_mirror_shard', label: 'Tome of Mirror Shard', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that fires splinters of glass. Grants the right to cast Mirror Shard.',
    stats: {},
    color: '#88ccff', symbol: 'MS',
  },
  {
    id: 'tome_void_pulse', label: 'Tome of Void Pulse', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that pulses with void energy. Grants the right to cast Void Pulse.',
    stats: {},
    color: '#2a0a6a', symbol: 'VP',
  },
  {
    id: 'tome_chain_bolt', label: 'Tome of Chain Bolt', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that chains lightning between foes. Grants the right to cast Chain Bolt.',
    stats: {},
    color: '#4488ff', symbol: 'CB2',
  },
  {
    id: 'tome_arcane_burst', label: 'Tome of Arcane Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that unleashes a burst of arcane energy. Grants the right to cast Arcane Burst.',
    stats: {},
    color: '#9fd4ff', symbol: 'AB',
  },
  {
    id: 'tome_nova_burst', label: 'Tome of Nova Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that detonates a burst of stellar energy. Grants the right to cast Nova Burst.',
    stats: {},
    color: '#ffdd44', symbol: 'NB',
  },
  {
    id: 'tome_crystal_shard', label: 'Tome of Crystal Shard', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that fires crystalline shards. Grants the right to cast Crystal Shard.',
    stats: {},
    color: '#44ffcc', symbol: 'CS',
  },
  {
    id: 'tome_flame_burst', label: 'Tome of Flame Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that detonates a burst of flame. Grants the right to cast Flame Burst.',
    stats: {},
    color: '#ff6600', symbol: 'FB',
  },
  {
    id: 'tome_frost_burst', label: 'Tome of Frost Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that shatters a burst of ice. Grants the right to cast Frost Burst.',
    stats: {},
    color: '#88ccff', symbol: 'FB2',
  },
  {
    id: 'tome_thunder_burst', label: 'Tome of Thunder Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that detonates a burst of thunder. Grants the right to cast Thunder Burst.',
    stats: {},
    color: '#ffff44', symbol: 'TB',
  },
  {
    id: 'tome_shadow_burst', label: 'Tome of Shadow Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of shadow. Grants the right to cast Shadow Burst.',
    stats: {},
    color: '#660066', symbol: 'SB',
  },
  {
    id: 'tome_blood_burst', label: 'Tome of Blood Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of blood. Grants the right to cast Blood Burst.',
    stats: {},
    color: '#880000', symbol: 'BB',
  },
  {
    id: 'tome_poison_burst', label: 'Tome of Poison Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of poison. Grants the right to cast Poison Burst.',
    stats: {},
    color: '#00aa44', symbol: 'PB',
  },
  {
    id: 'tome_light_burst', label: 'Tome of Light Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that detonates a burst of light. Grants the right to cast Light Burst.',
    stats: {},
    color: '#ffffcc', symbol: 'LB',
  },
  {
    id: 'tome_earth_burst', label: 'Tome of Earth Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of earth. Grants the right to cast Earth Burst.',
    stats: {},
    color: '#664422', symbol: 'EB',
  },
  {
    id: 'tome_wind_burst', label: 'Tome of Wind Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of wind. Grants the right to cast Wind Burst.',
    stats: {},
    color: '#ccffee', symbol: 'WB',
  },
  {
    id: 'tome_water_burst', label: 'Tome of Water Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of water. Grants the right to cast Water Burst.',
    stats: {},
    color: '#2288cc', symbol: 'WB2',
  },
  {
    id: 'tome_ice_burst', label: 'Tome of Ice Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of ice. Grants the right to cast Ice Burst.',
    stats: {},
    color: '#ccddff', symbol: 'IB',
  },
  {
    id: 'tome_storm_burst', label: 'Tome of Storm Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of storm. Grants the right to cast Storm Burst.',
    stats: {},
    color: '#88aacc', symbol: 'SB2',
  },
  {
    id: 'tome_fire_burst', label: 'Tome of Fire Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of fire. Grants the right to cast Fire Burst.',
    stats: {},
    color: '#ff2200', symbol: 'FB3',
  },
  {
    id: 'tome_void_burst', label: 'Tome of Void Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of void. Grants the right to cast Void Burst.',
    stats: {},
    color: '#4400aa', symbol: 'VB',
  },
  {
    id: 'tome_star_burst', label: 'Tome of Star Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of starlight. Grants the right to cast Star Burst.',
    stats: {},
    color: '#ffff88', symbol: 'SB3',
  },
  {
    id: 'tome_rune_burst', label: 'Tome of Rune Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of runes. Grants the right to cast Rune Burst.',
    stats: {},
    color: '#44aa88', symbol: 'RB',
  },
  {
    id: 'tome_spirit_burst', label: 'Tome of Spirit Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of spirits. Grants the right to cast Spirit Burst.',
    stats: {},
    color: '#aaccff', symbol: 'SB4',
  },
  {
    id: 'tome_nature_burst', label: 'Tome of Nature Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of nature. Grants the right to cast Nature Burst.',
    stats: {},
    color: '#44aa44', symbol: 'NB',
  },
  {
    id: 'tome_chaos_burst', label: 'Tome of Chaos Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of chaos. Grants the right to cast Chaos Burst.',
    stats: {},
    color: '#aa44ff', symbol: 'CB',
  },
  {
    id: 'tome_nebula_burst', label: 'Tome of Nebula Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of nebula. Grants the right to cast Nebula Burst.',
    stats: {},
    color: '#442288', symbol: 'NB2',
  },
  {
    id: 'tome_cosmic_burst', label: 'Tome of Cosmic Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of cosmic energy. Grants the right to cast Cosmic Burst.',
    stats: {},
    color: '#220044', symbol: 'CB2',
  },
  {
    id: 'tome_plasma_burst', label: 'Tome of Plasma Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of plasma. Grants the right to cast Plasma Burst.',
    stats: {},
    color: '#00ff88', symbol: 'PB2',
  },
  {
    id: 'tome_quantum_burst', label: 'Tome of Quantum Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of quantum energy. Grants the right to cast Quantum Burst.',
    stats: {},
    color: '#00aaff', symbol: 'QB',
  },
  {
    id: 'tome_hyper_burst', label: 'Tome of Hyper Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of hyper-dimensional energy. Grants the right to cast Hyper Burst.',
    stats: {},
    color: '#ff00ff', symbol: 'HB',
  },
  {
    id: 'tome_neon_burst', label: 'Tome of Neon Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of neon energy. Grants the right to cast Neon Burst.',
    stats: {},
    color: '#00ff00', symbol: 'NB',
  },
  {
    id: 'tome_prism_burst', label: 'Tome of Prism Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of prismatic energy. Grants the right to cast Prism Burst.',
    stats: {},
    color: '#ffaa00', symbol: 'PB3',
  },
  {
    id: 'tome_amber_burst', label: 'Tome of Amber Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of amber energy. Grants the right to cast Amber Burst.',
    stats: {},
    color: '#ff8c00', symbol: 'AB2',
  },
  {
    id: 'tome_obsidian_burst', label: 'Tome of Obsidian Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of obsidian energy. Grants the right to cast Obsidian Burst.',
    stats: {},
    color: '#222222', symbol: 'OB',
  },
  {
    id: 'tome_celestial_burst', label: 'Tome of Celestial Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of celestial energy. Grants the right to cast Celestial Burst.',
    stats: {},
    color: '#4488ff', symbol: 'CB',
  },
  {
    id: 'tome_lava_burst', label: 'Tome of Lava Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of lava energy. Grants the right to cast Lava Burst.',
    stats: {},
    color: '#ff5500', symbol: 'LB',
  },
  {
    id: 'tome_eclipse_burst', label: 'Tome of Eclipse Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of eclipse energy. Grants the right to cast Eclipse Burst.',
    stats: {},
    color: '#ffd700', symbol: 'EB',
  },
  {
    id: 'tome_mystic_burst', label: 'Tome of Mystic Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of mystic energy. Grants the right to cast Mystic Burst.',
    stats: {},
    color: '#8844ff', symbol: 'MB',
  },
  {
    id: 'tome_radiant_burst', label: 'Tome of Radiant Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of radiant energy. Grants the right to cast Radiant Burst.',
    stats: {},
    color: '#ffffff', symbol: 'RB',
  },
  {
    id: 'tome_veil_burst', label: 'Tome of Veil Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of veil energy. Grants the right to cast Veil Burst.',
    stats: {},
    color: '#aaddff', symbol: 'VB',
  },
  {
    id: 'tome_novae_burst', label: 'Tome of Nova Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of nova energy. Grants the right to cast Nova Burst.',
    stats: {},
    color: '#ffffff', symbol: 'NB2',
  },
  {
    id: 'tome_twilight_burst', label: 'Tome of Twilight Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of twilight energy. Grants the right to cast Twilight Burst.',
    stats: {},
    color: '#8844dd', symbol: 'TB',
  },
  {
    id: 'tome_dawn_burst', label: 'Tome of Dawn Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of dawn energy. Grants the right to cast Dawn Burst.',
    stats: {},
    color: '#ffcc55', symbol: 'DB',
  },
  {
    id: 'tome_gale_burst', label: 'Tome of Gale Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of gale energy. Grants the right to cast Gale Burst.',
    stats: {},
    color: '#88ccff', symbol: 'GB2',
  },
  {
    id: 'tome_glitch_burst', label: 'Tome of Glitch Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of glitch energy. Grants the right to cast Glitch Burst.',
    stats: {},
    color: '#00ffff', symbol: 'GL',
  },
  {
    id: 'tome_voidrift_burst', label: 'Tome of Void Rift Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of void rift energy. Grants the right to cast Void Rift Burst.',
    stats: {},
    color: '#4488ff', symbol: 'VR',
  },
  {
    id: 'tome_apex_burst', label: 'Tome of Apex Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of apex energy. Grants the right to cast Apex Burst.',
    stats: {},
    color: '#ffaa00', symbol: 'AP',
  },
  {
    id: 'tome_arcane_burst', label: 'Tome of Arcane Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of arcane. Grants the right to cast Arcane Burst.',
    stats: {},
    color: '#6644ff', symbol: 'AB',
  },
  {
    id: 'tome_time_burst', label: 'Tome of Time Burst', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that erupts a burst of time. Grants the right to cast Time Burst.',
    stats: {},
    color: '#ccaa44', symbol: 'TB2',
  },
  {
    id: 'tome_fang', label: 'Tome of Fang', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that fires piercing fangs. Grants the right to cast Fang.',
    stats: {},
    color: '#8a4a2a', symbol: 'FG',
  },
  {
    id: 'tome_spiral_bolt', label: 'Tome of Spiral Bolt', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that fires spiraling bolts. Grants the right to cast Spiral Bolt.',
    stats: {},
    color: '#7a4aff', symbol: 'SB2',
  },
  {
    id: 'tome_ring_bolt', label: 'Tome of Ring Bolt', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A grimoire that fires expanding rings. Grants the right to cast Ring Bolt.',
    stats: {},
    color: '#44aaff', symbol: 'RB',
  },
  {
    id: 'tome_ragdoll_slip', label: 'Tome of Ragdoll-Slip', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Causes the target to lose footing and slide.',
    color: '#3a3a1a', symbol: 'RS',
  },
  {
    id: 'tome_mirrored_dimension', label: 'Tome of Mirrored Dimension', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Flips the world horizontally for a few seconds.',
    color: '#1a2a3a', symbol: 'MD',
  },
  // ── Social / Meme Tomes ──
  {
    id: 'tome_distress_rocket', label: 'Tome of Distress Rocket', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Summons nearby allies to your position.',
    color: '#4a2a1a', symbol: 'DR',
  },
  {
    id: 'tome_ego_banner', label: 'Tome of Ego Banner', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Draws aggro with a planted banner.',
    color: '#4a4a1a', symbol: 'EB',
  },
  {
    id: 'tome_cursed_bait', label: 'Tome of Cursed Bait', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Attracts all nearby mobs to a single point.',
    color: '#1a3a1a', symbol: 'CB',
  },
  {
    id: 'tome_soul_tether', label: 'Tome of Soul Tether', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Shares damage between two tethered players.',
    color: '#2a1a3a', symbol: 'ST',
  },
  {
    id: 'tome_herd_rodeo', label: 'Tome of Herd Rodeo', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Forces nearby mobs to follow you.',
    color: '#3a3a1a', symbol: 'HR',
  },
  {
    id: 'weapon_crownsword', label: "King's Crownsword", type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'A royal crownsword for heavy melee strikes.',
    stats: { damage: 64, range: 3.6, rateOfFire: 1.1 },
    color: '#3a2a1a', symbol: 'CS',
  },
  {
    id: 'weapon_wayfarer_reis', label: "Wayfarer's Reis", type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'A wayfarer projectile rifle.',
    stats: { damage: 28, range: 38, rateOfFire: 2.2 },
    color: '#2a3a1a', symbol: 'WR',
  },
  {
    id: 'weapon_titan_breaker', label: 'Titan Breaker', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'A heavy titan-breaking melee weapon.',
    stats: { damage: 80, range: 3.2, rateOfFire: 0.8 },
    color: '#3a1a1a', symbol: 'TB',
  },
  {
    id: 'weapon_warden_stave', label: "Warden's Stave", type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'A warden fire stave.',
    stats: { damage: 22, range: 32, rateOfFire: 1.8 },
    color: '#1a2a3a', symbol: 'WS',
  },
  {
    id: 'weapon_merchant_dagger', label: "Merchant's Dagger", type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'A merchant dagger for quick strikes.',
    stats: { damage: 18, range: 2.8, rateOfFire: 2.4 },
    color: '#2a2a2a', symbol: 'MD',
  },
  // ── Client-only frontier loot ids (consolidated) ─────────────────────────
  // These eight ids were previously client-only entries in
  // FALLBACK_ITEM_CATALOG. They are promoted here so the server and client
  // share one catalog. They remain unused by server loot tables.
  {
    id: 'gold_bag', label: 'Gold Bag', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Click to toss a coin bag. Hold to charge a bigger one.',
    color: '#8a6a1f', symbol: 'GLD',
  },
  {
    id: 'bandage', label: 'Field Bandage', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 10,
    description: 'Restores 12 HP. The most reliable thing a husk can give you.',
    stats: { heal: 12 },
    color: '#2e2a20', symbol: 'BND',
  },
  {
    id: 'antivenin', label: 'Antivenin', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Cures poison. The blowgun and the bone caster both make this a priority.',
    stats: { cure: 1 },
    color: '#101c10', symbol: 'AVN',
  },
  {
    id: 'stamina_tonic', label: 'Stamina Tonic', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Movement speed for a while. Drink it before you commit.',
    stats: { moveSpeed: 0.2 },
    color: '#0c1c26', symbol: 'STN',
  },
  {
    id: 'ammo_12ga', label: '12-gauge Shells', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: 'Box of buckshot. Feeds the shotgun, the scatter gun and the auto shotgun.',
    stats: { rounds: 12 },
    color: '#241206', symbol: '12G',
  },
  {
    id: 'ammo_556', label: 'Rifle Cartridges', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: 'Bolt-action cartridges for the long guns.',
    stats: { rounds: 20 },
    color: '#161a10', symbol: '556',
  },
  {
    id: 'ammo_arrow', label: 'Bundle of Bolts', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: 'Nailgun feed.',
    stats: { rounds: 40 },
    color: '#1a1610', symbol: 'BLT',
  },
  {
    id: 'ammo_battery', label: 'Charge Cell', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: 'Projectile cell for the arc projector, the jet and the carbine.',
    stats: { rounds: 30 },
    color: '#101c2a', symbol: 'CEL',
  },
  // ── Dungeon perks (G3-T3): passive gear. Owned = active; the server
  // executes the math (chain/frost/dash/vampiric), the client only shows it.
  {
    id: 'perk_chain_lightning', label: 'Stormcoil Charm', type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Every 3rd hit chains lightning to a nearby enemy.',
    color: '#1a2a3a', symbol: '⚡',
  },
  {
    id: 'perk_frost_nova', label: 'Rimeheart Charm', type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Dashing chills nearby enemies, slowing them by half.',
    color: '#12262e', symbol: '❄',
  },
  {
    id: 'perk_dash_boots', label: 'Swiftrunner Boots', type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Dashes grant a brief dodge window.',
    color: '#2a1e12', symbol: '»',
  },
  {
    id: 'perk_vampiric_edge', label: 'Thirstbrand Charm', type: 'charm',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Kills restore 8% of your maximum health.',
    color: '#2e1216', symbol: '♥',
  },
  {
    id: 'voxel_block_pack', label: 'Voxel Block Pack', type: 'material',
    gridW: 2, gridH: 2, maxStack: 4,
    description: 'A crate of building blocks for your voxel plot.',
    color: '#24301e', symbol: '▦',
  },
  {
    id: 'hub_trophy', label: 'Hub Trophy', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'A small monument to runs survived.',
    color: '#2e2410', symbol: '♛',
  },
  ...MARATHON_CATALOG_ENTRIES,
];

/** Index of catalog by id for O(1) lookup. */
export const CATALOG_MAP = new Map<string, CatalogItem>(
  ITEM_CATALOG.map((item) => [item.id, item]),
);

/**
 * Every catalog id that counts as gold, in one place.
 *
 * Gold is an INVENTORY ITEM on both sides, not a field on `PlayerState` — the
 * client has always done it this way (`AureliaEconomyService` reads the
 * `gold_coin` stack through a narrow adapter) and the server had no currency at
 * all until quests needed to ask "can this player afford the daily".
 *
 * The four tiered ids exist so `LOOT_TABLES` can put a per-tier quantity in one
 * weighted row. They are the same money: a `loot_elite` kill rolling 400 of
 * `gold_elite` has to read as 400 gold to a balance check, or the most valuable
 * money in the game is invisible to the one thing that spends it.
 *
 * So this list is the authority, and a balance is the SUM of every stack whose id
 * appears here. Adding a new gold denomination means adding it here, not adding
 * another `startsWith('gold')` at the call site — a prefix test would also admit
 * `goldsmith_contract`, which is a quest item, not a wage.
 *
 * FIVE entries, and the count is load-bearing: a test asserts that every id here
 * exists in `ITEM_CATALOG`, so adding an id to this list without adding the item
 * would fail loudly rather than read a player as broke.
 *
 * RESOLVED 2026-10-02, in two parts. The stack cap was the server's outlier and
 * moved 99 → 999 (see the `gold_coin` entry above). And the client no longer reads
 * gold through a single id: `AureliaEconomyService.GOLD_ITEM_IDS` mirrors this
 * list and `getGold()` sums across all five, so the HUD and vendor prices agree
 * with the server on the same inventory.
 *
 * This list and that mirror are the pair, and nothing enforces that they stay in
 * step: they are separate packages with separate build targets, and
 * `FrontierLootCatalogSuite` checks ids only — never fields or lists. Stated here
 * as loudly as it can be.
 */
/**
 * Every catalog id that counts as gold, and the membership test for it.
 *
 * RE-EXPORTED from `packages/shared-contracts/src/gameplay/frontier-gold.ts`.
 *
 * This list used to be spelled out here and MIRRORED in the client's
 * `AureliaEconomyService`, and both files said in as many words that they had to
 * stay in step and that nothing enforced it. They were kept in step by being
 * equal, which is not a property — it is a coincidence with a long life, and the
 * failure it hides is a split brain on one balance: the server credits and prices
 * a denomination the client does not recognise, so the HUD reads `GOLD 0` and
 * every vendor row says "Need more gold".
 *
 * Both sides now import one list, and `test/shared/frontierGoldVocabulary.test.ts`
 * fails if the client and the server ever resolve to different arrays. See that
 * file's header for the bug this vocabulary already caused once.
 *
 * This module still owns the per-item `maxStack` rows above, including the
 * 99 → 999 reconciliation, because a stack cap belongs to the catalogue entry
 * rather than to the vocabulary.
 */