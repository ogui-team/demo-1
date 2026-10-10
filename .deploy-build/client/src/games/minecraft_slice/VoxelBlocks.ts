/**
 * VoxelBlocks
 * ===========
 * Block palette for the Minecraft-style slice.
 *
 * Deliberately engine-free: everything in `games/minecraft_slice/` that can be
 * pure data or pure maths stays free of THREE and of the kernel, so the world,
 * the mesher and the collision code are unit-testable without a renderer.
 *
 * Two properties drive every other module:
 *   - `solid`   — does this block stop a body? (water does not)
 *   - `opaque`  — does this block hide the face of its neighbour? (glass does not)
 * The mesher culls on `opaque`, the collision solver tests `solid`.
 */

export type BlockId = number;

export const AIR: BlockId = 0;

export const BLOCK = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  SAND: 4,
  WOOD: 5,
  LEAVES: 6,
  PLANKS: 7,
  BRICK: 8,
  GLASS: 9,
  WATER: 10,
  LAMP: 11,
  BEDROCK: 12,
  GRAVEL: 13,
  SNOW: 14,
} as const;

export type BlockName = keyof typeof BLOCK;

export interface BlockDefinition {
  readonly id: BlockId;
  readonly name: BlockName;
  readonly label: string;
  /** Packed 0xRRGGBB. */
  readonly colorTop: number;
  readonly colorSide: number;
  readonly colorBottom: number;
  /** Blocks body movement. */
  readonly solid: boolean;
  /** Hides the neighbouring face (enables face culling). */
  readonly opaque: boolean;
  /** Renders into the transparent mesh pass. */
  readonly transparent: boolean;
  /** Buoyant: reduced gravity, no fall damage. */
  readonly liquid: boolean;
  /** Emits light in the slice's cheap lighting model. */
  readonly emissive: boolean;
}

function def(
  id: BlockId,
  name: BlockName,
  label: string,
  colorTop: number,
  colorSide: number,
  colorBottom: number,
  overrides: Partial<Omit<BlockDefinition, 'id' | 'name' | 'label' | 'colorTop' | 'colorSide' | 'colorBottom'>> = {},
): BlockDefinition {
  return {
    id,
    name,
    label,
    colorTop,
    colorSide,
    colorBottom,
    solid: true,
    opaque: true,
    transparent: false,
    liquid: false,
    emissive: false,
    ...overrides,
  };
}

export const BLOCK_DEFS: Readonly<Record<BlockId, BlockDefinition>> = {
  [BLOCK.AIR]: def(BLOCK.AIR, 'AIR', 'Air', 0x000000, 0x000000, 0x000000, {
    solid: false,
    opaque: false,
  }),
  [BLOCK.GRASS]: def(BLOCK.GRASS, 'GRASS', 'Grass', 0x6aa84f, 0x7a6046, 0x6b4f36),
  [BLOCK.DIRT]: def(BLOCK.DIRT, 'DIRT', 'Dirt', 0x8a6243, 0x8a6243, 0x6b4f36),
  [BLOCK.STONE]: def(BLOCK.STONE, 'STONE', 'Stone', 0x8f8f8f, 0x828282, 0x6e6e6e),
  [BLOCK.SAND]: def(BLOCK.SAND, 'SAND', 'Sand', 0xe0d2a0, 0xd6c68f, 0xc4b478),
  [BLOCK.WOOD]: def(BLOCK.WOOD, 'WOOD', 'Log', 0x9c7a4a, 0x7a5c35, 0x9c7a4a),
  [BLOCK.LEAVES]: def(BLOCK.LEAVES, 'LEAVES', 'Leaves', 0x3f7f2f, 0x356e28, 0x2c5c21),
  [BLOCK.PLANKS]: def(BLOCK.PLANKS, 'PLANKS', 'Planks', 0xc39a63, 0xb98f59, 0xa87f4d),
  [BLOCK.BRICK]: def(BLOCK.BRICK, 'BRICK', 'Brick', 0x9c4a3c, 0x8d4134, 0x7a382d),
  [BLOCK.GLASS]: def(BLOCK.GLASS, 'GLASS', 'Glass', 0xcfe8f2, 0xbcd9e6, 0xa9c8d6, {
    opaque: false,
    transparent: true,
  }),
  [BLOCK.WATER]: def(BLOCK.WATER, 'WATER', 'Water', 0x3a6ec4, 0x3364b4, 0x2c58a0, {
    solid: false,
    opaque: false,
    transparent: true,
    liquid: true,
  }),
  [BLOCK.LAMP]: def(BLOCK.LAMP, 'LAMP', 'Lamp', 0xfff2b0, 0xf0e29c, 0xd6c884, {
    emissive: true,
  }),
  [BLOCK.BEDROCK]: def(BLOCK.BEDROCK, 'BEDROCK', 'Bedrock', 0x4a4a4a, 0x444444, 0x3c3c3c),
  [BLOCK.GRAVEL]: def(BLOCK.GRAVEL, 'GRAVEL', 'Gravel', 0x9a9a94, 0x8e8e88, 0x7c7c76),
  [BLOCK.SNOW]: def(BLOCK.SNOW, 'SNOW', 'Snow', 0xf4f8fb, 0xe6eef5, 0xd2dde6),
};

export function getBlockDef(id: BlockId): BlockDefinition {
  return BLOCK_DEFS[id] ?? BLOCK_DEFS[BLOCK.AIR];
}

export function isAir(id: BlockId): boolean {
  return id === BLOCK.AIR;
}

/** Blocks body movement (water and air do not). */
export function isSolidBlock(id: BlockId): boolean {
  return getBlockDef(id).solid;
}

/** Hides the neighbouring face; drives mesher culling. */
export function isOpaqueBlock(id: BlockId): boolean {
  return getBlockDef(id).opaque;
}

export function isTransparentBlock(id: BlockId): boolean {
  return getBlockDef(id).transparent;
}

export function isLiquidBlock(id: BlockId): boolean {
  return getBlockDef(id).liquid;
}

/** Every placeable block, in hotbar order. */
export const HOTBAR_BLOCKS: readonly BlockId[] = [
  BLOCK.GRASS,
  BLOCK.DIRT,
  BLOCK.STONE,
  BLOCK.SAND,
  BLOCK.WOOD,
  BLOCK.PLANKS,
  BLOCK.BRICK,
  BLOCK.GLASS,
  BLOCK.LAMP,
];

/** Per-face brightness. The slice has no real lighting, so this is the whole model. */
export const FACE_SHADE = {
  top: 1.0,
  bottom: 0.55,
  east: 0.78,
  west: 0.72,
  south: 0.9,
  north: 0.66,
} as const;

export function hexToRgb(hex: number): [number, number, number] {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255];
}
