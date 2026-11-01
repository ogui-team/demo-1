/**
 * Root registry combining all 52 minigames from 4 quadrants.
 *
 * Imports each quadrant's manifest and exports the combined list.
 * This file is the single entry point for the MinigameHarness.
 */

import { Q1_GAMES, Q1_GAME_IDS } from './quadrants/q1/manifest';
import { Q2_GAMES, Q2_GAME_IDS } from './quadrants/q2/manifest';
import { Q3_GAMES, Q3_GAME_IDS } from './quadrants/q3/manifest';
import { Q4_GAMES, Q4_GAME_IDS } from './quadrants/q4/manifest';

export const ALL_ACTION_52_GAMES = [
  ...Q1_GAMES,
  ...Q2_GAMES,
  ...Q3_GAMES,
  ...Q4_GAMES,
];

// Export all game IDs for reference
export const ALL_ACTION_52_GAME_IDS = [
  ...Q1_GAME_IDS,
  ...Q2_GAME_IDS,
  ...Q3_GAME_IDS,
  ...Q4_GAME_IDS,
] as const;