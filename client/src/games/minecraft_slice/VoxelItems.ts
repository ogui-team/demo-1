/**
 * VoxelItems
 * ==========
 * Item registry for the slice: the non-block half of the economy, plus the tool
 * tiers that make mining a progression rather than a click.
 *
 * Blocks are items too — `blockItemId()` maps a BlockId to its item form, so the
 * inventory never needs a second catalogue for "dirt". Everything else (sticks,
 * ingots, tools) is declared here.
 *
 * Engine-free on purpose, like the rest of the slice's data layer: this file plus
 * `VoxelCrafting` and `VoxelInventory` can be lifted into another world without
 * dragging THREE, the kernel or the render pipeline along.
 */

/** A block that is also an item. Block 0 (air) is not. */
export type ItemId = number;

export type ToolKind = 'pickaxe' | 'axe' | 'shovel' | 'sword' | 'none';

export type ItemCategory = 'block' | 'material' | 'tool' | 'food';

export interface ItemDefinition {
  readonly id: ItemId;
  readonly name: string;
  readonly label: string;
  readonly category: ItemCategory;
  /** Hex colour for the slot swatch and the 3D drop shape. */
  readonly color: number;
  readonly stackSize: number;
  readonly tool: ToolKind;
  /**
   * Mining speed multiplier. 1 is bare hands. A tool only helps on blocks whose
   * `requiredTool` matches its kind, which is what makes an iron pickaxe the
   * answer to stone rather than a flat upgrade.
   */
  readonly miningSpeed: number;
  /** Attack damage; swords and tools only. */
  readonly damage: number;
  /** How many hearts of food this restores, 0 = not food. */
  readonly nutrition: number;
  /** 0 = any, 1 = wood tier, 2 = stone, 3 = iron, 4 = diamond. */
  readonly tier: number;
}

// ─── Ids ──────────────────────────────────────────────────────────────────────
//
// Items own a flat id space shared with blocks: ids below BLOCK_ITEM_BASE mirror
// the block catalogue one-to-one, everything above it is slice-only. That keeps
// "mining dirt" a single code path in both directions — setBlock(blockId) and
// addItem(itemId) never have to agree on a translation table.

/** Ids >= this are not blocks. */
export const BLOCK_ITEM_BASE = 200;

export const ITEM = {
  // Block mirrors, 200.. = BlockId 0...
  GRASS_BLOCK: 201,
  DIRT_BLOCK: 202,
  STONE_BLOCK: 203,
  SAND_BLOCK: 204,
  LOG: 205,
  LEAVES_BLOCK: 206,
  PLANKS_BLOCK: 207,
  BRICK_BLOCK: 208,
  GLASS_BLOCK: 209,
  WATER_BUCKET: 210,
  LAMP_BLOCK: 211,
  BEDROCK_BLOCK: 212,
  GRAVEL_BLOCK: 213,
  SNOW_BLOCK: 214,

  // Materials
  STICK: 220,
  COAL: 221,
  IRON_INGOT: 222,
  GOLD_INGOT: 223,
  DIAMOND: 224,
  CRAFTING_TABLE: 225,

  // Tools, per tier
  WOODEN_PICKAXE: 230,
  STONE_PICKAXE: 231,
  IRON_PICKAXE: 232,
  DIAMOND_PICKAXE: 233,
  WOODEN_AXE: 234,
  STONE_AXE: 235,
  IRON_AXE: 236,
  DIAMOND_AXE: 237,
  WOODEN_SHOVEL: 238,
  STONE_SHOVEL: 239,
  IRON_SHOVEL: 240,
  DIAMOND_SHOVEL: 241,
  WOODEN_SWORD: 242,
  STONE_SWORD: 243,
  IRON_SWORD: 244,
  DIAMOND_SWORD: 245,

  // Food
  APPLE: 250,
  BREAD: 251,
} as const;

export type ItemName = keyof typeof ITEM;

function item(
  id: ItemId,
  name: string,
  label: string,
  category: ItemCategory,
  color: number,
  overrides: Partial<Omit<ItemDefinition, 'id' | 'name' | 'label' | 'category' | 'color'>> = {},
): ItemDefinition {
  return {
    id,
    name,
    label,
    category,
    color,
    stackSize: 64,
    tool: 'none',
    miningSpeed: 1,
    damage: 1,
    nutrition: 0,
    tier: 0,
    ...overrides,
  };
}

function toolSet(
  tier: number,
  material: string,
  materialColor: number,
  speed: number,
  damage: number,
  ids: { pickaxe: ItemId; axe: ItemId; shovel: ItemId; sword: ItemId },
): ItemDefinition[] {
  const suffix = `${material[0].toUpperCase()}${material.slice(1)}`;
  return [
    item(ids.pickaxe, `${material}_pickaxe`, `${suffix} Pickaxe`, 'tool', materialColor, {
      stackSize: 1, tool: 'pickaxe', miningSpeed: speed, damage: damage - 1, tier,
    }),
    item(ids.axe, `${material}_axe`, `${suffix} Axe`, 'tool', materialColor, {
      stackSize: 1, tool: 'axe', miningSpeed: speed, damage: damage + 1, tier,
    }),
    item(ids.shovel, `${material}_shovel`, `${suffix} Shovel`, 'tool', materialColor, {
      stackSize: 1, tool: 'shovel', miningSpeed: speed, damage: damage - 2, tier,
    }),
    item(ids.sword, `${material}_sword`, `${suffix} Sword`, 'tool', materialColor, {
      stackSize: 1, tool: 'sword', miningSpeed: speed, damage: damage + 3, tier,
    }),
  ];
}

interface ToolIdSet {
  pickaxe: ItemId;
  axe: ItemId;
  shovel: ItemId;
  sword: ItemId;
}

const MATERIALS: Record<string, { color: number; speed: number; damage: number; ids: ToolIdSet }> = {
  wooden: { color: 0xa8763e, speed: 2, damage: 3, ids: {
    pickaxe: ITEM.WOODEN_PICKAXE, axe: ITEM.WOODEN_AXE, shovel: ITEM.WOODEN_SHOVEL, sword: ITEM.WOODEN_SWORD,
  } },
  stone: { color: 0x8f8f8f, speed: 4, damage: 4, ids: {
    pickaxe: ITEM.STONE_PICKAXE, axe: ITEM.STONE_AXE, shovel: ITEM.STONE_SHOVEL, sword: ITEM.STONE_SWORD,
  } },
  iron: { color: 0xd8d8d8, speed: 6, damage: 5, ids: {
    pickaxe: ITEM.IRON_PICKAXE, axe: ITEM.IRON_AXE, shovel: ITEM.IRON_SHOVEL, sword: ITEM.IRON_SWORD,
  } },
  diamond: { color: 0x4fe0d0, speed: 8, damage: 6, ids: {
    pickaxe: ITEM.DIAMOND_PICKAXE, axe: ITEM.DIAMOND_AXE, shovel: ITEM.DIAMOND_SHOVEL, sword: ITEM.DIAMOND_SWORD,
  } },
};

const DEFS: ItemDefinition[] = [
  // Block mirrors
  item(ITEM.GRASS_BLOCK, 'grass_block', 'Grass Block', 'block', 0x6aa84f),
  item(ITEM.DIRT_BLOCK, 'dirt', 'Dirt', 'block', 0x8a6243),
  item(ITEM.STONE_BLOCK, 'cobblestone', 'Cobblestone', 'block', 0x8f8f8f),
  item(ITEM.SAND_BLOCK, 'sand', 'Sand', 'block', 0xe0d2a0),
  item(ITEM.LOG, 'oak_log', 'Oak Log', 'block', 0x9c7a4a),
  item(ITEM.LEAVES_BLOCK, 'oak_leaves', 'Oak Leaves', 'block', 0x3f7f2f),
  item(ITEM.PLANKS_BLOCK, 'oak_planks', 'Oak Planks', 'block', 0xc39a63),
  item(ITEM.BRICK_BLOCK, 'bricks', 'Bricks', 'block', 0x9c4a3c),
  item(ITEM.GLASS_BLOCK, 'glass', 'Glass', 'block', 0xcfe8f2),
  item(ITEM.WATER_BUCKET, 'water_bucket', 'Water Bucket', 'material', 0x3a6ec4, { stackSize: 1 }),
  item(ITEM.LAMP_BLOCK, 'lamp', 'Lamp', 'block', 0xfff2b0),
  item(ITEM.BEDROCK_BLOCK, 'bedrock', 'Bedrock', 'block', 0x4a4a4a),
  item(ITEM.GRAVEL_BLOCK, 'gravel', 'Gravel', 'block', 0x9a9a94),
  item(ITEM.SNOW_BLOCK, 'snow_block', 'Snow Block', 'block', 0xf4f8fb),

  // Materials
  item(ITEM.STICK, 'stick', 'Stick', 'material', 0xa8763e),
  item(ITEM.COAL, 'coal', 'Coal', 'material', 0x2b2b2b),
  item(ITEM.IRON_INGOT, 'iron_ingot', 'Iron Ingot', 'material', 0xd8d8d8),
  item(ITEM.GOLD_INGOT, 'gold_ingot', 'Gold Ingot', 'material', 0xf2c94c),
  item(ITEM.DIAMOND, 'diamond', 'Diamond', 'material', 0x4fe0d0),
  item(ITEM.CRAFTING_TABLE, 'crafting_table', 'Crafting Table', 'block', 0x8a6243),

  // Food
  item(ITEM.APPLE, 'apple', 'Apple', 'food', 0xd8433a, { nutrition: 4 }),
  item(ITEM.BREAD, 'bread', 'Bread', 'food', 0xd8a860, { nutrition: 5 }),

  // Tools, one tier per material, in declaration order
  ...Object.entries(MATERIALS).flatMap(([name, material], index) => toolSet(
    index + 1,
    name,
    material.color,
    material.speed,
    material.damage,
    material.ids,
  )),
];

export const ITEM_DEFS: ReadonlyMap<ItemId, ItemDefinition> = new Map(DEFS.map((def) => [def.id, def]));

export function getItemDef(id: ItemId): ItemDefinition | null {
  return ITEM_DEFS.get(id) ?? null;
}

export function itemLabel(id: ItemId): string {
  return ITEM_DEFS.get(id)?.label ?? 'Unknown';
}

export function isTool(id: ItemId): boolean {
  const def = ITEM_DEFS.get(id);
  return def !== undefined && def.tool !== 'none';
}

export function toolSpeed(id: ItemId): number {
  return ITEM_DEFS.get(id)?.miningSpeed ?? 1;
}

export function itemDamage(id: ItemId): number {
  return ITEM_DEFS.get(id)?.damage ?? 1;
}

// ─── Block ⇄ item mapping ─────────────────────────────────────────────────────

/**
 * BlockId -> item id for the block mirrors.
 *
 * Import-time, not built lazily: the block ids are a fixed enum and a Map lookup
 * per mined block would be a lookup per mined block for no reason.
 */
const BLOCK_TO_ITEM: ReadonlyMap<number, ItemId> = new Map([
  [1, ITEM.GRASS_BLOCK],
  [2, ITEM.DIRT_BLOCK],
  [3, ITEM.STONE_BLOCK],
  [4, ITEM.SAND_BLOCK],
  [5, ITEM.LOG],
  [6, ITEM.LEAVES_BLOCK],
  [7, ITEM.PLANKS_BLOCK],
  [8, ITEM.BRICK_BLOCK],
  [9, ITEM.GLASS_BLOCK],
  [11, ITEM.LAMP_BLOCK],
  [12, ITEM.BEDROCK_BLOCK],
  [13, ITEM.GRAVEL_BLOCK],
  [14, ITEM.SNOW_BLOCK],
]);

/** The item a mined block yields, or null for blocks that drop nothing. */
export function blockDropItem(blockId: number): ItemId | null {
  if (blockId === 10) return ITEM.WATER_BUCKET;
  if (blockId === 12) return null;
  return BLOCK_TO_ITEM.get(blockId) ?? null;
}

/** The block a placeable item places, or null for items that are not blocks. */
export function itemPlaceBlock(itemId: ItemId): number | null {
  for (const [blockId, mirrored] of BLOCK_TO_ITEM) {
    if (mirrored === itemId) return blockId;
  }
  return null;
}

// ─── Mining rules ─────────────────────────────────────────────────────────────

export interface BlockMiningRule {
  /** Bare-hand break time in seconds. */
  readonly seconds: number;
  /**
   * The tool this block needs, or 'none' for anything that can be punched out.
   * When set, the wrong tool and a too-low tier return Infinity — not "slow".
   */
  readonly requiredTool: ToolKind;
  /** Minimum tool tier. 0 = the first tool of the required kind. */
  readonly requiredTier: number;
}

/**
 * Per-block mining rules, the slice's equivalent of vanilla's tool requirements.
 *
 * Centralised here rather than in the runtime so the numbers a port has to copy
 * live next to the block table they refer to. `seconds` is the value a matching
 * tool divides down from.
 */
export const BLOCK_MINING: Readonly<Record<number, BlockMiningRule>> = {
  0: { seconds: 0, requiredTool: 'none', requiredTier: 0 },
  1: { seconds: 0.2, requiredTool: 'shovel', requiredTier: 0 },
  2: { seconds: 0.2, requiredTool: 'shovel', requiredTier: 0 },
  // Stone and up need a pickaxe of tier 1 or better. The tier gate is the whole
  // reason higher tiers exist; with requiredTier 0 on every block, an iron
  // pickaxe would mine stone exactly as fast as a wooden one.
  3: { seconds: 0.55, requiredTool: 'pickaxe', requiredTier: 1 },
  4: { seconds: 0.15, requiredTool: 'shovel', requiredTier: 0 },
  5: { seconds: 0.45, requiredTool: 'axe', requiredTier: 0 },
  6: { seconds: 0.1, requiredTool: 'none', requiredTier: 0 },
  7: { seconds: 0.35, requiredTool: 'axe', requiredTier: 0 },
  8: { seconds: 0.7, requiredTool: 'pickaxe', requiredTier: 1 },
  9: { seconds: 0.15, requiredTool: 'none', requiredTier: 0 },
  10: { seconds: 1, requiredTool: 'none', requiredTier: 0 },
  11: { seconds: 0.2, requiredTool: 'none', requiredTier: 0 },
  12: { seconds: Number.POSITIVE_INFINITY, requiredTool: 'none', requiredTier: 0 },
  13: { seconds: 0.15, requiredTool: 'shovel', requiredTier: 0 },
  14: { seconds: 0.2, requiredTool: 'shovel', requiredTier: 0 },
};

export const DEFAULT_MINING_RULE: BlockMiningRule = {
  seconds: 0.3,
  requiredTool: 'none',
  requiredTier: 0,
};

export function miningRuleFor(blockId: number): BlockMiningRule {
  return BLOCK_MINING[blockId] ?? DEFAULT_MINING_RULE;
}
