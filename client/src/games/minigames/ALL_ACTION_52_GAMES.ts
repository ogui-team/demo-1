/**
 * Root catalogue: all 54 action games, grouped by quadrant.
 *
 * This file is the SINGLE owner of "which minigames exist and what are they
 * called". The main menu derives its whole browser from {@link MINIGAME_QUADRANTS}
 * and registers games through {@link createAction52Registry}; it does not keep a
 * second id/label list. Before this was true the menu carried a hand-written
 * 51-entry copy, labelled the screen "52 games", and could launch none of them.
 *
 * COUNT: 13 (Q1) + 13 (Q2) + 13 (Q3) + 12 (Q4) + 3 flagships (Cheetahmen +
 * Cheetahmen NES + Engine Environment showcase) = 54. The export name keeps
 * the "52" brand; the count text is derived from the entries, never a second
 * literal.
 */

import { MinigameRegistry } from './MinigameRegistry';
import {
  engineFeatureId,
  minigameId,
  type MinigameCatalogueEntry,
  type MinigameQuadrant,
} from './types';
import { Q1_GAMES, Q1_GAME_IDS } from './quadrants/q1/manifest';
import { Q2_GAMES, Q2_GAME_IDS } from './quadrants/q2/manifest';
import { Q3_GAMES, Q3_GAME_IDS } from './quadrants/q3/manifest';
import { Q4_GAMES, Q4_GAME_IDS } from './quadrants/q4/manifest';
import { CheetahmenGame } from './cheetahmen/CheetahmenGame';
import { CheetahmenNesGame } from './cheetahmen-nes/CheetahmenNesGame';
import { EngineShowcaseGame } from './flagship/engine-showcase/EngineShowcaseGame';

/** Game 52 — the flagship that sits outside the four quadrants. */
const CHEETAHMEN: MinigameCatalogueEntry = {
  id: minigameId('cheetahmen'),
  label: 'The Cheetahmen',
  feature: engineFeatureId('iframe-invulnerability'),
  create: () => new CheetahmenGame(),
};

/** Game 53 — the NES-faithful recreation, a second flagship. */
const CHEETAHMEN_NES: MinigameCatalogueEntry = {
  id: minigameId('cheetahmen_nes'),
  label: 'The Cheetahmen (NES)',
  feature: engineFeatureId('nes-sprite-batch-renderer'),
  create: () => new CheetahmenNesGame(),
};

/** Game 54 — tech-demo diorama proving the engine/ environment stack. */
const ENGINE_SHOWCASE: MinigameCatalogueEntry = {
  id: minigameId('engine_showcase'),
  label: 'Engine Environment',
  feature: engineFeatureId('engine-environment-showcase'),
  create: () => new EngineShowcaseGame(),
};

export const MINIGAME_QUADRANTS: MinigameQuadrant[] = [
  { key: 'q1', title: 'Q1 — The Arcade Classics', games: Q1_GAMES },
  { key: 'q2', title: 'Q2 — The Action Scrollers', games: Q2_GAMES },
  { key: 'q3', title: 'Q3 — The Weird & Bizarre', games: Q3_GAMES },
  { key: 'q4', title: 'Q4 — The Final Showdown', games: Q4_GAMES },
  { key: 'flagship', title: 'Flagship', games: [CHEETAHMEN, CHEETAHMEN_NES, ENGINE_SHOWCASE] },
];

/** The flat 52-game catalogue, derived from the quadrant groups. */
export const ALL_ACTION_52_GAMES: MinigameCatalogueEntry[] = MINIGAME_QUADRANTS.flatMap(
  (quadrant) => quadrant.games,
);

/** Flat id list in catalogue order, derived from the entries themselves. */
export const ALL_ACTION_52_GAME_IDS = ALL_ACTION_52_GAMES.map((game) => game.id);

/**
 * Register every catalogue entry. The ONLY place that knows the full set — a
 * caller that wants "all the minigames" gets 52 or an exception, never a partial
 * registry it built itself.
 */
export function createAction52Registry(): MinigameRegistry {
  const registry = new MinigameRegistry();
  for (const entry of ALL_ACTION_52_GAMES) {
    registry.register(entry.id, entry.create);
  }
  return registry;
}

// Re-exported so a quadrant consumer (tests, tooling) has one import path.
export { Q1_GAMES, Q1_GAME_IDS, Q2_GAMES, Q2_GAME_IDS, Q3_GAMES, Q3_GAME_IDS, Q4_GAMES, Q4_GAME_IDS };
