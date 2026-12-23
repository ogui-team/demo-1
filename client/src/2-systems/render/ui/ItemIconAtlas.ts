import * as THREE from 'three';
import type { SpriteAtlas2D, SpriteFrame2D } from '../2d/TwoDTypes';

type IconPalette = {
  background: string;
  foreground: string;
  accent: string;
};

type AtlasBundle = {
  canvas: HTMLCanvasElement;
  dataUrl: string;
  texture: THREE.CanvasTexture;
  frames: Record<string, SpriteFrame2D>;
  width: number;
  height: number;
};

const ICON_SIZE = 64;
const ICON_COLUMNS = 4;

export const ITEM_ICON_ATLAS_ID = 'corridor_item_icons';

const ITEM_IDS = [
  'health_potion_sm',
  'health_potion_lg',
  'stim_pack',
  'weapon_pistol',
  'weapon_macuahuitl',
  'weapon_flareGun',
  'weapon_spiritSwarmStaff',
  'weapon_poisonBlowgun',
  'weapon_shotgun',
  'weapon_rifle',
  'weapon_knife',
  'weapon_club',
  'weapon_shortsword',
  'weapon_longsword',
  'weapon_smg',
  'armor_vest',
  'armor_helmet',
  'ammo_9mm',
  'ammo_shells',
  'ammo_rifle_mag',
  'ammo_smg_mag',
  'key_red',
  'key_blue',
  'key_yellow',
  'health_small',
  'shotgun_shells',
  'physgun_tool',
  'data_chip',
  'gold_coin',
  'tome_lesserFlame',
  'grenade',
  // ── The second content wave's six stragglers ──────────────────────────
  //
  // `ItemIconCoverage.test.ts` exists because fourteen ids in the server's own
  // catalog landed as ONE shared grey box with a question mark on it. These six
  // are the same failure one wave later: three weapons and three consumables
  // that the catalogues can hand the UI and that had no frame of their own, so
  // they fell through the category chain to `unknown_item` as well.
  //
  // A frame of their OWN rather than an alias, because these are new items
  // with new identities - an alias would point them at an existing silhouette
  // and make them indistinguishable from it. The palette below is what tells
  // them apart at icon size.
  'weapon_wayfarer_reis',
  'weapon_titan_breaker',
  'weapon_warden_stave',
  'consumable_antidote',
  'consumable_scroll_recall',
  'consumable_ration',
  'torch',
  'unknown_item',
  // ── Frontier wave (2026-10-10) ───────────────────────────────────────────
  // The corridor list above was frozen when the frontier content landed, so
  // every charm, material and rune fell through to `unknown_item` — one shared
  // gray box for 16 distinct items, with only the symbol text to tell them
  // apart. These frames give each family its own silhouette; the per-item
  // silhouettes differ by shape (tooth vs seal vs eye) rather than by palette,
  // which is the same convention the weapon row above already follows.
  //
  // Coverage is locked by `test/client/engine/render/ItemIconCoverage.test.ts`,
  // which fails if any catalog id can still reach the fallback frame.
  'charm_hunters_tooth',
  'charm_pilgrims_mark',
  'charm_black_iron_fragment',
  'charm_ashen_heart',
  'charm_fortune_seal',
  'charm_martyrs_token',
  'charm_hollow_eye',
  'charm_ancient_sigil',
  'charm_crownspire_signet',
  'charm_titan_bulwark',
  'charm_wayfarers_mark',
  'material_tempering_shard',
  'material_wardstone',
  'material_catalyst',
  'material_purification_seal',
  'material_soulstone',
  'material_titan_heart',
  'rune_elemental',
  'rune_recoil',
  'rune_lifesteal',
  'rune_titan_strength',
  'tome_fireball',
  'tome_poison_seed',
  'tome_frost_nova',
  // ── Tropical/mount wave (2026-10-10, same day as the frontier wave) ──────
  // The second content wave's ids. Most share a family silhouette by design —
  // a mace reads as a mace — which is why `drawWeapon`/`drawSupport` dispatch
  // by family regex rather than by id: adding an id here is what puts its
  // family's silhouette in the atlas, not a new drawing.
  'weapon_burstRifle',
  'weapon_marksmanRifle',
  'weapon_scatterGun',
  'weapon_autoShotgun',
  'weapon_machinePistol',
  'weapon_revolver',
  'weapon_repeater',
  'weapon_grenadeLauncher',
  'weapon_arcProjector',
  'weapon_flamethrower',
  'weapon_plasmaCarbine',
  'weapon_nailgun',
  'weapon_shortswordDawn',
  'weapon_bastardSword',
  'weapon_runicAxe',
  'weapon_warHammer',
  'weapon_stoneHammer',
  'weapon_warScythe',
  'weapon_cenoteScythe',
  'weapon_sunDiscGlaive',
  'weapon_glaive',
  'weapon_halberdEclipse',
  'weapon_karambit',
  'weapon_boneCudgel',
  'weapon_jadeDagger',
  'weapon_fireStaff',
  'weapon_spiritLantern',
  'weapon_boneCaster',
  'weapon_soulLanternMace',
  'weapon_jungleCrossbow',
  'weapon_quetzalBow',
  'ammo_12ga',
  'ammo_556',
  'ammo_arrow',
  'ammo_battery',
  'armor_boots',
  'armor_gloves',
  'armor_belt',
  'amulet_wolf',
  'ring_maw',
  'frontier_elixir',
  'stamina_tonic',
  'antivenin',
  'antidote_vial',
  'sunwell_water',
  'bandage',
  'drift_bomb_device',
  'debug_fireball',
  'mount_gear_saddle_leather',
  'mount_gear_saddle_reinforced',
  'mount_gear_saddle_masterwork',
  'mount_gear_barding_leather',
  'mount_gear_barding_chain',
  'mount_gear_barding_plate',
  'mount_gear_bags_simple',
  'mount_gear_bags_reinforced',
  'mount_gear_bags_expedition',
  // The gold bag — the tool a player throws, not the money it spends. The
  // category fallback would resolve it through `/gold/i` to the coin frame, and
  // the two are different objects: a coin is currency, a bag is the THING YOU
  // THROW, and a player looking at a hotbar cell needs the second one.
  'gold_bag',
  // ── Tome family frame (referenced by CATEGORY_FALLBACK patterns at lines 1066-1067)
  'tome_lesserFlame',
  // ── Dungeon perks + hub goods (G3/G4, 2026-12-14) ─────────────────────
  // The four perk charms use the charm silhouette family; voxel pack/trophy
  // get frames of their own so they do not collapse into unknown_item.
  'perk_chain_lightning',
  'perk_frost_nova',
  'perk_dash_boots',
  'perk_vampiric_edge',
  'voxel_block_pack',
  'hub_trophy',
  // ── E3 gathering materials & crafted goods (2026-12-15) ─────────────────
  // Shared-contracts item-catalog rows; each keeps its own frame so the
  // gathering UI, recipes and the auction house do not collapse to one gray box.
  'silver_bass',
  'gold_carp',
  'cursed_eel',
  'iron_ore',
  'starsteel_shard',
  'sunroot',
  'moonflower',
  'tonic_robust',
  'draught_arcane',
  'stew_bodo',
  'elixir_night_hunter',
  'whetstone_starsteel',
  'polish_prismatic',
] as const;

const aliasMap: Record<string, string> = {
  pickup_medkit: 'health_small',
  pickup_ammo_box: 'ammo_shells',
  pickup_shotgun: 'weapon_shotgun',
  // ── Prefix mismatches: the frontier archetypes name their weapons WITHOUT
  // the `weapon_` prefix the atlas frames use, so a loadout item that HAS a
  // frame (`weapon_poisonBlowgun`) was missing it by spelling alone. Mapping
  // here reuses the drawn frame instead of duplicating it — the same reason
  // the three pickup aliases exist.
  pistol: 'weapon_pistol',
  shotgun: 'weapon_shotgun',
  shortsword: 'weapon_shortsword',
  knife: 'weapon_knife',
  macuahuitl: 'weapon_macuahuitl',
  poisonBlowgun: 'weapon_poisonBlowgun',
  spiritSwarmStaff: 'weapon_spiritSwarmStaff',
  // The assault rifle exists in the inventory catalog but the atlas frame is
  // the plain rifle; the two are the same silhouette at icon size.
  weapon_rifle_ar: 'weapon_rifle',
  // The unprefixed `soulstone` row and `material_soulstone` are the same item
  // under two ids (both labelled "Soulstone"), so it reuses the drawn frame
  // rather than duplicating it. Found 2026-11-04, when the W15 catalog
  // unification made the item catalog the single list the icon test reads: the
  // three ids below reached `unknown_item` and nothing had compared them.
  soulstone: 'material_soulstone',
};

let atlasCache: AtlasBundle | null = null;
const frameUrlCache = new Map<string, string>();
const frameCanvasCache = new Map<string, HTMLCanvasElement>();
const frameTextureCache = new Map<string, THREE.Texture>();

function normalizePalette(itemId: string): IconPalette {
  if (/shotgun/i.test(itemId)) return { background: '#21160d', foreground: '#d8b16a', accent: '#f1dfb3' };
  if (/pistol|9mm/i.test(itemId)) return { background: '#101826', foreground: '#85b7ff', accent: '#d8ebff' };
  if (/rifle|mag/i.test(itemId)) return { background: '#112016', foreground: '#78d19a', accent: '#dff7e8' };
  if (/smg/i.test(itemId)) return { background: '#111922', foreground: '#87d0d8', accent: '#d9f7f9' };
  if (/knife/i.test(itemId)) return { background: '#171717', foreground: '#dadada', accent: '#ffffff' };
  if (/health|med|stim/i.test(itemId)) return { background: '#2a1010', foreground: '#ff7272', accent: '#ffe1e1' };
  if (/shell/i.test(itemId)) return { background: '#281706', foreground: '#ffbf66', accent: '#fff1d6' };
  if (/armor|vest|helmet/i.test(itemId)) return { background: '#10182c', foreground: '#8ea8ff', accent: '#edf2ff' };
  if (/physgun/i.test(itemId)) return { background: '#081828', foreground: '#57d9ff', accent: '#d7fbff' };
  if (/grenade/i.test(itemId)) return { background: '#18200e', foreground: '#b2d36d', accent: '#f1ffd0' };
  if (/key/i.test(itemId)) return { background: '#241d0a', foreground: '#f0cf72', accent: '#fff4c6' };
  if (/gold/i.test(itemId)) return { background: '#241a05', foreground: '#f7d15c', accent: '#fff0b0' };
  if (/data/i.test(itemId)) return { background: '#0a1810', foreground: '#74d1a8', accent: '#d7ffee' };
  // ── Frontier wave ─────────────────────────────────────────────────────────
  // Per-family bases, with per-item overrides where the item's identity is
  // carried by colour (the ashen heart is ember, the sigil is gold). Shape
  // does the rest of the distinguishing.
  if (itemId.startsWith('charm_')) {
    if (/ashen/i.test(itemId)) return { background: '#2b1008', foreground: '#ff8a4a', accent: '#ffd9b0' };
    if (/ancient/i.test(itemId)) return { background: '#2a2108', foreground: '#f2cf6b', accent: '#fff3c8' };
    if (/hollow/i.test(itemId)) return { background: '#14141f', foreground: '#9aa7d8', accent: '#e8ecff' };
    if (/hunters/i.test(itemId)) return { background: '#1e1a10', foreground: '#d8c48a', accent: '#f5ecd2' };
    return { background: '#1a1226', foreground: '#c48ae0', accent: '#eedcff' };
  }
  if (itemId.startsWith('material_')) {
    if (/soulstone/i.test(itemId)) return { background: '#0e1a24', foreground: '#6fd8ff', accent: '#d2f4ff' };
    if (/tempering/i.test(itemId)) return { background: '#101c22', foreground: '#7fd4e8', accent: '#d4f2fb' };
    if (/wardstone/i.test(itemId)) return { background: '#1c1a16', foreground: '#b8a888', accent: '#e8dfc8' };
    if (/catalyst/i.test(itemId)) return { background: '#1a2018', foreground: '#a8d878', accent: '#e0f5c8' };
    return { background: '#201a14', foreground: '#d8b878', accent: '#f5e8cc' };
  }
  if (itemId.startsWith('rune_')) {
    if (/elemental/i.test(itemId)) return { background: '#1c1018', foreground: '#ff7a9a', accent: '#ffd2de' };
    if (/recoil/i.test(itemId)) return { background: '#141a22', foreground: '#8ab8ff', accent: '#d8e8ff' };
    return { background: '#1e1218', foreground: '#e8789a', accent: '#ffd8e4' };
  }
  // ── Tropical/mount wave ───────────────────────────────────────────────────
  // The second content wave added ~55 more ids (weapons, consumables, ammo,
  // armor, jewelry, mount gear). Family-level bases again; the silhouettes
  // below carry the per-item identity.
  if (itemId.startsWith('mount_gear_')) return { background: '#1d1710', foreground: '#c8a06a', accent: '#e8d2a8' };
  if (/amulet|ring/i.test(itemId)) return { background: '#1a1418', foreground: '#e0c060', accent: '#fff0c0' };
  if (/elixir|tonic|antivenin|bandage|stamina/i.test(itemId)) return { background: '#14201a', foreground: '#8ad8a0', accent: '#d8f5e0' };
  if (/drift_bomb|device/i.test(itemId)) return { background: '#1c1414', foreground: '#e08a6a', accent: '#ffd0b8' };
  if (/fireball|debug/i.test(itemId)) return { background: '#241408', foreground: '#ff9a4a', accent: '#ffd8a8' };
  if (/arrow/i.test(itemId)) return { background: '#1a1a12', foreground: '#d8c898', accent: '#f0e8c8' };
  if (/battery/i.test(itemId)) return { background: '#121a14', foreground: '#8ad8c0', accent: '#c8f0e0' };
  if (/boots|gloves|belt/i.test(itemId)) return { background: '#181820', foreground: '#a8a8c0', accent: '#d8d8e8' };
  if (/staff|lantern|caster/i.test(itemId)) return { background: '#181420', foreground: '#b89ad8', accent: '#e0d0f5' };
  if (/bow/i.test(itemId)) return { background: '#1a1810', foreground: '#c8b078', accent: '#e8d8b0' };
  if (/scythe|glaive|halberd|axe|hammer|mace|cudgel/i.test(itemId)) return { background: '#1c1a18', foreground: '#b0a898', accent: '#d8d0c0' };
  if (/sword|blade|dagger|sabre|katana/i.test(itemId)) return { background: '#161c24', foreground: '#a8c0d8', accent: '#d8e8f5' };
  // ── The six stragglers, by what they ARE ───────────────────────────────
  // The wayfarer's reis is a traveller's blade; the titan breaker is a siege
  // maul; the warden's stave is a casting rod. Each takes the palette of the
  // family it belongs to, so it reads as that family and not as a stranger.
  if (/wayfarer_reis/i.test(itemId)) return { background: '#161c24', foreground: '#a8c0d8', accent: '#d8e8f5' };
  if (/titan_breaker/i.test(itemId)) return { background: '#1c1a18', foreground: '#b0a898', accent: '#d8d0c0' };
  if (/warden_stave/i.test(itemId)) return { background: '#181420', foreground: '#b89ad8', accent: '#e0d0f5' };
  // The three consumables: a green draught, a bound scroll, and plain rations.
  if (/antidote/i.test(itemId)) return { background: '#14201a', foreground: '#8ad8a0', accent: '#d8f5e0' };
  if (/scroll/i.test(itemId)) return { background: '#1e1a14', foreground: '#d8c898', accent: '#f0e8c8' };
  if (/ration/i.test(itemId)) return { background: '#221a12', foreground: '#c8a878', accent: '#e8d8b8' };
  if (/launcher|plasma|arc|flame|nail/i.test(itemId)) return { background: '#1a1620', foreground: '#c08ad8', accent: '#e8d0f5' };
  if (/torch/i.test(itemId)) return { background: '#1a1410', foreground: '#ff9b32', accent: '#ffcc80' };
  if (/tome/i.test(itemId)) return { background: '#0a1a2a', foreground: '#7ce8ff', accent: '#c0f0ff' };
  return { background: '#151515', foreground: '#b8b8b8', accent: '#f2f2f2' };
}

function createAtlasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function drawFrame(ctx: CanvasRenderingContext2D, palette: IconPalette): void {
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

  const gradient = ctx.createLinearGradient(0, 0, 0, ICON_SIZE);
  gradient.addColorStop(0, 'rgba(255,255,255,0.16)');
  gradient.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);

  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, ICON_SIZE - 2, ICON_SIZE - 2);
}

function drawWeapon(ctx: CanvasRenderingContext2D, itemId: string, palette: IconPalette): void {
  ctx.save();
  ctx.translate(32, 30);
  ctx.fillStyle = palette.foreground;
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2;

  if (/shotgun/i.test(itemId)) {
    ctx.fillRect(-20, -3, 34, 6);
    ctx.fillRect(10, -2, 14, 4);
    ctx.fillRect(-6, 2, 7, 16);
    ctx.beginPath();
    ctx.moveTo(-4, 14);
    ctx.lineTo(-13, 22);
    ctx.lineTo(-8, 22);
    ctx.lineTo(0, 16);
    ctx.closePath();
    ctx.fill();
  } else if (/pistol/i.test(itemId)) {
    ctx.fillRect(-14, -4, 22, 8);
    ctx.fillRect(8, -2, 10, 4);
    ctx.fillRect(-6, 4, 7, 15);
    ctx.beginPath();
    ctx.moveTo(-6, 18);
    ctx.lineTo(-12, 18);
    ctx.lineTo(-8, 8);
    ctx.lineTo(-1, 8);
    ctx.closePath();
    ctx.fill();
  } else if (/rifle/i.test(itemId)) {
    ctx.fillRect(-23, -3, 40, 6);
    ctx.fillRect(14, -2, 13, 4);
    ctx.fillRect(-2, 2, 6, 18);
    ctx.fillRect(-18, 3, 9, 4);
    ctx.beginPath();
    ctx.moveTo(-16, 8);
    ctx.lineTo(-21, 15);
    ctx.lineTo(-18, 16);
    ctx.lineTo(-10, 10);
    ctx.closePath();
    ctx.fill();
  } else if (/smg/i.test(itemId)) {
    ctx.fillRect(-16, -4, 24, 8);
    ctx.fillRect(7, -2, 8, 4);
    ctx.fillRect(-2, 4, 6, 14);
    ctx.fillRect(-10, 5, 6, 3);
  } else if (/knife|dagger|karambit/i.test(itemId)) {
    ctx.rotate(-0.45);
    ctx.fillRect(-2, -18, 4, 24);
    ctx.beginPath();
    ctx.moveTo(-2, -18);
    ctx.lineTo(0, -28);
    ctx.lineTo(2, -18);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-5, 5, 10, 4);
  } else if (/sword|blade|sabre|katana/i.test(itemId)) {
    // Straight blade, crossguard, wrapped grip.
    ctx.translate(0, 2);
    ctx.fillRect(-3, -24, 6, 34);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-11, 8, 22, 4);
    ctx.fillStyle = palette.foreground;
    ctx.fillRect(-3, 12, 6, 10);
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(0, 24, 3, 0, Math.PI * 2);
    ctx.fill();
  } else if (/bow|crossbow/i.test(itemId)) {
    // Limb, string, nocked arrow.
    ctx.strokeStyle = palette.foreground;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(6, 0, 20, Math.PI * 0.35, Math.PI * 1.65);
    ctx.stroke();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(20, -13);
    ctx.lineTo(20, 13);
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-16, -1, 30, 2);
    ctx.beginPath();
    ctx.moveTo(16, 0);
    ctx.lineTo(9, -4);
    ctx.lineTo(9, 4);
    ctx.closePath();
    ctx.fill();
  } else if (/gold[_-]?bag/i.test(itemId)) {
    // THE GOLD BAG, and it is not a coin. A coin is currency; a bag is the THING
    // A PLAYER THROWS, and a hotbar cell holding one has to read as an object
    // rather than as money. Without this branch the `/gold/i` fallback in
    // `CATEGORY_FALLBACK` would hand out the coin frame — which is why
    // `gold_bag` is declared as a real frame and not left to the chain.
    //
    // A tied pouch: a body, a neck, and coins spilling over the lip.
    ctx.fillStyle = palette.foreground;
    ctx.beginPath();
    ctx.moveTo(-11, -6);
    ctx.quadraticCurveTo(-15, 14, 0, 22);
    ctx.quadraticCurveTo(15, 14, 11, -6);
    ctx.closePath();
    ctx.fill();
    // The neck and its tie.
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-11, -12, 22, 7);
    ctx.fillRect(-13, -9, 26, 3);
    // Coins over the lip, so the silhouette says what the bag holds at 32px.
    ctx.fillStyle = '#d8a531';
    ctx.beginPath();
    ctx.arc(-5, -14, 4, 0, Math.PI * 2);
    ctx.arc(4, -15, 4.5, 0, Math.PI * 2);
    ctx.arc(0, -19, 3.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (/staff|lantern|caster/i.test(itemId)) {
    // Shaft with a floating head.
    ctx.fillStyle = palette.foreground;
    ctx.fillRect(-2, -6, 4, 28);
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(0, -14, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = palette.foreground;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-7, -14);
    ctx.lineTo(7, -14);
    ctx.moveTo(0, -21);
    ctx.lineTo(0, -7);
    ctx.stroke();
  } else if (/axe|hammer|mace|scythe|glaive|halberd|cudgel|club/i.test(itemId)) {
    // Hafted: shaft plus a head whose shape reads as the weapon class.
    ctx.fillStyle = palette.foreground;
    ctx.fillRect(-2, -4, 4, 26);
    ctx.fillStyle = palette.accent;
    if (/scythe|glaive/i.test(itemId)) {
      ctx.beginPath();
      ctx.moveTo(-2, -22);
      ctx.quadraticCurveTo(14, -16, 18, -2);
      ctx.quadraticCurveTo(8, -12, -2, -10);
      ctx.closePath();
      ctx.fill();
    } else if (/axe/i.test(itemId)) {
      ctx.beginPath();
      ctx.moveTo(0, -22);
      ctx.quadraticCurveTo(16, -16, 12, -2);
      ctx.lineTo(0, -6);
      ctx.closePath();
      ctx.fill();
    } else if (/halberd/i.test(itemId)) {
      ctx.fillRect(-8, -26, 5, 16);
      ctx.beginPath();
      ctx.moveTo(-10, -26);
      ctx.lineTo(6, -18);
      ctx.lineTo(-4, -14);
      ctx.closePath();
      ctx.fill();
    } else if (/hammer/i.test(itemId)) {
      ctx.fillRect(-9, -26, 18, 12);
      ctx.fillRect(-3, -14, 6, 8);
    } else if (/mace/i.test(itemId)) {
      ctx.beginPath();
      ctx.arc(0, -16, 8, 0, Math.PI * 2);
      ctx.fill();
      for (const angle of [0.6, 2.2, 3.8, 5.4]) {
        ctx.beginPath();
        ctx.arc(Math.cos(angle) * 9, -16 + Math.sin(angle) * 9, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // cudgel: a weighted club.
      ctx.fillRect(-4, -24, 8, 10);
      ctx.fillRect(-3, -14, 6, 8);
    }
  } else if (/launcher|plasma|arc|flame|nail|revolver|repeater/i.test(itemId)) {
    // Heavy guns: a body, a drum or tank, and a class-defining muzzle.
    ctx.fillRect(-16, -5, 26, 10);
    ctx.fillStyle = palette.accent;
    if (/revolver/i.test(itemId)) {
      ctx.beginPath();
      ctx.arc(2, 7, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.foreground;
      ctx.fillRect(-8, -1, 18, 5);
    } else if (/repeater/i.test(itemId)) {
      ctx.fillRect(-6, 5, 5, 12);
      ctx.fillStyle = palette.foreground;
      ctx.fillRect(-4, 8, 16, 4);
    } else if (/flame/i.test(itemId)) {
      ctx.beginPath();
      ctx.arc(-12, 0, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.foreground;
      ctx.fillRect(-4, -4, 22, 8);
    } else {
      ctx.fillRect(10, -8, 10, 8);
      ctx.fillStyle = palette.foreground;
      ctx.fillRect(20, -3, 8, 6);
      if (/arc|plasma/i.test(itemId)) {
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(26, -6);
        ctx.lineTo(30, 3);
        ctx.moveTo(26, 6);
        ctx.lineTo(30, -3);
        ctx.stroke();
      }
    }
  } else {
    ctx.fillRect(-15, -4, 24, 8);
    ctx.fillRect(9, -1, 12, 2);
    ctx.fillRect(-4, 4, 8, 14);
    ctx.strokeStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(18, -8);
    ctx.lineTo(24, -14);
    ctx.moveTo(19, 0);
    ctx.lineTo(28, 0);
    ctx.moveTo(18, 8);
    ctx.lineTo(24, 14);
    ctx.stroke();
  }

  ctx.restore();
}

function drawAmmo(ctx: CanvasRenderingContext2D, itemId: string, palette: IconPalette): void {
  ctx.save();
  ctx.fillStyle = palette.foreground;
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2;

  if (/arrow/i.test(itemId)) {
    // A fletched bundle: three shafts, fletching at one end.
    for (const x of [20, 30, 40]) {
      ctx.fillRect(x, 10, 2, 34);
      ctx.fillStyle = palette.accent;
      ctx.beginPath();
      ctx.moveTo(x - 4, 10);
      ctx.lineTo(x + 1, 4);
      ctx.lineTo(x + 6, 10);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = palette.foreground;
      ctx.beginPath();
      ctx.moveTo(x - 2, 44);
      ctx.lineTo(x + 1, 50);
      ctx.lineTo(x + 4, 44);
      ctx.closePath();
      ctx.fill();
    }
  } else if (/battery/i.test(itemId)) {
    // A flat cell with a terminal nub.
    ctx.fillRect(18, 20, 28, 24);
    ctx.strokeRect(18, 20, 28, 24);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(27, 14, 10, 6);
    ctx.fillRect(24, 46, 16, 4);
  } else if (/shell|12ga/i.test(itemId)) {
    for (const x of [18, 28, 38]) {
      ctx.fillRect(x, 16, 7, 26);
      ctx.fillStyle = palette.accent;
      ctx.fillRect(x, 38, 7, 6);
      ctx.fillStyle = palette.foreground;
    }
  } else if (/mag|556/i.test(itemId)) {
    ctx.translate(32, 30);
    ctx.rotate(0.1);
    ctx.fillRect(-8, -18, 16, 34);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-8, -18, 16, 6);
  } else {
    for (const x of [22, 32]) {
      ctx.fillRect(x, 14, 6, 28);
      ctx.fillStyle = palette.accent;
      ctx.beginPath();
      ctx.moveTo(x, 14);
      ctx.lineTo(x + 3, 8);
      ctx.lineTo(x + 6, 14);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = palette.foreground;
    }
  }

  ctx.restore();
}

function drawSupport(ctx: CanvasRenderingContext2D, itemId: string, palette: IconPalette): void {
  ctx.save();
  ctx.fillStyle = palette.foreground;
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 3;

  if (/mount_gear/i.test(itemId)) {
    // Tack: a saddle, a barding plate, or a pair of bags.
    if (/saddle/i.test(itemId)) {
      ctx.beginPath();
      ctx.moveTo(14, 34);
      ctx.quadraticCurveTo(32, 18, 50, 34);
      ctx.quadraticCurveTo(32, 42, 14, 34);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeRect(24, 22, 16, 8);
    } else if (/barding/i.test(itemId)) {
      ctx.beginPath();
      ctx.moveTo(20, 16);
      ctx.lineTo(32, 10);
      ctx.lineTo(44, 16);
      ctx.lineTo(46, 38);
      ctx.lineTo(32, 50);
      ctx.lineTo(18, 38);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(24, 26);
      ctx.lineTo(40, 26);
      ctx.moveTo(26, 34);
      ctx.lineTo(38, 34);
      ctx.stroke();
    } else {
      // bags: two hanging pouches on a strap.
      ctx.beginPath();
      ctx.moveTo(16, 20);
      ctx.lineTo(48, 20);
      ctx.stroke();
      ctx.fillRect(17, 22, 12, 20);
      ctx.fillRect(35, 22, 12, 20);
      ctx.strokeRect(17, 22, 12, 20);
      ctx.strokeRect(35, 22, 12, 20);
    }
  } else if (/amulet|ring/i.test(itemId)) {
    // A worn pendant: band plus hanging charm.
    ctx.beginPath();
    ctx.arc(32, 26, 13, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
    ctx.fillStyle = palette.foreground;
    if (/amulet/i.test(itemId)) {
      ctx.beginPath();
      ctx.moveTo(32, 32);
      ctx.lineTo(41, 42);
      ctx.lineTo(32, 52);
      ctx.lineTo(23, 42);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(32, 38, 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = palette.accent;
      ctx.beginPath();
      ctx.arc(32, 38, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (/elixir|tonic|antivenin|bandage|stamina/i.test(itemId)) {
    // Consumables: a vial, or a wrapped roll.
    if (/bandage/i.test(itemId)) {
      ctx.fillRect(22, 20, 20, 24);
      ctx.strokeRect(22, 20, 20, 24);
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(22, 27);
      ctx.lineTo(42, 27);
      ctx.moveTo(22, 36);
      ctx.lineTo(42, 36);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(24, 14);
      ctx.lineTo(40, 14);
      ctx.lineTo(40, 24);
      ctx.lineTo(46, 40);
      ctx.quadraticCurveTo(32, 54, 18, 40);
      ctx.lineTo(24, 24);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = palette.accent;
      ctx.fillRect(26, 16, 12, 5);
    }
  } else if (/drift_bomb|device|fireball|debug/i.test(itemId)) {
    if (/fireball|debug/i.test(itemId)) {
      ctx.beginPath();
      ctx.arc(32, 34, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = palette.accent;
      ctx.beginPath();
      ctx.moveTo(32, 12);
      ctx.quadraticCurveTo(40, 18, 32, 24);
      ctx.stroke();
    } else {
      // device: a cased box with an antenna.
      ctx.fillRect(18, 24, 28, 20);
      ctx.strokeRect(18, 24, 28, 20);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(32, 24);
      ctx.lineTo(32, 10);
      ctx.stroke();
      ctx.fillStyle = palette.accent;
      ctx.fillRect(30, 7, 4, 4);
      ctx.fillStyle = palette.foreground;
      ctx.fillRect(24, 30, 6, 8);
    }
  } else if (/boots|gloves|belt/i.test(itemId)) {
    if (/belt/i.test(itemId)) {
      ctx.fillRect(14, 26, 36, 12);
      ctx.strokeRect(14, 26, 36, 12);
      ctx.fillStyle = palette.accent;
      ctx.fillRect(27, 22, 10, 20);
    } else if (/boots/i.test(itemId)) {
      ctx.fillRect(20, 16, 10, 26);
      ctx.fillRect(34, 20, 10, 22);
      ctx.strokeRect(20, 16, 10, 26);
      ctx.strokeRect(34, 20, 10, 22);
      ctx.fillStyle = palette.accent;
      ctx.fillRect(34, 40, 12, 4);
    } else {
      ctx.fillRect(20, 22, 24, 16);
      ctx.strokeRect(20, 22, 24, 16);
      ctx.fillStyle = palette.accent;
      ctx.fillRect(26, 26, 5, 8);
      ctx.fillRect(34, 26, 5, 8);
    }
  } else if (/health|med|stim/i.test(itemId)) {
    ctx.fillRect(18, 18, 28, 28);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(29, 22, 6, 20);
    ctx.fillRect(22, 29, 20, 6);
  } else if (/armor|vest|helmet/i.test(itemId)) {
    ctx.beginPath();
    ctx.moveTo(18, 18);
    ctx.lineTo(32, 12);
    ctx.lineTo(46, 18);
    ctx.lineTo(42, 42);
    ctx.lineTo(32, 50);
    ctx.lineTo(22, 42);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (/grenade/i.test(itemId)) {
    ctx.beginPath();
    ctx.arc(32, 34, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(27, 14, 10, 8);
    ctx.strokeRect(25, 10, 14, 8);
  } else if (/key/i.test(itemId)) {
    ctx.beginPath();
    ctx.arc(24, 30, 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillRect(30, 28, 16, 5);
    ctx.fillRect(40, 28, 3, 10);
    ctx.fillRect(45, 28, 3, 7);
  } else if (/gold/i.test(itemId)) {
    ctx.beginPath();
    ctx.arc(32, 32, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (/data/i.test(itemId)) {
    ctx.fillRect(18, 14, 28, 36);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(22, 20, 20, 3);
    ctx.fillRect(22, 27, 16, 3);
    ctx.fillRect(22, 34, 18, 3);
  } else if (/torch/i.test(itemId)) {
    // Torch: a wooden stick with a flame on top.
    ctx.fillStyle = palette.foreground;
    ctx.fillRect(28, 24, 8, 30);
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(32, 8);
    ctx.quadraticCurveTo(42, 18, 36, 24);
    ctx.quadraticCurveTo(32, 28, 28, 24);
    ctx.quadraticCurveTo(22, 18, 32, 8);
    ctx.closePath();
    ctx.fill();
  } else if (/tome/i.test(itemId)) {
    // Tome: a book with ice crystals.
    ctx.fillStyle = palette.foreground;
    ctx.fillRect(16, 14, 32, 36);
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(16, 14, 32, 36);
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(32, 20);
    ctx.lineTo(36, 28);
    ctx.lineTo(32, 36);
    ctx.lineTo(28, 28);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.fillRect(16, 16, 32, 32);
  }

  ctx.restore();
}

/**
 * Frontier wave: charms, materials, runes.
 *
 * All three families share a pendant silhouette — a chain, a body, a highlight
 * — because they are all "a small thing that hangs off a belt", and the
 * per-item BODY differs. The shapes are deliberately coarse (the whole atlas is
 * 64 px and nearest-filtered): a charm reads as its body outline, not as detail.
 */
function drawCharm(ctx: CanvasRenderingContext2D, itemId: string, palette: IconPalette): void {
  ctx.save();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2;

  // Chain: two strands from the top corners to the body's anchor.
  ctx.beginPath();
  ctx.moveTo(22, 6);
  ctx.lineTo(29, 18);
  ctx.moveTo(42, 6);
  ctx.lineTo(35, 18);
  ctx.stroke();

  ctx.fillStyle = palette.foreground;
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2;
  ctx.translate(32, 36);

  if (/tooth/i.test(itemId)) {
    // A fang: curved triangle, hollow at the root.
    ctx.beginPath();
    ctx.moveTo(-9, -14);
    ctx.quadraticCurveTo(11, -6, 6, 18);
    ctx.quadraticCurveTo(-2, 8, -9, -14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (/pilgrims_mark/i.test(itemId)) {
    // A pilgrim's seal: disc with a shell fan across it.
    ctx.beginPath();
    ctx.arc(0, 0, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    for (const angle of [-0.5, 0, 0.5]) {
      ctx.beginPath();
      ctx.moveTo(0, 6);
      ctx.lineTo(Math.sin(angle) * 11, -6);
      ctx.lineTo(Math.sin(angle) * 5, 6);
      ctx.closePath();
      ctx.fill();
    }
  } else if (/black_iron_fragment/i.test(itemId)) {
    // A jagged shard, broken at the top edge.
    ctx.beginPath();
    ctx.moveTo(-11, -8);
    ctx.lineTo(-2, -16);
    ctx.lineTo(8, -6);
    ctx.lineTo(12, 10);
    ctx.lineTo(-4, 16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(-2, -14);
    ctx.lineTo(2, 4);
    ctx.lineTo(9, 9);
    ctx.stroke();
  } else if (/ashen_heart/i.test(itemId)) {
    ctx.beginPath();
    ctx.moveTo(0, 14);
    ctx.bezierCurveTo(-16, 0, -12, -14, 0, -5);
    ctx.bezierCurveTo(12, -14, 16, 0, 0, 14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (/fortune_seal/i.test(itemId)) {
    // A stamped square seal with a fortune stroke inside.
    ctx.fillRect(-12, -13, 24, 26);
    ctx.strokeRect(-12, -13, 24, 26);
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-6, 0);
    ctx.lineTo(-1, 6);
    ctx.lineTo(7, -6);
    ctx.stroke();
  } else if (/martyrs_token/i.test(itemId)) {
    ctx.beginPath();
    ctx.arc(0, 0, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.stroke();
  } else if (/hollow_eye/i.test(itemId)) {
    ctx.beginPath();
    ctx.moveTo(-14, 0);
    ctx.quadraticCurveTo(0, -12, 14, 0);
    ctx.quadraticCurveTo(0, 12, -14, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // ancient_sigil: the grand charm — a cut gem with a sparkle.
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(12, -4);
    ctx.lineTo(0, 16);
    ctx.lineTo(-12, -4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(-12, -4);
    ctx.lineTo(12, -4);
    ctx.moveTo(0, -16);
    ctx.lineTo(0, 16);
    ctx.stroke();
  }

  ctx.restore();
}

function drawMaterial(ctx: CanvasRenderingContext2D, itemId: string, palette: IconPalette): void {
  ctx.save();
  ctx.fillStyle = palette.foreground;
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2;
  ctx.translate(32, 32);

  if (/tempering_shard/i.test(itemId)) {
    // A shard of tempering steel: tall crystal with a facet line.
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.lineTo(9, 2);
    ctx.lineTo(4, 17);
    ctx.lineTo(-6, 15);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, -18);
    ctx.lineTo(-1, 6);
    ctx.lineTo(-6, 15);
    ctx.stroke();
  } else if (/wardstone/i.test(itemId)) {
    // A hewn rune stone: block with two carved ticks.
    ctx.fillRect(-13, -14, 26, 28);
    ctx.strokeRect(-13, -14, 26, 28);
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-6, -5);
    ctx.lineTo(6, -5);
    ctx.moveTo(-3, 3);
    ctx.lineTo(4, 3);
    ctx.stroke();
  } else if (/catalyst/i.test(itemId)) {
    // A reagent vial.
    ctx.strokeRect(-7, -16, 14, 10);
    ctx.fillRect(-8, -6, 16, 21);
    ctx.strokeRect(-8, -6, 16, 21);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-6, -1, 12, 14);
  } else if (/purification_seal/i.test(itemId)) {
    // A paper seal: sheet with two hanging strips.
    ctx.fillRect(-11, -15, 22, 28);
    ctx.strokeRect(-11, -15, 22, 28);
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-5, -8);
    ctx.lineTo(5, -8);
    ctx.moveTo(-5, -1);
    ctx.lineTo(5, -1);
    ctx.stroke();
  } else {
    // soulstone: the grand material — a lit orb.
    ctx.beginPath();
    ctx.arc(0, 2, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(0, 2, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-2, -18, 4, 6);
    ctx.fillRect(-2, 16, 4, 6);
  }

  ctx.restore();
}

function drawRune(ctx: CanvasRenderingContext2D, itemId: string, palette: IconPalette): void {
  ctx.save();
  // Stone tile first, then the inscribed glyph.
  ctx.fillStyle = palette.background;
  ctx.strokeStyle = palette.foreground;
  ctx.lineWidth = 2;
  ctx.fillRect(14, 14, 36, 36);
  ctx.strokeRect(14, 14, 36, 36);

  ctx.translate(32, 32);
  ctx.fillStyle = palette.foreground;
  ctx.strokeStyle = palette.foreground;
  ctx.lineWidth = 3;

  if (/elemental/i.test(itemId)) {
    // Flame.
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.quadraticCurveTo(9, -2, 5, 6);
    ctx.quadraticCurveTo(2, 12, 0, 12);
    ctx.quadraticCurveTo(-2, 12, -5, 6);
    ctx.quadraticCurveTo(-9, -2, 0, -12);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(0, -4);
    ctx.lineTo(0, 8);
    ctx.stroke();
  } else if (/recoil/i.test(itemId)) {
    // A kicked-back arrow.
    ctx.beginPath();
    ctx.moveTo(-11, 6);
    ctx.lineTo(6, -9);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(6, -9);
    ctx.lineTo(-1, -8);
    ctx.moveTo(6, -9);
    ctx.lineTo(5, 0);
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    ctx.fillRect(-12, 4, 5, 5);
  } else {
    // lifesteal: a droplet.
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.quadraticCurveTo(10, 2, 0, 12);
    ctx.quadraticCurveTo(-10, 2, 0, -12);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(-3, 2, 2.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawItem(ctx: CanvasRenderingContext2D, itemId: string): void {
  const palette = normalizePalette(itemId);
  drawFrame(ctx, palette);
  if (/weapon|physgun|knife|pistol|shotgun|rifle|smg/i.test(itemId)) {
    drawWeapon(ctx, itemId, palette);
  } else if (/ammo|shell|9mm|mag/i.test(itemId)) {
    drawAmmo(ctx, itemId, palette);
  } else if (itemId.startsWith('charm_')) {
    drawCharm(ctx, itemId, palette);
  } else if (itemId.startsWith('material_')) {
    drawMaterial(ctx, itemId, palette);
  } else if (itemId.startsWith('rune_')) {
    drawRune(ctx, itemId, palette);
  } else {
    drawSupport(ctx, itemId, palette);
  }
}

/**
 * The frame an item id should draw, resolved by CATEGORY when the id has none.
 *
 * WHAT WAS WRONG: every id that was not a literal key in `ITEM_IDS` and not in
 * `aliasMap` fell through to `'unknown_item'` — one shared grey box with a
 * question mark on it. Fourteen ids in the server's own item catalog land there,
 * including `weapon_bow`, which is the frontier's starting Longbow. So the one
 * item every player holds from the first second of the game was a grey box, and
 * so were `health_medium`, `ammo_rifle`, `armor_leather`, `potion_heal`,
 * `rune_shard`, `weapon_scimitar` and every gold tier past `gold_coin`.
 *
 * WHY A CATEGORY CHAIN AND NOT MORE ALIASES: the server is free to add items, and
 * an alias must be written by hand for each one. A chain keyed on the WORD IN THE
 * ID — which the engine already uses to pick a silhouette (`/bow/i` in
 * `drawWeapon`, `/ammo|mag/i` in `drawAmmo`) — answers new ids without a code
 * change, and it fails in the direction that is SAFE: an unknown id still gets a
 * plausible silhouette for its kind rather than a shared shrug.
 *
 * WHY IT IS A LIST AND NOT A REGEX CASCADE: a fallback chain that cannot be
 * inspected is a fallback nobody can test, and the order decides the winner when
 * an id matches more than one entry (`weapon_bow` matches the weapon shadows and
 * a hypothetical `bow_string` would too). First match wins, and the list is the
 * whole rule.
 *
 * A MATCH IS NOT A HINT. `weapon_knife` resolves to `weapon_knife` because that
 * frame exists; the chain is only entered when the exact id and the alias map have
 * both missed, so nothing here can shadow an existing frame.
 */
const CATEGORY_FALLBACK: ReadonlyArray<readonly [RegExp, string]> = [
  // The order below reads roughly rarest-first, and each entry names the frame
  // that IS the category's representative.
  [/bow/i,                                              'weapon_quetzalBow'],
  [/crossbow/i,                                         'weapon_quetzalBow'],
  [/scimitar|katana|blade|sword|sabre|saber/i,          'weapon_macuahuitl'],
  [/karambit|knife|dagger|stilleto/i,                   'weapon_karambit'],
  [/(pistol|revolver)/i,                                'weapon_pistol'],
  [/(rifle| carbine )/i,                                'weapon_marksmanRifle'],
  [/shotgun|buck|flak/i,                                'weapon_pumpShotgun'],
  [/(smg|machine|mac)/i,                                'weapon_uzi'],
  [/(bow|arrow)/i,                                      'weapon_quetzalBow'],
  [/gold/i,                                             'gold_coin'],
  [/potion|stim|medkit|health|heal/i,                   'health_small'],
  [/(rune|shard|sigil)/i,                              'rune_elemental'],
  // Before the ammo row below: `tome_blood_mage` contains "mag", and the
  // first match wins — without this it resolved (wrongly) as ammunition.
  // `gauntlet` and `toast` likewise had no entry and fell to `unknown_item`.
  [/tome/i,                                             'tome_lesserFlame'],
  [/gauntlet/i,                                         'weapon_flamethrower'],
  [/toast/i,                                            'consumable_ration'],
  // Target was `ammo_9mm_mag`, a frame this atlas never draws (the frames are
  // `ammo_9mm`, `ammo_shells`, …), so the pattern matched and resolved nowhere.
  [/(rifle|pistol|mag|9mm|shell|ammo)/i,                'ammo_9mm'],
  // Target was `armor_chainmail`, a frame this atlas never draws, so the
  // pattern matched, resolved to nothing, and every armour id fell through to
  // `unknown_item`. `armor_vest` is the frame the family actually has.
  [/armor|leather|chain|plate|mail|robe|cloak|vest/i,  'armor_vest'],
  [/shield|buckler|tower/i,                            'shield_tower'],
  [/(charm|talisman|amulet)/i,                          'charm_widgets'],
  [/(ring|band|signet)/i,                              'ring_aether'],
  [/(amulet|neck|pendant)/i,                           'amulet_widgets'],
  [/(offhand|focus)/i,                                  'focus_widget'],
  [/(magic|spell|wand|staff)/i,                        'tome_lesserFlame'],
  [/(spellbook|tome|book)/i,                            'tome_lesserFlame'],
  [/(grenade|bomb|explosive)/i,                        'misc_coreCube'],
  [/(key|deed|voucher|token)/i,                        'misc_coreCube'],
  [/(ingot|ore|scrap|part|component|cloth|hide|bone|alloy|case|shard)/i, 'material_scrap'],
  [/(currency|coin|credits)/i,                         'gold_coin'],
];

function resolveFrameId(itemId: string): string {
  if (!itemId) return 'unknown_item';
  // 1. The exact frame, if this id has one.
  if (ITEM_IDS.includes(itemId as typeof ITEM_IDS[number])) return itemId;
  // 2. A declared alias.
  const aliased = aliasMap[itemId];
  if (aliased && ITEM_IDS.includes(aliased as typeof ITEM_IDS[number])) return aliased;
  // 3. THE CATEGORY CHAIN. Ordered, and first match wins — see the table above.
  //
  // This is what turns a new server item into a recognisable silhouette instead
  // of a shared grey box. The id is the only signal available here, so it is also
  // the only thing that can be asked, and the categories are the words the engine
  // already uses for shapes.
  for (const [pattern, frame] of CATEGORY_FALLBACK) {
    if (pattern.test(itemId)) return frame;
  }
  return 'unknown_item';
}

function ensureAtlas(): AtlasBundle {
  if (atlasCache) return atlasCache;
  const rows = Math.ceil(ITEM_IDS.length / ICON_COLUMNS);
  const canvas = document.createElement('canvas');
  canvas.width = ICON_COLUMNS * ICON_SIZE;
  canvas.height = rows * ICON_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to create item atlas canvas');
  }

  const frames: Record<string, SpriteFrame2D> = {};
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const [index, itemId] of ITEM_IDS.entries()) {
    const column = index % ICON_COLUMNS;
    const row = Math.floor(index / ICON_COLUMNS);
    const x = column * ICON_SIZE;
    const y = row * ICON_SIZE;
    ctx.save();
    ctx.translate(x, y);
    drawItem(ctx, itemId);
    ctx.restore();
    frames[itemId] = { id: itemId, x, y, width: ICON_SIZE, height: ICON_SIZE, anchorX: 0.5, anchorY: 0.5 };
  }

  atlasCache = {
    canvas,
    dataUrl: canvas.toDataURL('image/png'),
    texture: createAtlasTexture(canvas),
    frames,
    width: canvas.width,
    height: canvas.height,
  };
  return atlasCache;
}

function buildFrameCanvas(frameId: string): HTMLCanvasElement {
  const atlas = ensureAtlas();
  const frame = atlas.frames[frameId] ?? atlas.frames.unknown_item;
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to create extracted frame canvas');
  }
  ctx.drawImage(atlas.canvas, frame.x, frame.y, frame.width, frame.height, 0, 0, frame.width, frame.height);
  return canvas;
}

export function getItemIconAtlas(): SpriteAtlas2D {
  const atlas = ensureAtlas();
  return {
    id: ITEM_ICON_ATLAS_ID,
    texture: atlas.texture,
    width: atlas.width,
    height: atlas.height,
    frames: atlas.frames,
    image: atlas.canvas,
  };
}

export function getItemIconFrameId(itemId: string): string {
  return resolveFrameId(itemId);
}

export function getGeneratedItemIconUrl(itemId: string): string {
  const frameId = resolveFrameId(itemId);
  const existing = frameUrlCache.get(frameId);
  if (existing) return existing;
  const url = buildFrameCanvas(frameId).toDataURL('image/png');
  frameUrlCache.set(frameId, url);
  return url;
}

export function getGeneratedItemCanvas(itemId: string): HTMLCanvasElement {
  const frameId = resolveFrameId(itemId);
  const existing = frameCanvasCache.get(frameId);
  if (existing) return existing;
  const canvas = buildFrameCanvas(frameId);
  frameCanvasCache.set(frameId, canvas);
  return canvas;
}

export function getGeneratedItemTexture(itemId: string): THREE.Texture {
  const frameId = resolveFrameId(itemId);
  const existing = frameTextureCache.get(frameId);
  if (existing) return existing;
  const texture = createAtlasTexture(getGeneratedItemCanvas(frameId));
  frameTextureCache.set(frameId, texture);
  return texture;
}
