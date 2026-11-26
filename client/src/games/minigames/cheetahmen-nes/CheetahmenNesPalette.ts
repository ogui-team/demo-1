/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesPalette.ts
 * NES master palette + per-stage palettes. Pure data, no THREE import.
 */

/** A compact 16-entry master palette (0xRRGGBB). */
export const NES_MASTER_PALETTE: readonly number[] = [
  0x000000, 0xffffff, 0x7c7c7c, 0xbcbcbc,
  0x0000bc, 0x0078f8, 0x00b8f8, 0x00d8d8,
  0xf80000, 0xf87800, 0xf8b800, 0xfce0a0,
  0x00a800, 0x58d854, 0x503000, 0x000058,
];

/** Per-stage palette keys (indices into NES_MASTER_PALETTE). */
export const STAGE_PALETTES: Record<string, readonly number[]> = {
  stage_1_grassland: [0x58d854, 0x00a800, 0x503000, 0xfce0a0, 0x0078f8],
  stage_2_ice_palace: [0xbcbcbc, 0x00d8d8, 0x0078f8, 0x000058, 0xffffff],
  stage_3_robot_city: [0x7c7c7c, 0xbcbcbc, 0xf80000, 0x000000, 0x00b8f8],
  stage_4_sewer: [0x503000, 0x7c7c7c, 0x00a800, 0x000000, 0xbcbcbc],
  stage_5_brick_factory: [0xf87800, 0x503000, 0x7c7c7c, 0xfce0a0, 0xf80000],
  stage_6_cave: [0x000058, 0x503000, 0x7c7c7c, 0xbcbcbc, 0x00b8f8],
  level_9_bonus: [0x000000, 0xfce0a0, 0xf8b800, 0xffffff, 0xf80000],
  level_10_glitch: [0xf80000, 0x00f8f8, 0x000000, 0xbcbcbc, 0x58d854],
};

/** Look up a stage palette, falling back to the grassland palette. */
export function paletteFor(stageId: string): readonly number[] {
  return STAGE_PALETTES[stageId] ?? STAGE_PALETTES.stage_1_grassland;
}