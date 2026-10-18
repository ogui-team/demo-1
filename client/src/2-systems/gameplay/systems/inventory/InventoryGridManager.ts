/**
 * InventoryGridManager (client-side)
 *
 * Manages the local copy of the player's grid inventory and provides
 * methods to mutate it (move, equip, drop, give) via the server REST API.
 *
 * Persistence and authoritative validation happen on the server.
 * Client-side moves are applied optimistically and reverted if the server
 * returns a rejection (409 / non-ok status).
 *
 * Also handles WebSocket messages (INVENTORY_SYNC) pushed by the server
 * so multiplayer item events (pickups, trades etc.) propagate in real time.
 *
 * Usage:
 *   const mgr = new InventoryGridManager();
 *   await mgr.init(playerId);
 *   mgr.onChange(inv => console.log(inv));
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  isGoldItemId,
  kindFitsSlot,
  normalizeEquipment,
  slotsForKind,
  type EquipmentKind,
  type EquipmentMap,
  type EquipmentSlot,
  type ItemCategory,
} from '@shared/contracts';

// ─── Gold: a counter, not a cell ──────────────────────────────────────────────
//
// Gold is a NUMBER on the player, and it has been an inventory ITEM for as long
// as this manager has existed. That was the whole bug: the frontier gold drop
// table credits 8-26 coins per husk, every kill fires an inventory change, and a
// currency that lives in cells spends the player's bag rows on being a wallet.
// Nine kills filled a third of the grid with nine one-cell gold stacks, and the
// one thing a currency must never do is compete with loot for space.
//
// What replaces it is a single integer balance on the manager. Every gold
// denomination reads and writes that number, because `gold_small` and
// `gold_elite` are one currency expressed in five row sizes — which is what the
// server's own `GoldBalance` has always said. `countItem(gold_id)` therefore
// returns the BALANCE for any gold id, and `addItem`/`removeItem` on a gold id
// credit and debit it.
//
// THE MIGRATION IS A SWEEP, NOT A FIELD.
// The server still credits gold as item rows, so the rows keep arriving on
// `INVENTORY_SYNC`. `_absorbGoldIntoBalance` runs on every notify and converts
// whatever is sitting in the grid into the balance, so the invariant holds on
// BOTH sides: the grid never *holds* gold, and the counter never loses the gold
// the server paid. A row that arrives is money that was just earned; a row that
// is not there is money already moved. Neither is a loss.

/** Convert a gold-denominated row into coins. Floor, always: a 0.4-coin row is a bug. */
function goldRowCoins(item: { quantity: number }): number {
  const quantity = Number(item.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return 0;
  return Math.floor(quantity);
}

// ─── Where a dropped item leaves the player ───────────────────────────────────
//
// INV-003. These are the numbers the ticket specifies, named because a reader
// needs to be able to find them and a caller needs to be able to reason about
// them without re-deriving them from the expression they appear in.
//
// 1.5 m forward: about an arm's length past the hands, so the item clears the
// player's own collision volume instead of appearing inside it. +0.5 y: half a
// metre above the capsule's centre, which puts it above the feet and below the
// eye, i.e. at hand height for a 1.8 m player. IMPULSE: 2.6 m/s along forward —
// enough to travel visibly over the ~0.35 s the physics settle takes, small
// enough that it never leaves the room.

/** How far in front of the player a dropped item lands. */
const DROP_FORWARD_DISTANCE = 1.5;

/** How far above the player's origin (their capsule centre) the item lands. */
const DROP_HEIGHT_ABOVE_ORIGIN = 0.5;

/** Forward speed of a dropped item, m/s. Horizontal only — see `resolveDropImpulse`. */
const DROP_IMPULSE_FORWARD = 2.6;


/**
 * The offline item catalog.
 *
 * Exported for `FrontierLootCatalogSuite`, which resolves every drop-table id
 * against it. That check has to reach the raw list rather than a manager's
 * merged catalog: a server-backed session can legitimately contain items this
 * table never declared, so testing against it would pass for the wrong reason.
 */
export const FALLBACK_ITEM_CATALOG: ItemInfo[] = [
  // â”€â”€ Grind economy: charms, materials, runes (added 2026-10-09) â”€â”€
  //
  // Mirrored in the server's `itemCatalog.ts`, which is the
  // authority a pickup credits against; `FrontierLootCatalogSuite`
  // and `ItemCatalog.test.ts` are the two guards that keep the
  // copies from drifting. Definitions (sizes, bonuses) live in
  // `@shared/contracts` â€” `frontier-items.ts` â€” so a charm means
  // the same thing to the server that rolls it and the client
  // that renders it.
  //
  // Charms occupy their charm size (small 1Ã—1, large 1Ã—2, grand
  // 1Ã—3) and never stack. Materials stack, because a shard economy
  // that needed one cell per shard would be an inventory of shards
  // and nothing else.
  {
    id: 'charm_hunters_tooth',
    label: "Hunter's Tooth",
    type: 'charm',
    gridW: 1,
    gridH: 1,
    maxStack: 1,
    description: '+20% damage against decay husks.',
    color: '#2e1a10',
    symbol: 'HTO',
  },
  {
    id: 'charm_pilgrims_mark',
    label: "Pilgrim's Mark",
    type: 'charm',
    gridW: 1,
    gridH: 1,
    maxStack: 1,
    description: '+10% experience from kills.',
    color: '#1a2e1a',
    symbol: 'PMK',
  },
  {
    id: 'charm_black_iron_fragment',
    label: 'Black-Iron Fragment',
    type: 'charm',
    gridW: 1,
    gridH: 1,
    maxStack: 1,
    description: '+15% weapon stability and recoil control.',
    color: '#14141a',
    symbol: 'BIF',
  },
  {
    id: 'charm_ashen_heart',
    label: 'Ashen Heart',
    type: 'charm',
    gridW: 1,
    gridH: 1,
    maxStack: 1,
    description: '+20% fire resistance. -5% maximum health.',
    color: '#2e1414',
    symbol: 'ASH',
  },
  {
    id: 'charm_fortune_seal',
    label: 'Fortune Seal',
    type: 'charm',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: '+10% material yield from kills.',
    color: '#2e2a10',
    symbol: 'FSE',
  },
  {
    id: 'charm_martyrs_token',
    label: "Martyr's Token",
    type: 'charm',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: '+25% damage while below 35% maximum health.',
    color: '#281420',
    symbol: 'MTK',
  },
  {
    id: 'charm_hollow_eye',
    label: 'Hollow Eye',
    type: 'charm',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: '+8% critical chance. -10% maximum health.',
    color: '#181828',
    symbol: 'HEY',
  },
  {
    id: 'charm_ancient_sigil',
    label: 'Ancient Sigil',
    type: 'charm',
    gridW: 1,
    gridH: 3,
    maxStack: 1,
    description: 'Grants the affixes of the Ox and of the Lion.',
    color: '#2e2405',
    symbol: 'ASG',
  },
  {
    id: 'material_tempering_shard',
    label: 'Tempering Shard',
    type: 'material',
    gridW: 1,
    gridH: 1,
    maxStack: 20,
    description: 'Every enhancement attempt above +3 consumes one.',
    color: '#241a10',
    symbol: 'TSH',
  },
  // ── The gold bag (FEAT-001) ─────────────────────────────────────────────
  //
  // A TOOL, not currency. The distinction is the whole reason it can sit in a
  // slot at all: gold is a counter and never enters a cell (ECO-001), but what a
  // player throws is an object they carry. `ToolbarSystem.isEligibleToolbarItem`
  // admits `misc` and this is `misc`, so it lands in a cell with no change to the
  // toolbar's filter.
  //
  // `maxStack: 1`, and not because a second bag would be a problem — it never
  // decrements, since a throw spends GOLD from the counter and the bag is only
  // the tool. A stack that counted uses would make the mechanic disappear after
  // five throws with no way to get another one.
  {
    id: 'gold_bag',
    label: 'Gold Bag',
    type: 'misc',
    gridW: 1,
    gridH: 1,
    maxStack: 1,
    description: 'Click to toss a coin bag. Hold to charge a bigger one.',
    color: '#8a6a1f',
    symbol: 'GLD',
  },
  {
    id: 'material_wardstone',
    label: 'Wardstone',
    type: 'material',
    gridW: 1,
    gridH: 1,
    maxStack: 10,
    description: 'Protects ONE enhancement attempt from corruption.',
    color: '#1a2030',
    symbol: 'WST',
  },
  {
    id: 'material_purification_seal',
    label: 'Purification Seal',
    type: 'material',
    gridW: 1,
    gridH: 1,
    maxStack: 5,
    description: 'Cleanses a corrupted item. Rare, and never cheap.',
    color: '#20301a',
    symbol: 'PSE',
  },
  {
    id: 'material_catalyst',
    label: 'Catalyst',
    type: 'material',
    gridW: 1,
    gridH: 1,
    maxStack: 10,
    description: '+15% success chance on one enhancement attempt.',
    color: '#2e1a2e',
    symbol: 'CAT',
  },
  {
    id: 'material_soulstone',
    label: 'Soulstone',
    type: 'material',
    gridW: 1,
    gridH: 1,
    maxStack: 5,
    description: 'A guaranteed +1. Fused from a Tempering Shard and a Wardstone.',
    color: '#2e2e10',
    symbol: 'SSL',
  },
  {
    id: 'rune_elemental',
    label: 'Elemental Rune',
    type: 'rune',
    gridW: 1,
    gridH: 1,
    maxStack: 5,
    description: 'Sockets elemental damage onto a weapon.',
    color: '#102028',
    symbol: 'ELR',
  },
  {
    id: 'rune_recoil',
    label: 'Recoil Mod',
    type: 'rune',
    gridW: 1,
    gridH: 1,
    maxStack: 5,
    description: 'Sockets recoil control onto a weapon.',
    color: '#181820',
    symbol: 'RCL',
  },
  {
    id: 'rune_lifesteal',
    label: 'Lifesteal Inscription',
    type: 'rune',
    gridW: 1,
    gridH: 1,
    maxStack: 5,
    description: 'Sockets lifesteal onto a weapon.',
    color: '#281018',
    symbol: 'LFS',
  },
  {
    id: 'weapon_pistol',
    label: 'Pistol',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 1,
    maxStack: 1,
    description: '9 mm sidearm.',
    color: '#101828',
    symbol: 'PST',
    stats: { damage: 20, range: 30, rateOfFire: 3 },
  },
  {
    id: 'weapon_smg',
    label: 'SMG',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Fast-firing close-range combat weapon.',
    color: '#101820',
    symbol: 'SMG',
    stats: { damage: 17, range: 70, rateOfFire: 11 },
  },
  {
    id: 'weapon_rifle_ar',
    label: 'Assault Rifle',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'Drift Bomb attacker rifle loadout.',
    color: '#0c1820',
    symbol: 'RFL',
    stats: { damage: 35, range: 60, rateOfFire: 8 },
  },
  {
    id: 'weapon_macuahuitl',
    label: 'Macuahuitl',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 1,
    maxStack: 1,
    description: 'Volcanic-edged ritual blade for brutal close combat.',
    color: '#24120d',
    symbol: 'MAC',
    stats: { damage: 52, range: 3, rateOfFire: 1 },
  },
  {
    id: 'weapon_flareGun',
    label: 'Flare Gun',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Incendiary signal sidearm that spits burning rounds.',
    color: '#2a1408',
    symbol: 'FLR',
    stats: { damage: 40, range: 22, rateOfFire: 1 },
  },
  {
    id: 'weapon_grenadeLauncher',
    label: 'Grenade Launcher',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 3,
    gridH: 3,
    maxStack: 1,
    description: 'Lobs an arcing explosive. Heavy, slow, and decisive.',
    color: '#201208',
    symbol: 'GRL',
    stats: { damage: 85, range: 24, rateOfFire: 0.75 },
  },
  {
    id: 'weapon_spiritSwarmStaff',
    label: 'Spirit-Swarm Staff',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 3,
    maxStack: 1,
    description: 'Hex staff that releases spiteful swarms through the canopy.',
    color: '#162212',
    symbol: 'SWS',
    stats: { damage: 28, range: 16, rateOfFire: 2 },
  },
  {
    id: 'weapon_poisonBlowgun',
    label: 'Poison Blowgun',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 1,
    maxStack: 1,
    description: 'Silent toxin launcher favored by the jungle stalkers.',
    color: '#102016',
    symbol: 'PBG',
    stats: { damage: 19, range: 140, rateOfFire: 3 },
  },
  {
    id: 'weapon_knife',
    label: 'Combat Knife',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Silent melee weapon.',
    color: '#101a1a',
    symbol: 'KNF',
    stats: { damage: 45, range: 1, rateOfFire: 2 },
  },
  {
    id: 'weapon_shortsword',
    label: 'Frontier Shortsword',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 3,
    maxStack: 1,
    description: 'Balanced one-handed blade. Reliable in close quarters.',
    color: '#2a3038',
    symbol: 'SWD',
    stats: { damage: 34, range: 3, rateOfFire: 1.8 },
  },
  {
    id: 'weapon_longsword',
    label: 'Crown Longsword',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 4,
    maxStack: 1,
    description: 'Heavy two-handed blade with reach and weight behind it.',
    color: '#32333a',
    symbol: 'LNG',
    stats: { damage: 58, range: 3.6, rateOfFire: 1.1 },
  },
  {
    id: 'weapon_shotgun',
    label: 'Shotgun',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'Close-range breaching gun. Eight pellets, one trigger pull.',
    color: '#1c1408',
    symbol: 'SHT',
    stats: { damage: 14, range: 34, rateOfFire: 0.95 },
  },
  {
    id: 'weapon_burstRifle',
    label: 'Burst Rifle',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 2,
    maxStack: 1,
    description: 'Three-round burst repeater.',
    color: '#161610',
    symbol: 'BST',
    stats: { damage: 16, range: 130, rateOfFire: 3 },
  },
  {
    id: 'gold_coin',
    label: 'Gold Coin',
    // `'misc'`, which is what the SERVER catalog already says for this id
    // (`server/src/data/itemCatalog.ts`). It was `'currency'` here, which is not
    // a member of `ItemCategory` at all â€” so the offline fallback catalog and the
    // server-served catalog disagreed about the same item, and the value the
    // client shipped offline was one the type system had never accepted.
    //
    // Nothing branched on the literal `'currency'`, so the only place it was ever
    // excluded was `ToolbarSystem`'s allowlist, which admits only `weapon | misc`.
    // That made "gold never sits in the hotbar" true by accident, off an invalid
    // value, rather than by a decision anywhere. The exclusion is now stated
    // explicitly there instead, so it survives this correction.
    type: 'misc',
    gridW: 1,
    gridH: 1,
    maxStack: 999,
    description: 'Crown currency. Enemies drop it; vendors take it.',
    color: '#3a2c05',
    symbol: 'GLD',
  },
  {
    // Aurelia Frontier (Milestone 3). Consumed by FrontierAlchemySystem on
    // every +roll, and dropped by Elite Champions, so it must exist in the
    // catalog or the drop silently fails and the smith becomes unusable.
    id: 'frontier_elixir',
    label: 'Refinement Elixir',
    type: 'consumable',
    gridW: 1,
    gridH: 1,
    maxStack: 20,
    description: 'Consumed by the smith when attempting a +roll. Elite champions carry them.',
    color: '#1d2b3a',
    symbol: 'ELX',
  },
  {
    id: 'physgun_tool',
    label: 'Physics Gun',
    type: 'misc',
    gridW: 2,
    gridH: 1,
    maxStack: 1,
    description: 'Gravity manipulation tool.',
    color: '#081828',
    symbol: 'PHY',
  },
  {
    id: 'drift_bomb_device',
    label: 'Drift Bomb',
    type: 'misc',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Objective device carried by attackers and planted at the site.',
    color: '#281808',
    symbol: 'BMB',
  },
  {
    id: 'health_small',
    label: 'Health Pack',
    type: 'consumable',
    gridW: 1,
    gridH: 1,
    maxStack: 3,
    description: 'Restores 25 HP.',
    color: '#2e1010',
    symbol: 'HP',
    stats: { heal: 25 },
  },
  {
    id: 'health_potion_sm',
    label: 'Health Potion',
    type: 'consumable',
    gridW: 1,
    gridH: 2,
    maxStack: 3,
    description: 'Restores 25 HP.',
    color: '#2e0808',
    symbol: 'HP',
    stats: { heal: 25 },
  },
  {
    id: 'stim_pack',
    label: 'Stim Pack',
    type: 'consumable',
    gridW: 1,
    gridH: 1,
    maxStack: 4,
    description: 'Restores 10 HP.',
    color: '#3a1020',
    symbol: 'STM',
    stats: { heal: 10 },
  },
  {
    id: 'ammo_9mm',
    label: '9mm Rounds',
    type: 'ammo',
    gridW: 1,
    gridH: 1,
    maxStack: 4,
    description: '15-round box of 9 mm ammo.',
    color: '#1e180a',
    symbol: '9MM',
    stats: { rounds: 15 },
  },
  {
    id: 'debug_fireball',
    label: 'Fireball Tome',
    type: 'misc',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Spellbook that grants a volatile fireball cast.',
    color: '#7a1d05',
    symbol: 'FBL',
    stats: { damage: 56, range: 30 },
  },

  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
  // LOOT EXPANSION â€” grid twins for the second weapon generation in
  // `WEAPON_PRESETS` (packages/shared-contracts/src/gameplay/weapons.ts).
  //
  // A PRESET WITHOUT A TWIN HERE IS UNREACHABLE. The two catalogs are separate
  // and disagree about naming: this one prefixes every weapon `weapon_`, the
  // preset keys are bare. `resolveCombatWeaponKey` reconciles the two by
  // stripping the prefix â€” which is why the ids below are the preset key
  // verbatim after `weapon_`, with no spelling fixes and no exceptions. The
  // legacy entries above (`weapon_rifle_ar`, `weapon_flareGun`,
  // `weapon_spiritSwarmStaff`, `weapon_poisonBlowgun`) are the ones that DO
  // disagree, and two of them are already aliased to keep the toolbar working.
  // Do not add a third.
  //
  // `stats` here is display only â€” the damage the inventory panel shows, and
  // nothing the firing code reads. `WeaponSystem` resolves the real numbers from
  // the preset, so the two blocks are expected to agree and are not linked.
  // `rateOfFire` is in shots per second, matching the preset's `fireRate`.

  // â”€â”€ Sidearms â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  {
    id: 'weapon_revolver',
    label: 'Ironback Revolver',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Six heavy rounds. Hits like a longsword, reloads like a siege.',
    color: '#2a2118',
    symbol: 'RVL',
    stats: { damage: 46, range: 34, rateOfFire: 1.6 },
  },
  {
    id: 'weapon_machinePistol',
    label: 'Bolt Machine Pistol',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Nine rounds a second, one press at a time.',
    color: '#1a1c22',
    symbol: 'MP',
    stats: { damage: 12, range: 26, rateOfFire: 9 },
  },

  // â”€â”€ Long guns â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  {
    id: 'weapon_repeater',
    label: 'Longbranch Repeater',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 2,
    maxStack: 1,
    description: 'Slow lever action with a hard single-shot punch.',
    color: '#1c1810',
    symbol: 'RPT',
    stats: { damage: 40, range: 90, rateOfFire: 2.2 },
  },
  {
    id: 'weapon_marksmanRifle',
    label: 'Longsight Marksman',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 2,
    maxStack: 1,
    description: 'Reaches the far ridge. Takes a second to think about it.',
    color: '#141c1c',
    symbol: 'MSR',
    stats: { damage: 72, range: 140, rateOfFire: 0.8 },
  },
  {
    id: 'weapon_scatterGun',
    label: 'Scatter Gun',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 2,
    maxStack: 1,
    description: 'Nine pellets, useless past a corridor.',
    color: '#1e1408',
    symbol: 'SCG',
    stats: { damage: 12, range: 22, rateOfFire: 0.85 },
  },
  {
    id: 'weapon_autoShotgun',
    label: 'Sundown Auto Shotgun',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 2,
    maxStack: 1,
    description: 'Full auto at contact range. Bring it to a doorway, not a field.',
    color: '#221407',
    symbol: 'ASG',
    stats: { damage: 9, range: 20, rateOfFire: 2.4 },
  },
  {
    id: 'weapon_nailgun',
    label: 'Bonewright Nailgun',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 2,
    maxStack: 1,
    description: 'Physical nails. They travel, so you have to lead.',
    color: '#221a10',
    symbol: 'NLG',
    stats: { damage: 14, range: 60, rateOfFire: 4 },
  },

  // â”€â”€ Exotic â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  {
    id: 'weapon_arcProjector',
    label: 'Arc Projector',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 3,
    gridH: 3,
    maxStack: 1,
    description: 'Cracks between targets. Answer to a pack, not to a champion.',
    color: '#0e1a2a',
    symbol: 'ARC',
    stats: { damage: 32, range: 55, rateOfFire: 2.2 },
  },
  {
    id: 'weapon_flamethrower',
    label: 'Ember Jet',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 3,
    maxStack: 1,
    description: 'Fourteen bursts a second that all go the same way. Stand still.',
    color: '#2a1206',
    symbol: 'EMB',
    stats: { damage: 8, range: 16, rateOfFire: 14 },
  },
  {
    id: 'weapon_plasmaCarbine',
    label: 'Plasma Carbine',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 4,
    gridH: 2,
    maxStack: 1,
    description: 'Automatic energy fire that detonates on contact.',
    color: '#101a2a',
    symbol: 'PLA',
    stats: { damage: 38, range: 50, rateOfFire: 3.1 },
  },

  // â”€â”€ Blades â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  {
    id: 'weapon_warScythe',
    label: 'War Scythe',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 4,
    maxStack: 1,
    description: 'Longest reach in the pool. Decides which fights you can join.',
    color: '#1a2018',
    symbol: 'SCY',
    stats: { damage: 54, range: 4.0, rateOfFire: 1.35 },
  },
  {
    id: 'weapon_glaive',
    label: 'Ritual Glaive',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 4,
    maxStack: 1,
    description: 'Reach and speed traded evenly against the longer blades.',
    color: '#201a1c',
    symbol: 'GLV',
    stats: { damage: 44, range: 3.8, rateOfFire: 1.6 },
  },
  {
    id: 'weapon_stoneHammer',
    label: 'Basalt Maul',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'Heaviest single strike in the frontier. Almost one a second.',
    color: '#1a1a1c',
    symbol: 'MAU',
    stats: { damage: 82, range: 3.0, rateOfFire: 0.72 },
  },
  {
    id: 'weapon_karambit',
    label: 'Serrated Karambit',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Fastest thing in melee range, if you can keep pressing it.',
    color: '#201418',
    symbol: 'KRB',
    stats: { damage: 26, range: 2.6, rateOfFire: 3.4 },
  },
  {
    id: 'weapon_boneCudgel',
    label: 'Bone Cudgel',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'Heavy, blunt and cheap. The blade you stop hesitating over.',
    color: '#1e1c16',
    symbol: 'BNC',
    stats: { damage: 36, range: 2.9, rateOfFire: 2.0 },
  },

  // â”€â”€ Casters â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  {
    id: 'weapon_spiritLantern',
    label: 'Spirit Lantern',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Throws a will-o-the-wisp that bursts in a bloom.',
    color: '#16221a',
    symbol: 'LNT',
    stats: { damage: 34, range: 30, rateOfFire: 1.9 },
  },

  // â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
  // CONSUMABLES AND AMMUNITION
  //
  // These are the reason a husk drop matters. A husk cannot hand out a weapon â€”
  // that would flatten the archetype economy â€” so the ordinary kill's contribution
  // is supplies: a bandage, a bigger bottle, or a box of the exact caliber the
  // thing in your hand is chambered for. Every id here is in
  // `FRONTIER_CONSUMABLE_DROP_TABLE`.
  //
  // `type: 'ammo'` is a real fourth value here and the toolbar deliberately
  // excludes it: a stack of shells in a slot you are holding is a slot that
  // "holds" something with no held state. Ammunition is consumed by reloading,
  // not by pressing the button.

  {
    id: 'bandage',
    label: 'Field Bandage',
    type: 'consumable',
    gridW: 1,
    gridH: 1,
    maxStack: 10,
    description: 'Restores 12 HP. The most reliable thing a husk can give you.',
    color: '#2e2a20',
    symbol: 'BND',
    stats: { heal: 12 },
  },
  {
    id: 'health_potion_lg',
    label: 'Field Poultice',
    type: 'consumable',
    gridW: 1,
    gridH: 2,
    maxStack: 2,
    description: 'Restores 60 HP. Heavy, slow to use, worth carrying.',
    color: '#2e0808',
    symbol: 'POU',
    stats: { heal: 60 },
  },
  {
    id: 'antivenin',
    label: 'Antivenin',
    type: 'consumable',
    gridW: 1,
    gridH: 1,
    maxStack: 5,
    description: 'Cures poison. The blowgun and the bone caster both make this a priority.',
    color: '#101c10',
    symbol: 'AVN',
    stats: { cure: 1 },
  },
  {
    id: 'stamina_tonic',
    label: 'Stamina Tonic',
    type: 'consumable',
    gridW: 1,
    gridH: 1,
    maxStack: 5,
    description: 'Movement speed for a while. Drink it before you commit.',
    color: '#0c1c26',
    symbol: 'STN',
    stats: { moveSpeed: 0.2 },
  },
  {
    id: 'ammo_12ga',
    label: '12-gauge Shells',
    type: 'ammo',
    gridW: 1,
    gridH: 1,
    maxStack: 6,
    description: 'Box of buckshot. Feeds the shotgun, the scatter gun and the auto shotgun.',
    color: '#241206',
    symbol: '12G',
    stats: { rounds: 12 },
  },
  {
    id: 'ammo_556',
    label: 'Rifle Cartridges',
    type: 'ammo',
    gridW: 1,
    gridH: 1,
    maxStack: 6,
    description: 'Bolt-action cartridges for the long guns.',
    color: '#161a10',
    symbol: '556',
    stats: { rounds: 20 },
  },
  {
    id: 'ammo_arrow',
    label: 'Bundle of Bolts',
    type: 'ammo',
    gridW: 1,
    gridH: 1,
    maxStack: 6,
    description: 'Nailgun feed.',
    color: '#1a1610',
    symbol: 'BLT',
    stats: { rounds: 40 },
  },
  {
    id: 'ammo_battery',
    label: 'Charge Cell',
    type: 'ammo',
    gridW: 1,
    gridH: 1,
    maxStack: 6,
    description: 'Projectile cell for the arc projector, the jet and the carbine.',
    color: '#101c2a',
    symbol: 'CEL',
    stats: { rounds: 30 },
  },

  // â”€â”€ Armor â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Mirrors `server/src/data/itemCatalog.ts` exactly, `equipment` field
  // included. `FrontierLootCatalogSuite` checks that the ids agree; it cannot
  // check that the FIELDS agree, because two catalogs that differ in a stat is
  // a balance drift nobody notices until someone plays both.
  {
    id: 'armor_vest', label: 'Kevlar Vest', type: 'armor', equipment: 'armor',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Ballistic vest. +50 armor points.',
    color: '#0c0c1e', symbol: 'VES',
    stats: { armor: 50 },
  },
  {
    id: 'armor_helmet', label: 'Helmet', type: 'armor', equipment: 'helm',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Ballistic helmet. +20 armor points.',
    color: '#0c0c1e', symbol: 'HLM',
    stats: { armor: 20 },
  },
  {
    id: 'armor_boots', label: 'Iron Greaves', type: 'armor', equipment: 'boots',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Plated boots. +14 armor, +8% move speed.',
    color: '#14101c', symbol: 'BOT',
    stats: { armor: 14, moveSpeed: 8 },
  },
  {
    id: 'armor_gloves', label: 'Smithing Gauntlets', type: 'armor', equipment: 'gloves',
    gridW: 2, gridH: 2, maxStack: 1,
    description: 'Heavy leather. +12 armor, +6 strength.',
    color: '#1c1408', symbol: 'GLV',
    stats: { armor: 12, strength: 6 },
  },
  {
    id: 'armor_belt', label: 'Girdle of the Watch', type: 'armor', equipment: 'belt',
    gridW: 2, gridH: 1, maxStack: 1,
    description: 'A reinforced girdle. +10 armor, +10 vitality.',
    color: '#181008', symbol: 'BLT',
    stats: { armor: 10, vitality: 10 },
  },
  {
    id: 'amulet_wolf', label: 'Wolf-Amulet', type: 'armor', equipment: 'amulet',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'A cold wolf carved in bone. +9 strength, +9 dexterity.',
    color: '#1a1a10', symbol: 'WLF',
    stats: { strength: 9, dexterity: 9 },
  },
  {
    id: 'ring_maw', label: 'Ring of the Maw', type: 'armor', equipment: 'ring',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'A plain iron band. +7 strength, +7 dexterity.',
    color: '#20180c', symbol: 'RNG',
    stats: { strength: 7, dexterity: 7 },
  },

  // ── The Downs arsenal ──────────────────────────────────────────────────────
  // Twelve classes built on the bundle's weapon models. `stats` mirrors the
  // preset exactly — damage, reach and rate of fire are the three numbers the
  // catalogue, the drop table's weights and the presentation profile all read,
  // so a disagreement between them is a UI that lies about what you are holding.
  // Tiered by REACH in the drop table: the dagger and the halberd are not the
  // same kind of good and must not be equally likely.
  {
    id: 'weapon_shortswordDawn',
    label: 'Dawnbreaker Shortsword',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 3,
    maxStack: 1,
    description: 'Quick, light and honest. The blade you stop thinking about.',
    color: '#c8ccd4',
    symbol: 'DSS',
    stats: { damage: 32, range: 2.9, rateOfFire: 2 },
  },
  {
    id: 'weapon_bastardSword',
    label: 'Eclipse Bastard Sword',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 4,
    maxStack: 1,
    description: 'A hand and a half of reach and no apology for the weight.',
    color: '#8e97a3',
    symbol: 'BSS',
    stats: { damage: 54, range: 3.5, rateOfFire: 1.25 },
  },
  {
    id: 'weapon_runicAxe',
    label: 'Runic Cleaver',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'Etched with something that hums when it is swung.',
    color: '#6f6a5e',
    symbol: 'RAX',
    stats: { damage: 46, range: 3.1, rateOfFire: 1.5 },
  },
  {
    id: 'weapon_fireStaff',
    label: 'Cenote Fire Staff',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 3,
    maxStack: 1,
    description: 'Casts, splashes, and does not care who is standing behind.',
    color: '#6b3a24',
    symbol: 'CFS',
    stats: { damage: 30, range: 26, rateOfFire: 1.45 },
  },
  {
    id: 'weapon_soulLanternMace',
    label: 'Soul-Lantern Mace',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'The lantern does not go out, and it is not holding a candle.',
    color: '#3a4a52',
    symbol: 'SLM',
    stats: { damage: 48, range: 3.3, rateOfFire: 1.4 },
  },
  {
    id: 'weapon_halberdEclipse',
    label: 'Halberd of the Eclipse',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 4,
    maxStack: 1,
    description: 'The longest reach on the frontier, and the slowest thank-you.',
    color: '#5b6470',
    symbol: 'HLB',
    stats: { damage: 58, range: 4.4, rateOfFire: 0.95 },
  },
  {
    id: 'weapon_warHammer',
    label: 'Jawbreaker War Hammer',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'Less a weapon than an argument settled early.',
    color: '#57514a',
    symbol: 'WHM',
    stats: { damage: 48, range: 3.2, rateOfFire: 0.85 },
  },
  {
    id: 'weapon_jadeDagger',
    label: 'Wavy Jade Kris',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Fast enough that the range stops mattering.',
    color: '#2f6b52',
    symbol: 'JKR',
    stats: { damage: 22, range: 2.1, rateOfFire: 2.9 },
  },
  {
    id: 'weapon_cenoteScythe',
    label: 'Cenote Jade Scythe',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 4,
    maxStack: 1,
    description: 'Reaches over a guard and takes what is behind it.',
    color: '#3f6b58',
    symbol: 'SCY',
    stats: { damage: 44, range: 3.9, rateOfFire: 1.35 },
  },
  {
    id: 'weapon_sunDiscGlaive',
    label: 'Sun-Disc Glaive',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 4,
    maxStack: 1,
    description: 'A disc of bright metal on a long, patient shaft.',
    color: '#6b6a3f',
    symbol: 'GLV',
    stats: { damage: 50, range: 4.1, rateOfFire: 1.15 },
  },
  {
    id: 'weapon_jungleCrossbow',
    label: 'Jungle Repeater Crossbow',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 3,
    gridH: 2,
    maxStack: 1,
    description: 'Six shots before you have to think about reloading.',
    color: '#3f4a3a',
    symbol: 'JCB',
    stats: { damage: 38, range: 4.6, rateOfFire: 1.55 },
  },
  {
    id: 'weapon_quetzalBow',
    label: 'Quetzal Recurve Bow',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'The only thing here that answers a problem before it arrives.',
    color: '#4f5a3a',
    symbol: 'QTB',
    stats: { damage: 42, range: 30, rateOfFire: 1.2 },
  },
  {
    id: 'weapon_longbow',
    label: 'Longbow',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 3,
    maxStack: 1,
    description: 'Heavy draw, longer reach. The archer\'s commit weapon.',
    color: '#2d3a2a',
    symbol: 'LGB',
    stats: { damage: 52, range: 46, rateOfFire: 1 },
  },
  {
    id: 'weapon_recurveBow',
    label: 'Recurve Bow',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Fast draw, lighter punch. Skirmisher\'s choice.',
    color: '#3a4a2d',
    symbol: 'RCB',
    stats: { damage: 30, range: 26, rateOfFire: 2 },
  },
  {
    id: 'weapon_duelingPistol',
    label: 'Dueling Pistol',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 1,
    maxStack: 1,
    description: 'Semi-auto sidearm. Fast aim, small mag, quick reload.',
    color: '#182818',
    symbol: 'DPL',
    stats: { damage: 18, range: 22, rateOfFire: 2 },
  },
  {
    id: 'weapon_scimitar',
    label: 'Scimitar',
    type: 'weapon',
    equipment: 'weapon',
    gridW: 2,
    gridH: 3,
    maxStack: 1,
    description: 'Throws a will-o-the-wisp that bursts in a bloom.',
    color: '#16221a',
    symbol: 'LNT',
    stats: { damage: 34, range: 30, rateOfFire: 1.9 },
  },

  // ── Skill Tomes (mirrored from server itemCatalog.ts) ─────────────────────
  {
    id: 'tome_fireball', label: 'Tome of Fireball', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A scorched leather book. Grants the right to cast Fireball.',
    color: '#4a1a1a', symbol: 'FB',
  },
  {
    id: 'tome_storm', label: 'Tome of Storm', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pages humming with static. Grants the right to cast Storm.',
    color: '#1a2a4a', symbol: 'ST',
  },
  {
    id: 'tome_shadow_clone', label: 'Tome of Shadow Clone', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Ink-black pages that seem to move. Grants the right to cast Shadow Clone.',
    color: '#1a1a2a', symbol: 'SC',
  },
  {
    id: 'tome_poison_seed', label: 'Tome of Poison Seed', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A seed pressed between parchment. Grants the right to cast Poison Seed.',
    color: '#1a3a1a', symbol: 'PS',
  },
  {
    id: 'tome_laser_bolt', label: 'Tome of Laser Bolt', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A prism-bound treatise. Grants the right to cast Laser Bolt.',
    color: '#3a1a4a', symbol: 'LB',
  },
  {
    id: 'tome_root_grasp', label: 'Tome of Root Grasp', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Roots woven into vellum. Grants the right to cast Root Grasp.',
    color: '#2a3a1a', symbol: 'RG',
  },
  {
    id: 'tome_snowstorm', label: 'Tome of Snowstorm', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Frost-rimed pages. Grants the right to cast Snowstorm.',
    color: '#1a3a4a', symbol: 'SS',
  },
  {
    id: 'tome_spirit_walk', label: 'Tome of Spirit Walk', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Translucent vellum that fades at the edges. Grants the right to cast Spirit Walk.',
    color: '#3a1a3a', symbol: 'SW',
  },
  {
    id: 'tome_curse_of_one', label: 'Tome of Curse of One', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A single page written in blood. Grants the right to cast Curse of One.',
    color: '#4a0a0a', symbol: 'CO',
  },
  {
    id: 'tome_frost_nova', label: 'Tome of Frost Nova', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Ice-rimed vellum that crackles when touched. Grants the right to cast Frost Nova.',
    color: '#1a3a4a', symbol: 'FN',
  },
  {
    id: 'tome_arc_lightning', label: 'Tome of Arc Lightning', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pages that crackle with stored lightning. Grants the right to cast Arc Lightning.',
    color: '#1a2a4a', symbol: 'AL',
  },
  {
    id: 'tome_blood_pact', label: 'Tome of Blood Pact', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A vellum bound in darkened leather. Grants the right to cast Blood Pact.',
    color: '#3a1a1a', symbol: 'BP',
  },
  {
    id: 'tome_earth_shatter', label: 'Tome of Earth Shatter', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Stone dust pressed into parchment. Grants the right to cast Earth Shatter.',
    color: '#2a2a1a', symbol: 'ES',
  },
  {
    id: 'tome_nature_bloom', label: 'Tome of Nature Bloom', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pressed petals between vellum. Grants the right to cast Nature Bloom.',
    color: '#1a4a1a', symbol: 'NB',
  },
  {
    id: 'tome_void_rift', label: 'Tome of Void Rift', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Pages that eat the light around them. Grants the right to cast Void Rift.',
    color: '#2a0a2a', symbol: 'VR',
  },
  {
    id: 'tome_arcane_volley', label: 'Tome of Arcane Volley', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A treatise bound in starlight. Grants the right to cast Arcane Volley.',
    color: '#1a1a4a', symbol: 'AV',
  },
  // ── 70s Tropical Horror Tomes (mirrored from server) ────────────────────────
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

  // ── Frontier weapons missing from client (mirrored from server) ─────────────
  {
    id: 'weapon_rifle', label: 'Assault Rifle', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Full-auto rifle. Reliable across distances.',
    color: '#0c1820', symbol: 'RFL',
    stats: { damage: 35, range: 60, rateOfFire: 8 },
  },
  {
    id: 'weapon_scimitar', label: 'Scimitar', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Curved frontier blade. Fast in the hand.',
    color: '#182018', symbol: 'SCM',
    stats: { damage: 40, range: 1, rateOfFire: 3 },
  },
  {
    id: 'weapon_longbow', label: 'Longbow', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'Long-range bow with high damage per shot.',
    color: '#3a2a1a', symbol: 'BW',
    stats: { damage: 60, range: 40, rateOfFire: 1 },
  },
  {
    id: 'weapon_bow', label: 'Longbow', type: 'weapon', equipment: 'weapon',
    gridW: 3, gridH: 1, maxStack: 1,
    description: 'Long-range bow with high damage per shot.',
    color: '#3a2a1a', symbol: 'BW',
    stats: { damage: 60, range: 40, rateOfFire: 1 },
  },
  {
    id: 'weapon_boneCaster', label: 'Bone Caster', type: 'weapon', equipment: 'weapon',
    gridW: 1, gridH: 3, maxStack: 1,
    description: 'Poison that spreads. The blowgun, made to work on a pack.',
    color: '#1a1c14', symbol: 'BNC',
    stats: { damage: 26, range: 34, rateOfFire: 2.4 },
  },

  // ── Ammunition missing from client (mirrored from server) ───────────────────
  {
    id: 'ammo_shells', label: 'Shotgun Shells', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: '8-shell box of 12-gauge buckshot.',
    color: '#1e1408', symbol: 'SHL',
    stats: { rounds: 8 },
  },
  {
    id: 'ammo_rifle_mag', label: 'Rifle Magazine', type: 'ammo',
    gridW: 1, gridH: 2, maxStack: 4,
    description: '30-round magazine, 5.56 mm.',
    color: '#141e10', symbol: 'MAG',
    stats: { rounds: 30 },
  },
  {
    id: 'ammo_smg_mag', label: 'SMG Magazine', type: 'ammo',
    gridW: 1, gridH: 2, maxStack: 4,
    description: '25-round SMG magazine, 9 mm.',
    color: '#141a1e', symbol: 'SMG',
    stats: { rounds: 25 },
  },
  {
    id: 'ammo_rifle', label: 'Rifle Cartridges', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: 'Bolt-action cartridges for the long guns.',
    color: '#161a10', symbol: '556',
    stats: { rounds: 20 },
  },

  // ── Keys missing from client (mirrored from server) ─────────────────────────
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

  // ── Client pickup alias (mirrored from server) ──────────────────────────────
  {
    id: 'shotgun_shells', label: 'Shotgun Shells', type: 'ammo',
    gridW: 1, gridH: 1, maxStack: 6,
    description: '8-shell box of 12-gauge buckshot.',
    color: '#1e1408', symbol: 'SHL',
    stats: { rounds: 8 },
  },

  // ── Healing missing from client (mirrored from server) ──────────────────────
  {
    id: 'health_medium', label: 'Field Dressing', type: 'consumable',
    gridW: 1, gridH: 2, maxStack: 3,
    description: 'Restores 45 HP.',
    color: '#2e1414', symbol: 'HP',
    stats: { heal: 45 },
  },
  {
    id: 'health_large', label: 'Trauma Kit', type: 'consumable',
    gridW: 2, gridH: 2, maxStack: 2,
    description: 'Restores 100 HP.',
    color: '#3a1010', symbol: 'H+',
    stats: { heal: 100 },
  },

  // ── Armor missing from client (mirrored from server) ────────────────────────
  {
    id: 'armor_leather', label: 'Leather Armour', type: 'armor', equipment: 'armor',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Supple boiled hide. Light protection.',
    color: '#241a10', symbol: 'LTH',
    stats: { damageReduction: 0.15 },
  },
  {
    id: 'armor_chain', label: 'Chain Mail', type: 'armor', equipment: 'armor',
    gridW: 2, gridH: 3, maxStack: 1,
    description: 'Riveted rings. Heavy, and worth it.',
    color: '#1c1c24', symbol: 'CHN',
    stats: { damageReduction: 0.3 },
  },

  // ── Potions missing from client (mirrored from server) ──────────────────────
  {
    id: 'potion_focus', label: 'Focus Draught', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Steadies the aim. +10% damage for 60 s.',
    color: '#101a28', symbol: 'FOC',
    stats: { damageMultiplierBonus: 0.1 },
  },
  {
    id: 'potion_heal', label: 'War Tonic', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Knits flesh fast. Restores 60 HP over time.',
    color: '#1a1028', symbol: 'TON',
    stats: { heal: 60 },
  },

  // ── Grenade + data chip missing from client (mirrored from server) ──────────
  {
    id: 'grenade', label: 'Frag Grenade', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 3,
    description: 'Explosive device. Cook and throw.',
    color: '#1a1a10', symbol: 'GRN',
    stats: { damage: 80, blastRadius: 4 },
  },
  {
    id: 'data_chip', label: 'Data Chip', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'Encrypted data chip. High value.',
    color: '#081808', symbol: 'DAT',
  },

  // ── Soulstone + Rune Shard (mirrored from server) ───────────────────────────
  {
    id: 'soulstone', label: 'Soulstone', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 99,
    description: 'A pulsing crystal shard. Used to enhance skill tomes.',
    color: '#8800ff', symbol: 'SS',
  },
  {
    id: 'rune_shard', label: 'Rune Shard', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 20,
    description: 'A splinter of frontier stonework. Sells well to collectors.',
    color: '#181828', symbol: 'RUN',
  },

  // ── Zone lore items (mirrored from server itemCatalog.ts) ───────────────────
  {
    id: 'item_castle_key', label: 'Castle Gate Key', type: 'key',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Iron key to the throne-room door at Castle Gate.',
    color: '#1e1800', symbol: 'KEY',
  },
  {
    id: 'item_meadow_token', label: 'Meadow Token', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 1,
    description: "The merchant's mark of trust. Goodwill in copper and leather.",
    color: '#2e2a10', symbol: 'MTK',
  },
  {
    id: 'item_sunwell_seal', label: 'Sunwell Seal', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Wax seal of the Sunwell steward. Authority stamped in red.',
    color: '#4a1a1a', symbol: 'SWS',
  },
  {
    id: 'item_red_tower_shard', label: 'Red Tower Shard', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'A fragment of the castle tower, still humming with old stone.',
    color: '#4a0a0a', symbol: 'RTS',
  },
  {
    id: 'item_ancient_tome', label: 'Ancient Tome', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'A book no one in the frontier can read. Worth something to someone.',
    color: '#1a1a2a', symbol: 'ATM',
  },
  {
    id: 'item_crownspire_seal', label: 'Crownspire Seal', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 1,
    description: 'Seal of the Crownspire citadel. Wax still warm from the press.',
    color: '#4a1a1a', symbol: 'CSP',
  },
  {
    id: 'item_willowmere_acorn', label: 'Willowmere Acorn', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'An acorn from the oldest tree in the orchard. Still green.',
    color: '#2a4a1a', symbol: 'ACN',
  },
  {
    id: 'item_emberfall_cinder', label: 'Emberfall Cinder', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 10,
    description: 'A cinder from the ash wastes. Warm to the touch, cold in the hand.',
    color: '#4a2a1a', symbol: 'CIN',
  },
  {
    id: 'item_stonecrag_gem', label: 'Stonecrag Gem', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 3,
    description: 'A pale crystal split from the mountain spine. Catches the light oddly.',
    color: '#1a3a4a', symbol: 'GEM',
  },
  {
    id: 'item_tide_wrack_shell', label: 'Tide Wrack Shell', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 5,
    description: 'A shell from the coast that still smells of deep water.',
    color: '#1a3a3a', symbol: 'SHELL',
  },
  {
    id: 'item_high_kirk_bell', label: 'High Kirk Bell Fragment', type: 'misc',
    gridW: 1, gridH: 2, maxStack: 1,
    description: 'Bronze shard from a bell that has not stopped ringing.',
    color: '#4a4a1a', symbol: 'BEL',
  },

  // ── Mount Gear ──────────────────────────────────────────────────────────────
  // Saddles
  {
    id: 'mount_gear_saddle_leather',
    label: 'Leather Saddle',
    type: 'misc',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Leather Saddle. +5% speed, +10 max stamina.',
    color: '#5d4e37',
    symbol: 'SDL',
  },
  {
    id: 'mount_gear_saddle_reinforced',
    label: 'Reinforced Saddle',
    type: 'misc',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Reinforced Saddle. +10% speed, +25 max stamina, +2 stamina regen.',
    color: '#6b5b47',
    symbol: 'SD2',
  },
  {
    id: 'mount_gear_saddle_masterwork',
    label: 'Masterwork Saddle',
    type: 'misc',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Masterwork Saddle. +15% speed, +40 max stamina, +5 stamina regen.',
    color: '#8b7b57',
    symbol: 'SD3',
  },
  // Barding
  {
    id: 'mount_gear_barding_leather',
    label: 'Leather Barding',
    type: 'misc',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Leather Barding. +8 armour, -5% speed.',
    color: '#4a4030',
    symbol: 'BRL',
  },
  {
    id: 'mount_gear_barding_chain',
    label: 'Chain Barding',
    type: 'misc',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Chain Barding. +18 armour, -10% speed.',
    color: '#6a6050',
    symbol: 'BR2',
  },
  {
    id: 'mount_gear_barding_plate',
    label: 'Plate Barding',
    type: 'misc',
    gridW: 2,
    gridH: 2,
    maxStack: 1,
    description: 'Plate Barding. +35 armour, -18% speed.',
    color: '#8a8070',
    symbol: 'BR3',
  },
  // Saddlebags
  {
    id: 'mount_gear_bags_simple',
    label: 'Simple Saddlebags',
    type: 'misc',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Simple Saddlebags. +4 inventory slots.',
    color: '#5a4a3a',
    symbol: 'SBG',
  },
  {
    id: 'mount_gear_bags_reinforced',
    label: 'Reinforced Saddlebags',
    type: 'misc',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Reinforced Saddlebags. +8 inventory slots, +15 max stamina.',
    color: '#6a5a4a',
    symbol: 'SB2',
  },
  {
    id: 'mount_gear_bags_expedition',
    label: 'Expedition Saddlebags',
    type: 'misc',
    gridW: 1,
    gridH: 2,
    maxStack: 1,
    description: 'Expedition Saddlebags. +12 inventory slots, +25 max stamina, +3 stamina regen.',
    color: '#7a6a5a',
    symbol: 'SB3',
  },
];

// â”€â”€â”€ Shared types (must match server) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ItemInfo {
  id:          string;
  label:       string;
  /**
   * Coarse category. UNIONS, unlike `ItemInfo.type` a year ago, because this is
   * the only place the compiler can catch a category that no consumer handles â€”
   * and it is also why the slot cannot be derived from it: `armor_vest` and
   * `armor_helmet` are both `'armor'` and go in different slots.
   */
  type:        ItemCategory;
  gridW:       number;
  gridH:       number;
  maxStack:    number;
  description: string;
  color:       string;
  symbol:      string;
  stats?:      Record<string, number>;
  /**
   * Present iff wearable. Mirrors the server catalog's field of the same name;
   * the two are kept in step by hand and checked by `FrontierLootCatalogSuite`.
   */
  equipment?:  EquipmentKind;
}

/**
 * GridItem is the historical name for the inventory grid item shape; the
 * canonical definition lives in the kernel (core/types.ts) because the
 * INVENTORY_READY event payload references it. Aliased here for callers.
 */
export type GridItem = import('@engine/1-kernel/core/types').InventoryGridItem;

/** @deprecated Use the canonical kernel InventoryGridItem (aliased above). */
export interface GridItemLegacy {
  instanceId: string;
  itemId:     string;
  gridX:      number;
  gridY:      number;
  quantity:   number;
  equipped:   boolean;
  metadata?:  Record<string, unknown>;
}

export interface GridInventory {
  playerId:       string;
  cols:           number;
  rows:           number;
  items:          GridItem[];
  /**
   * Slot -> instanceId. Mirrors the server field of the same name.
   *
   * `equippedWeapon` / `equippedArmor` are kept as derived mirrors for the
   * readers that predate the slot system. They are projections, not inputs â€”
   * every write to `equipment` re-projects them in the same pass.
   */
equipment:      EquipmentMap;
equippedWeapon: string | null;
equippedArmor:  string | null;
  /**
   * Toolbar slot index -> instanceId, server-owned.
   *
   * Written optimistically by `sendToolbarPins` and replaced by the server's sync.
   * The optimistic write is not optional: the toolbar has to show the new
   * arrangement on the same frame as the drag, and there is no local-only path for
   * it once the pins are a server fact.
   */
  toolbarPins:    Record<string, string>;
version:        number;
}

// â”€â”€â”€ InventoryGridManager â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Rewrites the legacy single-slot fields from `equipment`.
 *
 * The server does the same thing to the same two fields, which is why this is a
 * mirror and not an independent derivation: both sides project from the one map
 * so there is nothing to reconcile later.
 */
function projectLegacyFields(inv: GridInventory): void {
  inv.equippedWeapon = inv.equipment.weapon ?? null;
  inv.equippedArmor  = inv.equipment.armor  ?? null;
}

/**
 * Drops equipment entries naming instances the inventory does not hold.
 *
 * Reachable whenever an `equipment` map has survived a round trip through a
 * file or a socket that was written before this field existed. The UI's first
 * job on render is to decide what to draw for a slot, and "the helmet you are
 * wearing" pointing at an item the player dropped three sessions ago is not a
 * state that slot should ever be able to hold.
 */
function pruneEquipmentToOwnedItems(inv: GridInventory): void {
  const owned = new Set(inv.items.map((i) => i.instanceId));
  for (const [slot, instanceId] of Object.entries(inv.equipment)) {
    if (!owned.has(instanceId)) delete inv.equipment[slot as EquipmentSlot];
  }
}

/**
 * Recomputes every `equipped` flag from `equipment`.
 *
 * Wholesale rather than per-item, because the flag is a projection of the whole
 * map and a drop or a migration changes it for an item that was never passed to
 * the call that triggered it.
 */
function syncEquippedFlags(inv: GridInventory): void {
  const worn = new Set(Object.values(inv.equipment));
  for (const it of inv.items) it.equipped = worn.has(it.instanceId);
}

/**
 * Brings any inventory of unknown provenance into the current shape.
 *
 * Every inbound path goes through this â€” the initial fetch, the optimistic
 * server responses, `INVENTORY_SYNC` over the socket, the local offline seed.
 * They arrive from four different places that were each written at a different
 * time, and only the last one to be written remembers that `equipment` exists.
 */
export function migrateInventory(raw: unknown): GridInventory {
  const source = (raw ?? {}) as Partial<GridInventory>;
  const items = Array.isArray(source.items) ? source.items : [];
  const inv: GridInventory = {
    playerId: typeof source.playerId === 'string' ? source.playerId : 'local',
    cols: typeof source.cols === 'number' ? source.cols : 10,
    rows: typeof source.rows === 'number' ? source.rows : 6,
    items,
    equipment: {},
    equippedWeapon: null,
    equippedArmor: null,
    toolbarPins: normalizeToolbarPins(source.toolbarPins),
    version: typeof source.version === 'number' ? source.version : 1,
  };
  // Seeded from the legacy pair as well as from `equipment`, for the same reason
  // the server does it: an old file has the weapon in the old field only.
  const legacy: EquipmentMap = {};
  if (typeof source.equippedWeapon === 'string') legacy.weapon = source.equippedWeapon;
  if (typeof source.equippedArmor === 'string') legacy.armor = source.equippedArmor;
  inv.equipment = { ...normalizeEquipment(source), ...legacy };
  pruneEquipmentToOwnedItems(inv);
  pruneToolbarPinsToOwnedItems(inv);
  syncEquippedFlags(inv);
  projectLegacyFields(inv);
  return inv;
}

/**
 * Validate a pin map down to what it is allowed to say.
 *
 * The SAME three refusals as the server's `normalizeToolbarPins`, deliberately
 * duplicated rather than shared: the client cannot import server code, and the
 * alternative â€” trusting whatever arrives and letting the toolbar figure it out â€”
 * is how a pin naming a nonexistent instance ends up occupying a slot the player
 * cannot clear. Duplication with a stated invariant is the lesser risk here;
 * a shared helper would mean a contract module for six lines.
 */
function normalizeToolbarPins(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const slot of Object.keys(raw as Record<string, unknown>).sort((a, b) => Number(a) - Number(b))) {
    const index = Number(slot);
    if (!Number.isInteger(index) || index < 0) continue;
    const instanceId = (raw as Record<string, unknown>)[slot];
    if (typeof instanceId !== 'string' || instanceId.length === 0) continue;
    if (seen.has(instanceId)) continue;
    seen.add(instanceId);
    out[String(index)] = instanceId;
  }
  return out;
}

/** Drops pins pointing at instances the inventory no longer holds. */
function pruneToolbarPinsToOwnedItems(inv: GridInventory): void {
  const owned = new Set(inv.items.map((i) => i.instanceId));
  for (const [slot, instanceId] of Object.entries(inv.toolbarPins)) {
    if (!owned.has(instanceId)) delete inv.toolbarPins[slot];
  }
}

/** Order-independent equality, so "the server agreed" is not a key-order test. */
function samePinMap(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
}


/**
 * The four inventory mutations, over the session-bound socket.
 *
 * Every method returns whether the message ACTUALLY LEFT. `_send` drops silently
 * on a closed socket, and these are request/response operations the client has
 * already answered optimistically â€” so "not sent" is not a no-op, it is an
 * optimistic change the server never heard about. The caller has to be able to
 * tell the difference and fall back.
 */
export interface InventorySocketPort {
  sendMove(instanceId: string, toX: number, toY: number): boolean;
  sendEquip(instanceId: string, slot: EquipmentSlot): boolean;
  sendDrop(instanceId: string): boolean;
  sendRequest(): boolean;
  /**
   * The whole toolbar pin map. Optional for the same reason the offline
   * construction path and the existing test doubles need it to be: absent means
   * "no session", and pins then live only in the local document.
   */
  sendToolbarPins?(pins: Record<string, string>): boolean;
}

export class InventoryGridManager {
  private playerId:   string = '';
  private inventory:  GridInventory | null = null;
  private catalog:    Map<string, ItemInfo> = new Map();
  private serverBase: string;
  private systemContext: SystemContext | null = null;
  private offlineMode = false;
  /**
   * The player's gold, in coins. A COUNTER, never a cell — see the module
   * header. Every denomination reads and writes this one number.
   */
  private goldBalance = 0;

  /** Guard against the double fire-and-forget in SessionLifecycleCoordinator. */
  private initInProgressForPlayer: string | null = null;

  private changeCallbacks: Array<(inv: GridInventory) => void> = [];
  /**
   * Subscribers to drops that were ACCEPTED, as opposed to `changeCallbacks`
   * which also fires for a drop the server then refused. See `onDropCommitted`.
   */
  private dropCommittedCallbacks: Array<(instanceId: string) => void> = [];
  private catalogReadyCallbacks: Array<() => void> = [];
  private catalogLoaded = false;
  /**
   * Where the current catalog entries came from.
   *
   * 'server' means the entries are authoritative and must never be replaced by
   * the client's fallback table. 'fallback' means they are the OFFLINE subset â€”
   * which may legitimately be partial, because `ensureFallbackCatalog` only
   * inserts the ids it was asked for.
   *
   * This exists because `catalog.size > 0` cannot tell those two apart, and
   * conflating them truncated the catalog to a single item at launch. See
   * `_seedFallbackCatalog`.
   */
  private catalogSource: 'server' | 'fallback' | 'none' = 'none';

  /**
   * Spawns a dropped item in the world when no server can.
   *
   * Set at bootstrap, where both this manager and the world-object authority
   * exist. Kept as an injected hook rather than imported directly because
   * `2-systems` must not reach up into `4-runtime` for the spawning services,
   * and because `InventoryDropManager` (which declares an equivalent
   * `localSpawnFallback`) is never instantiated anywhere — wiring that class
   * in would have meant reviving dead code to fix a live path.
   *
   * Optional: with no hook the item still leaves the bag, so this degrades to
   * the old behaviour rather than to a thrown error.
   *
   * The third argument is the drop IMPULSE, and it is optional for the same
   * reason the whole hook is: an existing injection with a single `position`
   * parameter keeps working, because TypeScript allows a caller to ignore a
   * parameter it does not declare — and a spawner that ignores the impulse still
   * places the item correctly, it just does not throw it. Making it required
   * would break every existing call site for a velocity they cannot use yet.
   */
    localDropSpawner: ((itemId: string, position: { x: number; y: number; z: number }, impulse?: { x: number; y: number; z: number } | null) => void) | null = null;

  /**
   * Supplies the local player's eye position and forward vector for drop aiming.
   *
   * Injected rather than read off a `globalThis.__EngineCamera`: this module is
   * `2-systems` and must not depend on a `4-runtime` global that only exists
   * after boot, and a camera is genuinely absent in the editor and during
   * teardown. With no source the item lands at the origin, which is wrong but
   * visible and recoverable â€” strictly better than an undefined position.
   *
   * The CALLBACK returns nullable, not just the property. `resolveDropPosition`
   * already handles a null return by falling back to the origin, and every
   * real implementation has to be able to say "no camera right now" â€” so the
   * null belongs in the return type. It used not to, which forced the bootstrap
   * assignment to fail type-check against its own doc comment.
   */
  localDropAimSource: (() => { position: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } } | null) | null = null;

  /**
   * Where a dropped item should land.
   *
   * PLAYER + forward * 1.5 + (0, 0.5, 0) — from the player, not from the camera.
   *
   * The camera version of this was "eye position + forward * 1.6, then 1.2 back
   * DOWN the y axis", and it produced items that spawned inside the player model.
   * A camera is 1.65 m above the capsule's feet by the shared eye constant, so
   * subtracting a flat 1.2 from it lands the item at hip height mid-body; add a
   * look-downward pitch and the landing point is inside the torso, where the item
   * appears to be clipped through the avatar and the player cannot see it.
   *
   * The fix is to describe the drop in the PLAYER's frame, which is the frame the
   * ticket specifies: the player's own position (their capsule origin, at the
   * centre), 1.5 m along the forward direction they are facing, and half a metre
   * up so the item clears the floor and the feet. `localDropAimSource` therefore
   * supplies a player position and a forward vector that is used as a heading —
   * no raycast, because a raycast answers "what is in front of the camera" and
   * the question here is "where does the item leave the player's hands".
   *
   * The aim source stays nullable: the editor, teardown and a mode with no player
   * all still need a drop to fall somewhere, and the origin is wrong but
   * recoverable, which beats throwing mid-drop.
   */
  private resolveDropPosition(instanceId: string): { x: number; y: number; z: number } {
    void instanceId;
    const aim = this.localDropAimSource?.();
    if (!aim) return { x: 0, y: 0, z: 0 };

    const { position, direction } = aim;
    const length = Math.hypot(direction.x, direction.z) || 1;
    return {
      x: position.x + (direction.x / length) * DROP_FORWARD_DISTANCE,
      y: position.y + DROP_HEIGHT_ABOVE_ORIGIN,
      z: position.z + (direction.z / length) * DROP_FORWARD_DISTANCE,
    };
  }

  /**
   * The initial velocity of a dropped item — a light forward toss.
   *
   * Without it the item appears exactly where the drop position says, which is
   * 1.5 m in front of the player and half a metre up: it drops straight down from
   * mid-air and looks like it came from nowhere. A small nudge along the forward
   * vector makes the item travel the way a hand lets go of it.
   *
   * Horizontal only, and deliberately so: a vertical component would throw the
   * item upward, and the y of the drop position is already the half-metre lift.
   * The magnitude is a toss, not a throw — enough to read as motion across a
   * couple of metres, not enough to send the item into the next room.
   */
  private resolveDropImpulse(): { x: number; y: number; z: number } {
    const aim = this.localDropAimSource?.();
    if (!aim) return { x: 0, y: 0, z: 0 };
    const length = Math.hypot(aim.direction.x, aim.direction.z) || 1;
    return {
      x: (aim.direction.x / length) * DROP_IMPULSE_FORWARD,
      y: 0,
      z: (aim.direction.z / length) * DROP_IMPULSE_FORWARD,
    };
  }

  /**
   * Puts a dropped item into the world, and reports loudly if it cannot.
   *
   * Takes the ITEM ID, not the instance id, and it must keep doing so.
   *
   * Both call sites run AFTER `inventory.items.splice(idx, 1)` has already
   * removed the item, so a lookup by instance id here finds nothing, `itemId`
   * comes out undefined, and the method returns without spawning anything. That
   * is the exact failure the comments on those call sites describe as fixed â€”
   * offline mode accepted the removal and spawned nothing, which made "drop"
   * read as "destroy" and left the player with no way to get the item back. The
   * item id is hoisted above the removal in `dropItem` precisely so it survives
   * to here, and taking it as a parameter is what makes that hoist meaningful.
   *
   * The warning matters: `localDropSpawner` is injected, so a bootstrap path
   * that forgets to wire it degrades silently to "drop destroys the item".
   * That is precisely the bug this exists to fix, so it must not also be
   * invisible.
   */
  private spawnLocalDropEntity(
    itemId: string,
    position: { x: number; y: number; z: number },
    impulse: { x: number; y: number; z: number } | null,
  ): void {
    if (!itemId) {
      console.warn('[InventoryGridManager.dropItem] Refusing to spawn a local drop with no item id.', { position });
      return;
    }

    if (!this.localDropSpawner) {
      console.warn('[InventoryGridManager.dropItem] No local drop spawner wired â€” the item left the bag and nothing was spawned in its place.', { itemId, position });
      return;
    }
    try {
      this.localDropSpawner(itemId, position, impulse);
    } catch (error) {
      console.warn('[InventoryGridManager.dropItem] Local drop spawn failed:', error);
    }
  }

  constructor() {
    this.serverBase = this._detectBase();
    this._fetchCatalog();
  }

  initContext(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  initSystemContext(ctx: SystemContext): void {
    this.initContext(ctx);
  }

  setSystemContext(ctx: SystemContext): void {
    this.initContext(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        hasSystemContext: this.systemContext !== null,
        playerId: this.playerId || null,
        hasInventory: this.inventory !== null,
        catalogSize: this.catalog.size,
        serverBase: this.serverBase,
      },
    };
  }

  // â”€â”€ Lifecycle â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** Override the auto-detected server base URL with the authoritative backend
   *  origin (derived from the WebSocket URL). Call this once the WebSocket
   *  connection URL is known to prevent the fallback from using the dev-server
   *  port (e.g. :3000) instead of the backend port (e.g. :8080). */
  setServerBase(url: string): void {
    if (!url) return;
    const normalizedUrl = url.replace(/\/$/, '');
    if (normalizedUrl === this.serverBase) return;
    this.serverBase = normalizedUrl;
    this.catalog.clear();
    this.catalogSource = 'none';
    this.catalogLoaded = false;
    void this._fetchCatalog();
  }

  /** Initialise with a player id and fetch the inventory from the server. */
  async init(playerId: string): Promise<void> {
    // Idempotency guard: if a fetch is already in-flight for this player, skip.
    if (this.initInProgressForPlayer === playerId) return;
    // If offline mode is already active (set by a game-mode loadout via initOffline),
    // do not overwrite with server data â€” the loadout is authoritative.
    if (this.offlineMode && this.inventory) return;
    this.initInProgressForPlayer = playerId;
    this.playerId = playerId;
    this.inventory = null;
    try {
      console.log(`[InventoryGridManager.init] Starting initialization for player: ${playerId}`);
      await this._fetchCatalog();
      // A concurrent initOffline() may have set offlineMode while we were fetching the catalog.
      if (this.offlineMode) {
        console.log(`[InventoryGridManager.init] Offline mode set externally during catalog fetch, aborting server init`);
        return;
      }
      console.log(`[InventoryGridManager.init] Catalog loaded, attempting server inventory fetch`);
      await this._fetchInventory();
      // Check again â€” initOffline() may have won the race during _fetchInventory.
      if (this.offlineMode) {
        console.log(`[InventoryGridManager.init] Offline mode set externally during inventory fetch, aborting server init`);
        return;
      }
      this.offlineMode = false;

      // If inventory is still null after fetch attempt, server was unreachable
      if (!this.inventory) {
        console.log(`[InventoryGridManager.init] Server inventory unavailable, initializing offline mode`);
        await this.initOffline(playerId, ['physgun_tool', 'weapon_pistol', 'health_small', 'stim_pack', 'ammo_9mm']);
        return;
      }

      const inventory = this.getInventory();
      console.log(`[InventoryGridManager.init] Inventory loaded successfully with ${inventory?.items.length ?? 0} items`);
      // Bridge equipped items to the rest of the engine via gameBus.
      // SessionLifecycleCoordinator (or bootstrapClientRuntime) must subscribe
      // to INVENTORY_READY and call weaponSystem.equip() + mark the phase.
      gameBus.emit('INVENTORY_READY', {
        playerId,
        equippedWeapon: inventory?.equippedWeapon ?? null,
        equippedArmor: inventory?.equippedArmor ?? null,
        items: inventory?.items ?? [],
      });
    } catch (err) {
      console.error(`[InventoryGridManager.init] Unexpected error during initialization:`, err);
      // Attempt offline fallback on any error
      if (!this.inventory) {
        console.log(`[InventoryGridManager.init] Initializing offline mode due to error`);
        await this.initOffline(playerId, ['physgun_tool', 'weapon_pistol', 'health_small', 'stim_pack', 'ammo_9mm']);
      }
    } finally {
      this.initInProgressForPlayer = null;
    }
  }

  async initOffline(playerId: string, itemIds: string[]): Promise<void> {
    // Signal offline intent immediately so any in-flight init() will abort on its next await.
    this.offlineMode = true;
    if (this.initInProgressForPlayer === playerId) {
      // init() holds the lock for this player. Release it so we can proceed with the loadout.
      console.log(`[InventoryGridManager.initOffline] Overriding in-progress server init for ${playerId}`);
      this.initInProgressForPlayer = null;
    }
    this.initInProgressForPlayer = playerId;
    this.playerId = playerId;
    this.offlineMode = true;
    try {
      console.log(`[InventoryGridManager.initOffline] Initializing OFFLINE inventory for ${playerId} with items: ${itemIds.join(',')}`);
      this.ensureFallbackCatalog(itemIds);
      this.inventory = this.buildOfflineInventory(playerId, itemIds);
      console.log(`[InventoryGridManager.initOffline] Built offline inventory with ${this.inventory.items.length} items`);
      this._notify();
      gameBus.emit('INVENTORY_READY', {
        playerId,
        equippedWeapon: this.inventory.equippedWeapon,
        equippedArmor: this.inventory.equippedArmor,
        items: this.inventory.items,
      });
    } finally {
      this.initInProgressForPlayer = null;
    }
  }

  /** Called every frame by EngineController â€“ currently no per-frame work. */
  update(_dt: number): void { /* no-op */ }

  // â”€â”€ State access â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  getInventory(): GridInventory | null { return this.inventory; }
  getCatalog():   Map<string, ItemInfo> { return this.catalog; }
  getPlayerId():  string { return this.playerId; }

  /**
   * True when the server, not a local seed, is the source of this inventory.
   *
   * Read by the launch coordinator before it calls `initOffline`. The check has
   * to be "not offline", not "has an inventory": a grid exists in both modes,
   * so `getInventory() !== null` cannot tell a locally-seeded grid from a
   * server-synced one, and using it is how a launch overwrites a live server
   * inventory with a freeplay loadout.
   */
  hasServerInventorySource(): boolean {
    return this.inventory !== null && !this.offlineMode;
  }

  getItemInfo(itemId: string): ItemInfo | undefined {
    return this.catalog.get(itemId);
  }

  getItem(instanceId: string): GridItem | undefined {
    return this.inventory?.items.find((i) => i.instanceId === instanceId);
  }

  /**
   * Writes (or replaces) one item's open metadata bag.
   *
   * The smith stores `enhancementLevel` / `isCorrupted` / `affixes` here, and
   * this is the only way back in: `metadata` is an open field on the kernel
   * `InventoryGridItem`, and nothing else in the client mutates it after a
   * loot drop. Offline-local, because the mutation endpoints on the server
   * (move/equip/drop) carry no metadata â€” persisting this across a session in
   * multiplayer needs a dedicated server round trip.
   */
  setItemMetadata(instanceId: string, metadata: Record<string, unknown>): boolean {
    const item = this.getItem(instanceId);
    if (!item || !this.inventory) return false;
    item.metadata = { ...metadata };
    this._notify();
    return true;
  }

  // â”€â”€ Change listeners â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  onChange(cb: (inv: GridInventory) => void): () => void {
    this.changeCallbacks.push(cb);
    if (this.inventory) cb(this.inventory);
    return () => {
      this.changeCallbacks = this.changeCallbacks.filter((c) => c !== cb);
    };
  }

  /**
   * Subscribe to COMMITTED drops: instances that have genuinely left the bag.
   *
   * NOT the same signal as `onChange`, and the distinction is the whole point.
   *
   * `dropItem` removes the item optimistically and then talks to the server. If
   * the server refuses, it restores the previous inventory and calls `_notify()`
   * â€” so `onChange` fires for a drop that did not happen. Anything that acts on
   * `onChange` as "this item is gone" therefore fires on a REJECTED drop too,
   * and on the revert there is nothing to put the state back, because the
   * consumer already acted destructively.
   *
   * That is the shape of the dropped-weapon bug: `WeaponSystem` kept its own
   * `equippedInstanceId` pointing at a pistol that had left the bag, because
   * nothing on any path told it. A consumer needs the commit, not the guess.
   *
   * Fired only from the branches of `dropItem` that ACCEPT the removal â€” the
   * socket send, the offline accepts, and the confirmed REST response. Never
   * from the two revert branches.
   */
  onDropCommitted(cb: (instanceId: string) => void): () => void {
    this.dropCommittedCallbacks.push(cb);
    return () => {
      this.dropCommittedCallbacks = this.dropCommittedCallbacks.filter((c) => c !== cb);
    };
  }

  /** Announce a committed drop to `onDropCommitted` subscribers. */
  private _notifyDropCommitted(instanceId: string): void {
    for (const cb of this.dropCommittedCallbacks) {
      // One listener throwing must not abort the drop that already succeeded, and
      // must not stop the remaining listeners from hearing about it.
      try {
        cb(instanceId);
      } catch (error) {
        console.warn('[InventoryGridManager] onDropCommitted subscriber threw:', error);
      }
    }
  }

  onCatalogReady(cb: () => void): void {
    if (this.catalogLoaded) { cb(); return; }
    this.catalogReadyCallbacks.push(cb);
  }

  // â”€â”€ WebSocket message handler â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** Call this from whatever handles raw WS messages (Engine game loop, etc.). */
  handleMessage(msg: Record<string, unknown>): void {
    if (msg['type'] === 'INVENTORY_SYNC') {
      const migrated = migrateInventory(msg['inventory']);
      // Pins this client sent and has not yet seen agreed to. See the field
      // comment: holding them is what stops a sync that was already in flight when
      // the player pinned something from visibly undoing the drag.
      //
      // Held until the server ECHOES them, not until the next sync of any kind.
      // Syncs also arrive for unrelated reasons â€” a kill reward fires on every
      // frontier mob â€” and "take the first one" would revert the drag almost every
      // time. `_handleToolbarPins` answers synchronously, so the agreeing sync does
      // arrive, and that is the one this is waiting for.
      //
      // A sync that DISAGREES is the server filtering the map, and its word is the
      // fact. It is warned about once per pin episode rather than accepted, because
      // accepting it is the flicker above; the pin is dropped for good at the next
      // reload, which is the same authority model every optimistic field here uses.
      if (this.pendingToolbarPins) {
        if (samePinMap(migrated.toolbarPins, this.pendingToolbarPins)) {
          this.pendingToolbarPins = null;
        } else if (!this.pendingToolbarPinsWarned) {
          this.pendingToolbarPinsWarned = true;
          console.warn(
            '[InventoryGridManager] Server did not accept the toolbar pins; they will reset on reload',
            { sent: this.pendingToolbarPins, authoritative: migrated.toolbarPins },
          );
        }
        migrated.toolbarPins = normalizeToolbarPins(this.pendingToolbarPins);
        pruneToolbarPinsToOwnedItems(migrated);
      }
      this.inventory = migrated;
      // A sync is the server saying "here is the truth" â€” about the CONTENT
      // and about WHO OWNS IT. `offlineMode` used to survive this branch, so a
      // latch set by a boot-time init fallback or a game-mode loadout
      // outlived the very sync that replaced the grid with server items: with
      // the latch still set, `equipItem` returned `true` at its offline gate
      // WITHOUT EVER SENDING, `dropItem` committed locally over a server
      // refusal, and `hasServerInventorySource()` reported false across a
      // server-owned grid. The player saw a working inventory whose every
      // change went nowhere, with no error anywhere â€” content updated by one
      // pass, ownership by another, and nothing pairing them again.
      //
      // Safe for genuine offline play by construction: nothing reaches
      // `handleMessage` without a server, so a truly local latch can never be
      // cleared by this line.
      this.offlineMode = false;
      // A sync also clears the last refusal, so a player who was refused once
      // and then succeeds does not keep seeing the stale reason.
      this.lastServerError = null;
      this._notify();
      return;
    }

    // `INVENTORY_ERROR` used to be handled nowhere. `MultiplayerClient` demultiplexed
    // it, emitted it locally AND on the gameBus, and nothing on either bus
    // listened â€” so the server's reason for refusing a move or an equip was
    // computed and then thrown away. Recorded here so a caller can explain itself;
    // the matching `INVENTORY_SYNC` that the server also sends is what repairs the
    // optimistic write, not this branch.
    if (msg['type'] === 'INVENTORY_ERROR') {
      const reason = typeof msg['reason'] === 'string' ? msg['reason'] : 'unknown';
      this.lastServerError = reason;
      console.warn(`[InventoryGridManager] Server refused the change: ${reason}`);
    }
  }

  // â”€â”€ Local placement validation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /**
   * Returns true if `itemId` of the given grid dimensions fits at (toX, toY)
   * without leaving the grid or overlapping another item.
   * Pass `excludeId` to ignore the moving item's current footprint.
   */
  canPlace(
    excludeId: string | null,
    itemId: string,
    toX: number,
    toY: number,
  ): boolean {
    if (!this.inventory) return false;
    const def = this.catalog.get(itemId);
    if (!def) return false;

    const { cols, rows, items } = this.inventory;
    if (toX < 0 || toY < 0 || toX + def.gridW > cols || toY + def.gridH > rows) return false;

    const occupied = new Set<string>();
    for (const it of items) {
      if (it.instanceId === excludeId) continue;
      const d = this.catalog.get(it.itemId);
      if (!d) continue;
      for (let dx = 0; dx < d.gridW; dx++) {
        for (let dy = 0; dy < d.gridH; dy++) {
          occupied.add(`${it.gridX + dx},${it.gridY + dy}`);
        }
      }
    }

    for (let dx = 0; dx < def.gridW; dx++) {
      for (let dy = 0; dy < def.gridH; dy++) {
        if (occupied.has(`${toX + dx},${toY + dy}`)) return false;
      }
    }
    return true;
  }

  // â”€â”€ Mutations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /**
   * The session-bound socket, when there is one.
   *
   * The REST routes this class used to talk to take `:playerId` from the URL and
   * check nothing against the caller, so any anonymous HTTP client could move,
   * equip or drop any player's inventory by guessing an id. The server has handled
   * the same four operations over the WebSocket all along, with the player id taken
   * from the connection â€” those handlers were simply never sent to.
   *
   * So this port is not an optimisation. It is the transport that knows who the
   * caller is, and `send*` returning false is what routes an offline session back
   * to REST rather than leaving a permanent client/server divergence.
   */
  socket: InventorySocketPort | null = null;

  /**
   * Toolbar pins this client has sent and not yet seen echoed, or null.
   *
   * This is the whole reconciliation. `INVENTORY_SYNC` replaces the inventory
   * wholesale, so without it a sync that was already in flight when the player
   * pinned something would arrive with the OLD arrangement and visibly undo the
   * drag. Holding the pending map until the server echoes it means the player's
   * arrangement stands, and the moment the server's answer matches, it is adopted
   * as fact.
   *
   * Null rather than an empty object when nothing is in flight, because "no pins"
   * and "pins pending" are different states and conflating them is how an
   * optimistic write becomes permanent.
   */
  private pendingToolbarPins: Record<string, string> | null = null;

  /**
   * Has the disagreement warning already fired for the pending episode?
   *
   * Once per episode, not once per sync: an unrelated sync arrives on every kill
   * reward, and a warning that repeats is a warning nobody reads.
   */
  private pendingToolbarPinsWarned = false;

  /**
   * Record a new toolbar pin arrangement, optimistically and then for real.
   *
   * The optimistic write is what makes the toolbar feel like the player's own
   * arrangement: `assignInstanceToSlot` has already updated the local map and
   * re-rendered, and this puts the same pins into the inventory document so the
   * next sync cannot roll them back.
   *
   * A send that does not leave CLEARS the pending map rather than keeping it. The
   * pins stay in the local document â€” the player's arrangement is correct for this
   * session and there is nothing better to fall back to â€” but the client stops
   * believing the server owes it an echo, so the next sync is free to say
   * otherwise. That is the honest reading of "not sent".
   *
   * @returns whether the message actually left.
   */
  sendToolbarPins(pins: Record<string, string>): boolean {
    const normalized = normalizeToolbarPins(pins);
    if (this.inventory) {
      this.inventory.toolbarPins = normalized;
      pruneToolbarPinsToOwnedItems(this.inventory);
    }

    const sent = this.socket?.sendToolbarPins?.(normalized) ?? false;
    this.pendingToolbarPins = sent ? normalized : null;
    this.pendingToolbarPinsWarned = false;
    return sent;
  }

  /** The pin arrangement as it stands, for the toolbar to render. */
  getToolbarPins(): Record<string, string> {
    return this.inventory?.toolbarPins ?? {};
  }

  /**
   * Drop an item's toolbar pin, so it is no longer bound to a key.
   *
   * The other half of a drag out of the hotbar. A toolbar slot is a PIN — an
   * arrangement — and the item itself never leaves the grid, so "drag this back
   * into the bag" has exactly one meaning: take the pin off. Without this the
   * next sync re-pinned it and the item snapped back to the slot, which is what
   * made the toolbar feel one-way.
   *
   * @returns true when a pin was actually removed.
   */
  unpinInstance(instanceId: string): boolean {
    const inv = this.inventory;
    if (!inv) return false;
    let removed = false;
    for (const [slot, pinned] of Object.entries(inv.toolbarPins)) {
      if (pinned !== instanceId) continue;
      delete inv.toolbarPins[slot];
      removed = true;
    }
    if (removed) this._notify();
    return removed;
  }

  /**
   * Last rejection the server reported, for a caller that wants to explain itself.
   *
   * Set by `handleMessage` on `INVENTORY_ERROR`. That message used to be emitted
   * with zero listeners anywhere, so the server's reason for refusing a move or an
   * equip was discarded and the player only saw the item spring back.
   */
  private lastServerError: string | null = null;

  /** The most recent `INVENTORY_ERROR` reason, or null since the last success. */
  getLastServerError(): string | null {
    return this.lastServerError;
  }

  /**
   * Move an item to (toX, toY).
   * Applies optimistically, reverts on server rejection.
   */
  async moveItem(instanceId: string, toX: number, toY: number): Promise<boolean> {
    if (!this.inventory || !this.playerId) return false;
    const item = this.inventory.items.find((i) => i.instanceId === instanceId);
    if (!item) return false;

    // Local validation first
    if (!this.canPlace(instanceId, item.itemId, toX, toY)) return false;

    // Optimistic update
    const oldX = item.gridX;
    const oldY = item.gridY;
    item.gridX  = toX;
    item.gridY  = toY;
    this._notify();

    // â”€â”€ Session-bound socket, preferred â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    //
    // Resolved BEFORE the REST fallback, and it returns whether the message
    // actually left: `_send` drops silently on a closed socket, which for a
    // request/response mutation is a permanent divergence rather than a no-op.
    if (this.socket !== null) {
      if (this.socket.sendMove(instanceId, toX, toY)) {
        // The server answers with `INVENTORY_SYNC`, which `handleMessage` turns
        // into the authority. Nothing to await here â€” the optimistic write above
        // is what the player sees, and the sync either confirms or is replaced by
        // the next one.
        return true;
      }
      // Socket present but closed. Fall through: the session is on its way out and
      // REST is the only thing left that answers.
    }

    try {
      const res = await fetch(
        `${this.serverBase}/inventory/${encodeURIComponent(this.playerId)}/move`,
        {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ instanceId, toX, toY }),
        },
      );
      if (!res.ok) throw new Error('server rejected');
      const data = (await res.json()) as { inventory: GridInventory };
      this.inventory = migrateInventory(data.inventory);
      this._notify();
      return true;
    } catch {
      // Revert
      item.gridX = oldX;
      item.gridY = oldY;
      this._notify();
      return false;
    }
  }

  /**
   * Exchange the grid positions of two items.
   *
   * WHY THIS EXISTS: `canPlace` refuses a cell another item already occupies, so
   * dropping item A onto item B's cell did NOTHING — no swap, no move, no error.
   * The drag looked broken in exactly the one case a player tries most often,
   * which is rearranging a bag that is already full. A swap needs no free space
   * at all: the two footprints exchange origins, so neither can overlap the
   * other and neither can leave the grid.
   *
   * Both items keep their own size and quantity; only the origins move. The
   * server has no swap message, so a connected session is told about it as the
   * two moves it is made of — the same transport `moveItem` uses, and a server
   * that refuses either one leaves the optimistic write for its next sync to
   * repair, which is the contract every other mutation here already runs on.
   *
   * @returns false when either item is unknown, when they are the same item, or
   *   when they already sit on each other's origin (a no-op is not a swap).
   */
  swap(sourceInstanceId: string, targetInstanceId: string): boolean {
    const inv = this.inventory;
    if (!inv) return false;
    const source = inv.items.find((i) => i.instanceId === sourceInstanceId);
    const target = inv.items.find((i) => i.instanceId === targetInstanceId);
    if (!source || !target) return false;
    if (source === target) return false;

    const sourceX = source.gridX;
    const sourceY = source.gridY;
    const targetX = target.gridX;
    const targetY = target.gridY;
    // Same origin is a no-op, and reporting it as a successful swap would tell
    // the caller a drag landed when nothing moved.
    if (sourceX === targetX && sourceY === targetY) return false;

    source.gridX = targetX;
    source.gridY = targetY;
    target.gridX = sourceX;
    target.gridY = sourceY;
    this._notify();

    if (this.socket !== null) {
      this.socket.sendMove(source.instanceId, source.gridX, source.gridY);
      this.socket.sendMove(target.instanceId, target.gridX, target.gridY);
    }
    return true;
  }

  /**
   * The item whose footprint covers a cell, or null when the cell is free.
   *
   * Read by the drop handler, which has a CELL (from the ghost's snap position)
   * and needs to know what it is about to land on. `canPlace` answers "is this
   * cell free" but not "who is standing there", and a swap needs the who.
   */
  itemAtCell(gridX: number, gridY: number): GridItem | null {
    const inv = this.inventory;
    if (!inv) return null;
    for (const item of inv.items) {
      const def = this.catalog.get(item.itemId);
      const width = def?.gridW ?? 1;
      const height = def?.gridH ?? 1;
      if (gridX >= item.gridX && gridX < item.gridX + width
        && gridY >= item.gridY && gridY < item.gridY + height) {
        return item;
      }
    }
    return null;
  }

  /**
   * Drop onto a CELL, swapping with whatever is there.
   *
   * The one call a drop handler needs, and the reason it is not two calls: the
   * caller must not have to decide between "move" and "swap" — that decision is
   * exactly the one that was made wrong, by refusing the move when the cell was
   * occupied. It is made here, once, where the answer is knowable.
   *
   * @returns false when the source is unknown or the cell is out of bounds.
   */
  dropAtCell(instanceId: string, gridX: number, gridY: number): boolean {
    const inv = this.inventory;
    if (!inv) return false;
    const source = inv.items.find((i) => i.instanceId === instanceId);
    if (!source) return false;
    const def = this.catalog.get(source.itemId);
    if (!def) return false;
    if (gridX < 0 || gridY < 0 || gridX + def.gridW > inv.cols || gridY + def.gridH > inv.rows) return false;

    const occupant = this.itemAtCell(gridX, gridY);
    // Occupied by the dragged item itself (its own footprint covers the cell):
    // nothing to do, and a swap with itself is refused by `swap` anyway.
    if (occupant && occupant.instanceId === instanceId) return false;
    if (!occupant) {
      // Free cell, and not the cell it already sits on.
      if (source.gridX === gridX && source.gridY === gridY) return false;
      return this._moveWithoutServer(source, gridX, gridY);
    }
    return this.swap(source.instanceId, occupant.instanceId);
  }

  /**
   * The local half of a move, for a cell that needs no server round-trip.
   *
   * Split out of `moveItem` because that method is async and server-facing by
   * design, and `dropAtCell` needs the synchronous answer for the free-cell
   * case. Sends the same `sendMove` a connected session expects.
   */
  private _moveWithoutServer(item: GridItem, toX: number, toY: number): boolean {
    item.gridX = toX;
    item.gridY = toY;
    this._notify();
    this.socket?.sendMove(item.instanceId, toX, toY);
    return true;
  }

  /**
   * Equip an item into a slot, or take it back out if it is already there.
   *
   * Optimistic, like `moveItem`, and locally complete when there is no server.
   * That second half matters more than it looks: the frontier runs offline, and
   * an `equipItem` that only worked against the REST API would make the entire
   * paper doll a multiplayer-only feature in a single-player zone.
   *
   * Validation happens BEFORE the optimistic write so a rejected equip leaves no
   * trace â€” no notify, no version bump, nothing to roll back.
   */
  async equipItem(instanceId: string, slot: EquipmentSlot): Promise<boolean> {
    const inv = this.inventory;
    if (!inv) return false;

    const item = inv.items.find((i) => i.instanceId === instanceId);
    if (!item) return false;
    const kind = this.catalog.get(item.itemId)?.equipment;
    if (!kind) return false;
    if (!kindFitsSlot(kind, slot)) return false;

    const previous: EquipmentMap = { ...inv.equipment };
    this.applyEquipTo(inv, instanceId, kind, slot);
    this._notify();

    // Offline, or no identity to sync to. The local state IS the truth here and
    // re-broadcasting to a server that has no record of this player would only
    // produce a rejection.
    if (!this.playerId || this.offlineMode) return true;

    // Session-bound socket, preferred over REST for the same reason as `moveItem`:
    // the REST equip route takes `:playerId` from the URL and checks nothing
    // against the caller, so any anonymous HTTP client could change any player's
    // equipment. The server has handled `INVENTORY_EQUIP` over the socket from the
    // start and nobody sent it.
    if (this.socket !== null) {
      if (this.socket.sendEquip(instanceId, slot)) return true;
      // Socket present but closed â€” fall through to REST, which is all that is left
      // of this session's connection.
    }

    try {
      const res = await fetch(
        `${this.serverBase}/inventory/${encodeURIComponent(this.playerId)}/equip`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instanceId, slot }),
        },
      );
      if (!res.ok) throw new Error(`server rejected (${res.status})`);
      this.inventory = migrateInventory(await res.json().then((d) => (d as { inventory: unknown }).inventory));
      this._notify();
      return true;
    } catch (err) {
      console.log('[InventoryGridManager.equipItem] Sync failed:', (err as Error).message);
      if (this.offlineMode) return true;
      // Roll back to exactly what was there, rather than to "no equipment" â€” the
      // player had a helmet on before they clicked, and they should still have it.
      inv.equipment = previous;
      syncEquippedFlags(inv);
      projectLegacyFields(inv);
      this._notify();
      return false;
    }
  }

  /**
   * The slot logic, shared by the sync path and by offline callers.
   *
   * Separated from `equipItem` so the local-only frontier path can equip without
   * an HTTP round trip it would not receive an answer to.
   */
  private applyEquipTo(inv: GridInventory, instanceId: string, kind: EquipmentKind, slot: EquipmentSlot): void {
    if (inv.equipment[slot] === instanceId) {
      delete inv.equipment[slot];
    } else {
      delete inv.equipment[slot];
      // A ring dragged from one finger to the other must not end up on both.
      for (const other of slotsForKind(kind)) {
        if (other !== slot && inv.equipment[other] === instanceId) delete inv.equipment[other];
      }
      inv.equipment[slot] = instanceId;
    }
    pruneEquipmentToOwnedItems(inv);
    syncEquippedFlags(inv);
    projectLegacyFields(inv);
  }

  /**
   * Equip with no server round trip at all.
   *
   * Returns false for the same reasons `equipItem` does â€” unknown instance, not
   * equipment, wrong slot â€” so a caller can treat the two identically.
   */
  equipItemLocal(instanceId: string, slot: EquipmentSlot): boolean {
    const inv = this.inventory;
    if (!inv) return false;
    const item = inv.items.find((i) => i.instanceId === instanceId);
    if (!item) return false;
    const kind = this.catalog.get(item.itemId)?.equipment;
    if (!kind) return false;
    if (!kindFitsSlot(kind, slot)) return false;
    this.applyEquipTo(inv, instanceId, kind, slot);
    this._notify();
    return true;
  }

  /**
   * The first empty slot this item could go in, or null if it is worn or there
   * is nowhere to put it.
   *
   * What "double-click to equip" and the vendor both need, and the reason the
   * ring needs two slots at all: a player clicking a ring expects it to take a
   * free finger, not to land on `ring1` and swap whatever was there.
   */
  findFreeSlotFor(instanceId: string): EquipmentSlot | null {
    const inv = this.inventory;
    if (!inv) return null;
    const item = inv.items.find((i) => i.instanceId === instanceId);
    if (!item) return null;
    const kind = this.catalog.get(item.itemId)?.equipment;
    if (!kind) return null;
    return slotsForKind(kind).find((slot) => inv.equipment[slot] === undefined)
      ?? slotsForKind(kind).find((slot) => inv.equipment[slot] !== instanceId)
      ?? null;
  }

  /** Sum of a numeric stat over every worn item. The one read the combat path wants. */
  getEquippedStat(stat: string): number {
    const inv = this.inventory;
    if (!inv) return 0;
    let total = 0;
    const seen = new Set<string>();
    for (const instanceId of Object.values(inv.equipment)) {
      if (seen.has(instanceId)) continue;
      seen.add(instanceId);
      const item = inv.items.find((i) => i.instanceId === instanceId);
      if (!item) continue;
      const value = this.catalog.get(item.itemId)?.stats?.[stat];
      if (typeof value === 'number') total += value;
    }
    return total;
  }

  /**
   * Consume one of a stack, and say what was consumed.
   *
   * The inventory half of "Use" — the manager takes the item, and the EFFECT is
   * not this file's business: it emits `INVENTORY_ITEM_USED` on the bus so
   * whatever owns health, ammo or stamina can answer it. That split is the whole
   * reason this method exists rather than a heal call: the grid runs in modes
   * with no health system at all, and a `Use` that did nothing there would be
   * the same silent no-op as the right-click menu was.
   *
   * WHO MAY BE USED: a consumable. `ItemInfo.type` is the category union, so
   * this is an allowlist and not a blacklist — an unknown category cannot be
   * accidentally consumable, which is the direction that fails safely.
   *
   * Returns the item id that was consumed, or null when nothing was.
   */
  useItem(instanceId: string): string | null {
    const inv = this.inventory;
    if (!inv) return null;
    const item = inv.items.find((i) => i.instanceId === instanceId);
    if (!item) return null;
    const def = this.catalog.get(item.itemId);
    if (!def || def.type !== 'consumable') return null;

    // One out of the stack, and the stack leaves the grid when it empties. A
    // `quantity: 0` row is a cell that renders nothing and can never be
    // collected, which is worse than no row at all.
    item.quantity -= 1;
    if (item.quantity <= 0) {
      inv.items = inv.items.filter((i) => i.instanceId !== instanceId);
      pruneEquipmentToOwnedItems(inv);
      pruneToolbarPinsToOwnedItems(inv);
    }
    syncEquippedFlags(inv);
    projectLegacyFields(inv);
    this._notify();

    gameBus.emit('INVENTORY_ITEM_USED', {
      itemId: item.itemId,
      instanceId,
      remaining: Math.max(0, item.quantity),
    });
    return item.itemId;
  }

  /**
   * True when this item may be consumed by "Use".
   *
   * Read by the context menu so it can show or hide the entry, and by the same
   * menu's guard so the two can never disagree about what a consumable is.
   */
  isConsumable(instanceId: string): boolean {
    const item = this.inventory?.items.find((i) => i.instanceId === instanceId);
    if (!item) return false;
    return this.catalog.get(item.itemId)?.type === 'consumable';
  }

  /**
   * Remove (drop) an item entirely.
   * Applies optimistically with a server revert fallback.
   */
  async dropItem(instanceId: string): Promise<boolean> {
    if (!this.playerId || !this.inventory) {
      console.warn('[InventoryGridManager.dropItem] Cannot drop - no playerId or inventory');
      return false;
    }

    // Resolved BEFORE the optimistic removal below, while the item is still in
    // `inventory` — afterwards there is nothing left to read its id from.
    //
    // Position and impulse are resolved TOGETHER, from the same aim source: they
    // are two halves of one drop and reading them at different moments would let
    // the player turn their character between the two and produce an item moving
    // sideways out of the place it appeared.
    const dropPosition = this.resolveDropPosition(instanceId);
    const dropImpulse  = this.resolveDropImpulse();
    const droppedItemId = this.inventory.items.find((i) => i.instanceId === instanceId)?.itemId ?? instanceId;

    console.log(`[InventoryGridManager.dropItem] Attempting to drop item: ${instanceId}`);

    // Optimistic remove
    const prevItems = [...this.inventory.items];
    const idx       = this.inventory.items.findIndex((i) => i.instanceId === instanceId);
    if (idx === -1) {
      console.warn(`[InventoryGridManager.dropItem] Item not found in inventory: ${instanceId}`);
      return false;
    }

    const droppedItem = this.inventory.items[idx];
    // The whole equipment map, not the two legacy fields. A dropped helmet that
    // left `equipment.helm` pointing at itself would render a helmet the player
    // no longer owns, and nothing anywhere would report it.
    const prevEquipment: EquipmentMap = { ...this.inventory.equipment };

    for (const [slot, wornId] of Object.entries(this.inventory.equipment)) {
      if (wornId === instanceId) delete this.inventory.equipment[slot as EquipmentSlot];
    }
    this.inventory.items.splice(idx, 1);
    pruneEquipmentToOwnedItems(this.inventory);
    syncEquippedFlags(this.inventory);
    projectLegacyFields(this.inventory);
    this._notify();

    // Session-bound socket, preferred over REST: the REST drop route takes
    // `:playerId` from the URL without checking it against the caller, so any
    // anonymous HTTP client could delete any player's items.
    //
    // NO LOCAL SPAWN ON THIS PATH, deliberately. The optimistic splice above
    // happens before the server has agreed, and if the server refuses it answers
    // `INVENTORY_ERROR` plus an `INVENTORY_SYNC` that restores the inventory â€” but
    // a ground entity spawned here would survive that restore and become a ghost
    // the player can pick up a second time. Refusing to spawn is the safe half of
    // the trade.
    //
    // Which means a connected drop currently removes the item and places nothing â€”
    // the same defect the REST path has. Phase 2 of
    // `docs/INVENTORY_AUTHORITY_PLAN.md` fixes that at the source, by having the
    // SERVER place the world object when it consumes the item, at which point this
    // branch stops spawning and simply waits for `WORLD_OBJECT_PLACE`. Spawning it
    // here instead would mean two placements the moment that lands.
    if (this.socket !== null) {
      if (this.socket.sendDrop(instanceId)) {
        this._notifyDropCommitted(instanceId);
        return true;
      }
    }

    try {
      const res = await fetch(
        `${this.serverBase}/inventory/${encodeURIComponent(this.playerId)}/drop`,
        {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ instanceId }),
        },
      );
      if (!res.ok) {
        console.warn(`[InventoryGridManager.dropItem] Server rejected drop with status ${res.status}`);
        if (this.offlineMode) {
          console.log(`[InventoryGridManager.dropItem] Server rejected drop with status ${res.status} in offline mode - accepting local removal`);
          // The item leaves the bag, so SOMETHING has to put it back in the
          // world. Offline mode accepts the removal but used to spawn nothing,
          // which made "drop" read as "destroy": the item vanished and the
          // player had no way to get it back.
          // `droppedItemId`, not `instanceId`: the item was spliced out of the
          // inventory above, so the spawner cannot look it up any more.
          this.spawnLocalDropEntity(droppedItemId, dropPosition, dropImpulse);
          this._notifyDropCommitted(instanceId);
          return true;
        }
        // REVERTED. Deliberately no `_notifyDropCommitted` â€” the item is going
        // back in the bag, and a consumer that already dropped the weapon it held
        // has no way to learn it should be re-equipped.
        this.inventory.items = prevItems;
        this.inventory.equipment = prevEquipment;
        syncEquippedFlags(this.inventory);
        projectLegacyFields(this.inventory);
        this._notify();
        return false;
      }
      const data = (await res.json()) as { inventory: GridInventory };
      this.inventory = migrateInventory(data.inventory);
      this.offlineMode = false;
      // A CONFIRMED server drop already put the object in the world via
      // WORLD_OBJECT_PLACE. Spawning another one here would duplicate it.
      this._notify();
      this._notifyDropCommitted(instanceId);
      return true;
    } catch (err) {
      const errMsg = (err as Error).message;
      if (this.offlineMode) {
        console.log(`[InventoryGridManager.dropItem] Server unreachable (${errMsg}) - accepting offline drop`);
        // Same reason as the 404 branch above: the removal is accepted, so the
        // ground entity is this module's responsibility, not the server's.
        this.spawnLocalDropEntity(droppedItemId, dropPosition, dropImpulse);
        this._notifyDropCommitted(instanceId);
        return true;
      }
      console.warn(`[InventoryGridManager.dropItem] Server unreachable (${errMsg}) - reverting drop`);
      // REVERTED â€” no `_notifyDropCommitted`. Same reason as the 404 branch.
      this.inventory.items = prevItems;
      this.inventory.equipment = prevEquipment;
      syncEquippedFlags(this.inventory);
      projectLegacyFields(this.inventory);
      this._notify();
      return false;
    }

  }

  /**
   * Give an item to the local player (admin / console command / pickup).
   *
   * Applies an optimistic local update immediately so the UI refreshes
   * without waiting for the server round-trip.  The server response is
   * authoritative â€” on success the local state is replaced; on failure the
   * optimistic entry is reverted.
   */
  async giveItem(itemId: string, quantity = 1): Promise<boolean> {
    // Gold goes to the counter, and deliberately BEFORE the playerId guard: the
    // counter is local player state with nothing to ask a server for, so a gold
    // payout must not fail because the grid was never initialised. It is also
    // before the `/inventory/give` round-trip below, which is admin-gated and
    // would revert the grant.
    if (isGoldItemId(itemId)) return this.addGold(quantity) > 0;
    if (!this.playerId) {
      console.warn('[InventoryGridManager.giveItem] playerId not set - inventory not initialized yet');
      return false;
    }
    if (!this.inventory) {
      console.warn('[InventoryGridManager.giveItem] inventory is null - server fetch may have failed. Attempting offline fallback.');
      // Auto-initialize offline if inventory is null
      this.inventory = this.buildOfflineInventory(this.playerId, ['weapon_pistol', 'health_small', 'stim_pack', 'ammo_9mm']);
      this.offlineMode = true;
      this._notify();
    }

    console.log(`[InventoryGridManager.giveItem] Adding item: ${itemId}, qty: ${quantity} to player: ${this.playerId}`);

    // Ensure we can display unknown fallback items in offline mode.
    this.ensureFallbackCatalog([itemId]);

    // â”€â”€ Optimistic local update â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    let tempInstanceId: string | null = null;
    const def = this.catalog.get(itemId);

    if (def && this.inventory) {
      // Try to stack onto an existing partial stack
      const existing = this.inventory.items.find(
        (i) => i.itemId === itemId && i.quantity < def.maxStack,
      );
      if (existing) {
        existing.quantity = Math.min(existing.quantity + quantity, def.maxStack);
        this._notify();
      } else {
        const pos = this._findFreeSlot(def.gridW, def.gridH);
        if (pos) {
          tempInstanceId = `_opt_${Engine.time.now().toString(36)}`;
          this.inventory.items.push({
            instanceId: tempInstanceId,
            itemId,
            gridX:    pos.x,
            gridY:    pos.y,
            quantity: Math.min(quantity, def.maxStack),
            equipped: false,
          });
          this._notify();
        }
      }
    }

    // â”€â”€ Server sync â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    try {
      const res = await fetch(`${this.serverBase}/inventory/give`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ playerId: this.playerId, itemId, quantity }),
      });
      if (!res.ok) throw new Error('server rejected');
      const data = (await res.json()) as { inventory: GridInventory };
      this.inventory = data.inventory;
      this.offlineMode = false;
      this._notify();
      return true;
    } catch (err) {
      const errMsg = (err as Error).message;
      console.log(`[InventoryGridManager.giveItem] Server sync failed (${errMsg})`);
      if (this.offlineMode) {
        console.log('[InventoryGridManager.giveItem] Offline mode active, keeping optimistic item state');
        return true;
      }

      // Revert optimistic entry
      if (this.inventory) {
        if (tempInstanceId) {
          this.inventory.items = this.inventory.items.filter(
            (i) => i.instanceId !== tempInstanceId,
          );
        } else if (def) {
          // Revert stack increment
          const it = this.inventory.items.find((i) => i.itemId === itemId);
          if (it) it.quantity = Math.max(0, it.quantity - quantity);
        }
        this._notify();
      }
      return false;
    }
  }

  // â”€â”€ Local-only stack helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // These mutate the local grid synchronously and never touch the server. They
  // exist for deterministic local systems (the Aurelia gold economy, vendor
  // trades) that need a read-modify-write inside a single frame and cannot
  // await a network round-trip. Server-backed paths should still use giveItem.

  /** Total quantity of an item across every stack. */
  countItem(itemId: string): number {
    // GOLD IS READ BEFORE THE NULL-INVENTORY CHECK, and the order is the fix for
    // a bug this file introduced on its first attempt: `countItem` used to gate on
    // `if (!this.inventory) return 0` first, so a gold balance in a session where
    // the grid was never materialised read as ZERO. Gold is a counter and has no
    // grid to be in, so it cannot depend on one existing — and "the player has no
    // money yet" is the one reading a player is guaranteed to notice.
    if (isGoldItemId(itemId)) return this.getGold();
    if (!this.inventory) return 0;
    return this.inventory.items
      .filter((item) => item.itemId === itemId)
      .reduce((total, item) => total + item.quantity, 0);
  }

  // ── Gold ───────────────────────────────────────────────────────────────────
  //
  // The five entry points the economy service, the pickup service, the vendor
  // HUD and the gold-bag throw all go through. None of them touches a cell.

  /** The player's gold, in whole coins. */
  getGold(): number {
    return this.goldBalance;
  }

  /**
   * Credits gold. Returns the amount that actually landed, so a caller holding
   * a bag can tell a full purse from an empty one.
   *
   * Floored on the way in: a roll that produces 8.6 coins is 8 coins, and the
   * alternative is a currency that slowly accumulates a fractional remainder
   * until a price check fails for reasons no log can explain.
   */
  addGold(amount: number): number {
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    const coins = Math.floor(amount);
    if (coins <= 0) return 0;
    this.goldBalance += coins;
    this._notify();
    return coins;
  }

  /** True when the player holds at least `amount` whole coins. */
  hasGold(amount: number): boolean {
    if (!Number.isFinite(amount) || amount <= 0) return true;
    return this.goldBalance >= Math.floor(amount);
  }

  /**
   * Debits gold, all-or-nothing. Returns false and changes nothing when the
   * player is short — a partial spend would leave the grid and the purse
   * disagreeing about a purchase the player did not receive.
   */
  spendGold(amount: number): boolean {
    if (!Number.isFinite(amount) || amount <= 0) return true;
    const coins = Math.floor(amount);
    if (coins <= 0) return true;
    if (this.goldBalance < coins) return false;
    this.goldBalance -= coins;
    this._notify();
    return true;
  }

  /**
   * Converts every gold ROW in the grid into balance.
   *
   * Called from `_notify`, which is the single choke point every inbound
   * inventory passes through — the initial fetch, the offline seed, an
   * `INVENTORY_SYNC`, and every optimistic response. That is deliberate: the
   * sweep has to run wherever gold can appear, and "wherever gold can appear"
   * proved to be every path that assigns `this.inventory`.
   *
   * Idempotent by construction — with no gold rows present it does nothing at
   * all — so a second notify costs one `Array.filter` skip rather than a second
   * credit. THIS IS THE PART THAT MUST NOT DOUBLE-PAY: the sweep ADDS to the
   * balance and REMOVES the rows in the same pass, so the same row can never be
   * counted twice.
   */
  private _absorbGoldIntoBalance(): void {
    const inv = this.inventory;
    if (!inv || inv.items.length === 0) return;
    let absorbed = 0;
    for (const item of inv.items) {
      if (!isGoldItemId(item.itemId)) continue;
      absorbed += goldRowCoins(item);
    }
    if (absorbed === 0) return;
    inv.items = inv.items.filter((item) => !isGoldItemId(item.itemId));
    // A gold row can be equipped or pinned in a grid written before this sweep
    // existed, and a stale reference is a slot that renders an item nobody owns.
    pruneEquipmentToOwnedItems(inv);
    pruneToolbarPinsToOwnedItems(inv);
    syncEquippedFlags(inv);
    projectLegacyFields(inv);
    this.goldBalance += absorbed;
  }

  /**
   * One catalog entry, or null.
   *
   * Read-only on purpose. A UI that needs an item's display name does not need
   * the catalog's mutation surface, and handing out the live `Map` would let a
   * tooltip quietly add a synthetic item and change what `addItemLocal` can
   * grant â€” which is precisely the class of drift the fallback catalog keeps
   * getting bitten by.
   */
  getCatalogItem(itemId: string): ItemInfo | null {
    return this.catalog.get(itemId) ?? null;
  }

  /**
   * Adds a quantity locally, stacking first and then placing into free slots.
   * Returns the quantity that did not fit, so callers can detect a full bag.
   *
   * An inventory is materialised on demand. Previously a null inventory
   * returned early, which meant the Aurelia gold economy silently failed
   * whenever the grid had not been initialised yet â€” the caller could not
   * distinguish "not initialised" from "bag full".
   */
  addItemLocal(itemId: string, quantity = 1): number {
    if (quantity <= 0) return quantity;
    // Gold is a counter. Credited here, at the one place every grant funnels
    // through — the pickup service, a vendor payout, an elite's walk-over — so
    // no caller can accidentally open a cell for it. Returns the REMAINDER, so
    // a gold grant that lands reports zero.
    if (isGoldItemId(itemId)) {
      const credited = this.addGold(quantity);
      return Math.max(0, Math.floor(quantity) - credited);
    }
    if (!this.inventory) {
      this.inventory = this.buildOfflineInventory(this.playerId || 'local_offline', []);
      this.offlineMode = true;
      this._notify();
    }
    this.ensureFallbackCatalog([itemId]);
    const def = this.catalog.get(itemId);
    if (!def) return quantity;

    let remaining = quantity;
    // Top up partial stacks first, so a second bandage joins the first rather
    // than opening a second cell for itself.
    for (const item of this.inventory.items) {
      if (item.itemId !== itemId || item.quantity >= def.maxStack) continue;
      const room = def.maxStack - item.quantity;
      const added = Math.min(room, remaining);
      item.quantity += added;
      remaining -= added;
      if (remaining <= 0) break;
    }

    while (remaining > 0) {
      const pos = this._findFreeSlot(def.gridW, def.gridH);
      if (!pos) break;
      const placed = Math.min(remaining, def.maxStack);
      this.inventory.items.push({
        instanceId: `local_${this.playerId}_${itemId}_${this.inventory.items.length}_${Math.floor(Engine.time.now() * 1000) % 100000}`,
        itemId,
        gridX: pos.x,
        gridY: pos.y,
        quantity: placed,
        equipped: false,
      });
      remaining -= placed;
    }

    if (remaining !== quantity) this._notify();
    return remaining;
  }

  /**
   * Removes a quantity locally, consuming stacks (and optionally the equipped
   * instance) from the end of the list. Returns false when there is not enough.
   */
  removeItemLocal(itemId: string, quantity = 1): boolean {
    if (quantity <= 0) return true;
    // Gold spends from the balance, not from a stack. The all-or-nothing check
    // lives in `spendGold`, so a short purse changes nothing — the same
    // contract the grid path had, read from the number instead of the rows.
    if (isGoldItemId(itemId)) return this.spendGold(quantity);
    if (!this.inventory) return false;
    if (this.countItem(itemId) < quantity) return false;

    let remaining = quantity;
    // Drain non-equipped stacks first so the held weapon is never silently lost.
    const ordered = [...this.inventory.items].sort((a, b) => Number(a.equipped) - Number(b.equipped));
    for (const item of ordered) {
      if (remaining <= 0) break;
      if (item.itemId !== itemId) continue;
      const taken = Math.min(item.quantity, remaining);
      item.quantity -= taken;
      remaining -= taken;
    }
    this.inventory.items = this.inventory.items.filter((item) => item.quantity > 0);
    this._notify();
    return true;
  }

  // â”€â”€ Private â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private _detectBase(): string {
    if (typeof window === 'undefined') return '';
    try {
      const params = new URLSearchParams(window.location.search);
      const configuredBase = params.get('serverHttpUrl') ?? params.get('metricsBaseUrl');
      if (configuredBase) {
        return new URL(configuredBase, window.location.href).toString().replace(/\/$/, '');
      }
    } catch {
      // Fall through to same-origin default.
    }
    return window.location.origin.replace(/\/$/, '');
  }

  private async _fetchCatalog(): Promise<void> {
    try {
      const res = await fetch(`${this.serverBase}/inventory/catalog`);
      if (!res.ok) { this._seedFallbackCatalog(); return; }

      // The dev server has `historyApiFallback: true`, so an unknown path
      // returns index.html with HTTP 200 and a text/html content-type. Calling
      // res.json() on that throws, the old catch swallowed it, and the catalog
      // silently stayed EMPTY â€” which broke every offline item add (including
      // Aurelia gold) rather than just the catalog. Gate on the content type
      // and treat anything non-JSON as "no server", not as a parse failure.
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        console.info('[InventoryGridManager] Catalog endpoint is not JSON (offline demo mode) â€” using fallback catalog');
        this._seedFallbackCatalog();
        return;
      }

      const data = (await res.json()) as { catalog?: ItemInfo[] };
      if (!Array.isArray(data?.catalog) || data.catalog.length === 0) {
        console.warn('[InventoryGridManager] Server returned an empty catalog â€” using fallback catalog');
        this._seedFallbackCatalog();
        return;
      }
      this.catalog.clear();
      for (const item of data.catalog) this.catalog.set(item.id, item);
      // Marked BEFORE the ready callbacks fire, so anything they trigger sees
      // an authoritative catalog rather than an empty one.
      this.catalogSource = 'server';
      this.catalogLoaded = true;
      for (const cb of this.catalogReadyCallbacks) cb();
      this.catalogReadyCallbacks = [];
      if (this.inventory) {
        this._notify();
      }
    } catch (err) {
      console.warn('[InventoryGridManager] Catalog fetch failed, using fallback catalog:', (err as Error).message);
      this._seedFallbackCatalog();
    }
  }

  /**
   * Populate the whole catalog from FALLBACK_ITEM_CATALOG.
   *
   * Previously only individually-requested ids were seeded, and only when an
   * inventory already existed. With no reachable server there is no inventory,
   * so nothing was ever seeded and the catalog stayed empty forever. Seeding
   * the full set up front makes every known item addable regardless of what the
   * server does, and `ensureFallbackCatalog` still back-fills unknown ids later.
   */
  private _seedFallbackCatalog(): void {
    // A catalog that came from the server wins. Re-seeding here would replace
    // server-declared items with the client's offline guesses.
    if (this.catalogSource === 'server') return;

    let changed = false;
    for (const entry of FALLBACK_ITEM_CATALOG) {
      // MERGE, not overwrite. The old body was `if (this.catalog.size > 0)
      // return`, and that guard was a quiet bug: `initOffline` runs
      // `ensureFallbackCatalog(loadoutIds)` first, which inserts only those ids
      // â€” usually one. The guard then saw a non-empty catalog, decided the full
      // seed was redundant, and returned. The session settled on a catalog of
      // exactly the loadout ids, and because `ToolbarSystem.catalogTypeOf`
      // returns '' for anything unknown, every weapon outside the starting kit
      // silently failed `type === 'weapon'` and could not be dragged onto the
      // hotbar. Nothing errored; the drag simply did nothing.
      if (this.catalog.has(entry.id)) continue;
      this.catalog.set(entry.id, { ...entry });
      changed = true;
    }

    this.catalogSource = 'fallback';
    this.catalogLoaded = true;
    if (!changed) return;
    for (const cb of this.catalogReadyCallbacks) cb();
    this.catalogReadyCallbacks = [];
  }

  private ensureFallbackCatalog(itemIds: string[]): void {
    let changed = false;
    for (const itemId of itemIds) {
      const fallback = FALLBACK_ITEM_CATALOG.find((entry) => entry.id === itemId);
      if (!fallback || this.catalog.has(itemId)) continue;
      this.catalog.set(itemId, { ...fallback });
      // Only downgrade to 'fallback' if nothing better is present. A partial
      // fallback insert must not make a later `_seedFallbackCatalog` believe
      // the catalog is already complete â€” that was the truncation bug.
      if (this.catalogSource !== 'server') this.catalogSource = 'fallback';
      changed = true;
    }

    if (!changed) return;
    this.catalogLoaded = true;
    for (const cb of this.catalogReadyCallbacks) cb();
    this.catalogReadyCallbacks = [];
  }

  private buildOfflineInventory(playerId: string, rawItemIds: string[]): GridInventory {
    const itemIds = rawItemIds.filter((itemId) => typeof itemId === 'string' && itemId.length > 0);
    const items: GridItem[] = [];
    let cursorX = 0;
    let cursorY = 0;

    for (let index = 0; index < itemIds.length; index += 1) {
      const itemId = itemIds[index];
      const def = this.catalog.get(itemId);
      if (!def) continue;

      if (cursorX + def.gridW > 10) {
        cursorX = 0;
        cursorY += 2;
      }

      items.push({
        instanceId: `offline_${playerId}_${index}_${itemId}`,
        itemId,
        gridX: cursorX,
        gridY: cursorY,
        quantity: 1,
        equipped: index === 0,
      });
      cursorX += def.gridW;
    }

    const equippedWeapon = items.find((item) => item.itemId.startsWith('weapon_'))?.instanceId
      ?? items.find((item) => item.itemId === 'debug_fireball')?.instanceId
      ?? items[0]?.instanceId
      ?? null;

    if (equippedWeapon) {
      for (const item of items) {
        item.equipped = item.instanceId === equippedWeapon;
      }
    }

    return {
      playerId,
      cols: 10,
      rows: 6,
      items,
      equipment: equippedWeapon ? { weapon: equippedWeapon } : {},
      equippedWeapon,
      equippedArmor: null,
      // An offline inventory has no server to hold the hotbar arrangement, so it
      // starts unpinned â€” the same as it always did, and it stays correct within
      // the session.
      toolbarPins: {},
      version: 1,
    };
  }

  private async _fetchInventory(): Promise<void> {
    if (!this.playerId) return;
    try {
      const res = await fetch(
        `${this.serverBase}/inventory/${encodeURIComponent(this.playerId)}`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as { inventory: GridInventory };
      this.inventory = migrateInventory(data.inventory);
      this._notify();
    } catch {
      // Same â€” fail silently when server is unavailable
    }
  }

  private _findFreeSlot(w: number, h: number): { x: number; y: number } | null {
    if (!this.inventory) return null;
    const { cols, rows, items } = this.inventory;
    const occupied = new Set<string>();
    for (const it of items) {
      const d  = this.catalog.get(it.itemId);
      const dw = d?.gridW ?? 1;
      const dh = d?.gridH ?? 1;
      for (let dx = 0; dx < dw; dx++)
        for (let dy = 0; dy < dh; dy++)
          occupied.add(`${it.gridX + dx},${it.gridY + dy}`);
    }
    for (let y = 0; y <= rows - h; y++) {
      for (let x = 0; x <= cols - w; x++) {
        let fits = true;
        outer: for (let dx = 0; dx < w && fits; dx++) {
          for (let dy = 0; dy < h; dy++) {
            if (occupied.has(`${x + dx},${y + dy}`)) { fits = false; break outer; }
          }
        }
        if (fits) return { x, y };
      }
    }
    return null;
  }

  private _notify(): void {
    if (!this.inventory) return;
    // BEFORE the payload is built and before any callback runs: a subscriber
    // that reads gold from the grid must not see a row, and a subscriber that
    // reads the balance must already include it.
    this._absorbGoldIntoBalance();
    gameBus.emit('stateMutation', {
      source: 'inventoryGridManager',
      path: `inventory.grid.${this.inventory.playerId}`,
      changedCount: this.inventory.items.length,
    });
    for (const cb of this.changeCallbacks) {
      try { cb(this.inventory); } catch { /* never let a callback crash the manager */ }
    }
  }
}
