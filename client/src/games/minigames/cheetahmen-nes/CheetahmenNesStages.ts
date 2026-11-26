/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesStages.ts
 * The six main stages plus the Level 9 bonus room and the Level 10 glitch room.
 * One owner of the stage schedule — no parallel arrays.
 */

import type { NesStageDef } from './CheetahmenNesTypes';
import { paletteFor } from './CheetahmenNesPalette';

const GROUND_Y = 0;

/** The six main stages, two per brother. */
export const NES_STAGES: readonly NesStageDef[] = [
  {
    id: 'stage_1_grassland',
    label: 'STAGE 1 — GRASSLAND',
    stageIndex: 0,
    kind: 'belt',
    mode: 'belt',
    groundY: GROUND_Y,
    startX: 2,
    goalX: 104,
    secrets: [{ kind: 'waterfall', x: 46, width: 3 }],
    palette: paletteFor('stage_1_grassland'),
  },
  {
    id: 'stage_2_ice_palace',
    label: 'STAGE 2 — ICE PALACE',
    stageIndex: 1,
    kind: 'boss',
    mode: 'side',
    groundY: GROUND_Y,
    startX: 2,
    goalX: 118,
    bossTriggerX: 104,
    boss: 'hyena',
    palette: paletteFor('stage_2_ice_palace'),
  },
  {
    id: 'stage_3_robot_city',
    label: 'STAGE 3 — ROBOT CITY',
    stageIndex: 2,
    kind: 'side',
    mode: 'side',
    groundY: GROUND_Y,
    startX: 2,
    goalX: 112,
    secrets: [{ kind: 'hideout', x: 70, width: 3 }],
    palette: paletteFor('stage_3_robot_city'),
  },
  {
    id: 'stage_4_sewer',
    label: 'STAGE 4 — SEWER',
    stageIndex: 3,
    kind: 'boss',
    mode: 'side',
    groundY: GROUND_Y,
    startX: 2,
    goalX: 128,
    bossTriggerX: 114,
    boss: 'rhino',
    palette: paletteFor('stage_4_sewer'),
  },
  {
    id: 'stage_5_brick_factory',
    label: 'STAGE 5 — BRICK FACTORY',
    stageIndex: 4,
    kind: 'side',
    mode: 'side',
    groundY: GROUND_Y,
    startX: 2,
    goalX: 118,
    secrets: [{ kind: 'pit', x: 66, width: 3 }],
    palette: paletteFor('stage_5_brick_factory'),
  },
  {
    id: 'stage_6_cave',
    label: 'STAGE 6 — CAVE',
    stageIndex: 5,
    kind: 'boss',
    mode: 'side',
    groundY: GROUND_Y,
    startX: 2,
    goalX: 138,
    bossTriggerX: 124,
    boss: 'scavenger',
    palette: paletteFor('stage_6_cave'),
  },
];

/** The 1-Up sits six tiles before the Level 9 exit. */
export const LEVEL_9_ONE_UP_X = 15;

/** Level 9 — the secret bonus room reached from stages 1, 3 and 5. */
export const NES_LEVEL_9: NesStageDef = {
  id: 'level_9_bonus',
  label: 'LEVEL 9 — BONUS',
  stageIndex: -1,
  kind: 'bonus',
  mode: 'side',
  groundY: GROUND_Y,
  startX: 2,
  goalX: 20,
  palette: paletteFor('level_9_bonus'),
};

/** Level 10 — the glitch dead end reached only from Level 9. */
export const NES_LEVEL_10: NesStageDef = {
  id: 'level_10_glitch',
  label: 'LEVEL 10 — GLITCH',
  stageIndex: -1,
  kind: 'glitch',
  mode: 'side',
  groundY: GROUND_Y,
  startX: 2,
  goalX: 32,
  palette: paletteFor('level_10_glitch'),
};

/** Look up a main stage by index; throws on an out-of-range index. */
export function stageAt(index: number): NesStageDef {
  const stage = NES_STAGES[index];
  if (!stage) throw new Error(`[CheetahmenNesStages] no main stage at index ${index}`);
  return stage;
}