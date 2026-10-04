/**
 * Minecraft slice — public surface.
 *
 * The slice is a self-contained voxel sandbox that runs next to the engine's own
 * character and enemy systems instead of replacing them:
 *
 *   - block world, terrain generation, mining and building: `VoxelWorld`,
 *     `VoxelMesher`, `VoxelWorldRenderer`
 *   - first-person voxel collision for the player and every mob:
 *     `VoxelBodyPhysics`
 *   - slice-native blocky mobs: `VoxelMob`
 *
 * Install it from the browser console with `__minecraftSlice()`, or open the
 * game with `?slice=minecraft`. `__minecraftSliceOff()` removes it again.
 */

export {
  BLOCK,
  BLOCK_DEFS,
  getBlockDef,
  isLiquidBlock,
  isOpaqueBlock,
  isSolidBlock,
  type BlockDefinition,
  type BlockId,
  type BlockName,
} from './VoxelBlocks';

export {
  boxesOverlap,
  boxFromBody,
  CHUNK_HEIGHT,
  CHUNK_SIZE,
  SEA_LEVEL,
  VoxelWorld,
  type Box3,
  type SafeStand,
  type VoxelRaycastHit,
  type VoxelWorldOptions,
} from './VoxelWorld';

export {
  buildChunkMesh,
  type ChunkMeshData,
  type ChunkMeshPasses,
} from './VoxelMesher';

export {
  createBody,
  DEFAULT_MOB_PHYSICS,
  DEFAULT_PLAYER_PHYSICS,
  VoxelBodyPhysics,
  type BodyPhysicsConfig,
  type MoveIntent,
  type Vec3,
  type VoxelBody,
} from './VoxelBodyPhysics';

export { VoxelBlockHighlight, VoxelWorldRenderer, type VoxelRendererOptions } from './VoxelWorldRenderer';

export { VoxelMob, type MobTarget, type VoxelMobOptions } from './VoxelMob';

export {
  BLOCK_ITEM_BASE,
  BLOCK_MINING,
  getItemDef,
  ITEM,
  ITEM_DEFS,
  isTool,
  itemLabel,
  itemPlaceBlock,
  blockDropItem,
  miningRuleFor,
  type BlockMiningRule,
  type ItemDefinition,
  type ItemId,
  type ItemName,
  type ToolKind,
} from './VoxelItems';

export {
  applyCraft,
  canCraft,
  emptyGrid,
  findRecipe,
  previewCraft,
  RECIPES,
  trimGrid,
  type CraftCell,
  type CraftGrid,
  type CraftMatch,
  type CraftRecipe,
  type ShapelessRecipe,
  type ShapedRecipe,
} from './VoxelCrafting';

export {
  breakSecondsFor,
  cloneStack,
  createStack,
  heldPlaceBlock,
  rollBlockDrop,
  stackSizeFor,
  VoxelInventory,
  type DropResult,
  type ItemStack,
  type MiningContext,
  type VoxelInventoryOptions,
} from './VoxelInventory';

export {
  getMinecraftSliceRuntime,
  installMinecraftSlice,
  MinecraftSliceRuntime,
  uninstallMinecraftSlice,
  type MinecraftSliceOptions,
} from './MinecraftSliceRuntime';
