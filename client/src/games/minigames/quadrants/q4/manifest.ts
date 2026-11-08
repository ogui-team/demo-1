/**
 * 2-systems/minigames/quadrants/q4/manifest.ts
 * Quadrant Q4 — The Final Showdown (Games 40–51).
 *
 * One {@link MinigameCatalogueEntry} per game: id, label, feature and factory in
 * a single record. Games 40–51 here plus the Cheetahmen flagship are the 52.
 *
 * `feature` names the ONE engine module this game proves — declared in
 * `../../ENGINE_FEATURES`, validated by EngineFeatureCoverage.test.ts.
 */

import { minigameId, engineFeatureId, type MinigameCatalogueEntry } from '../../types';
import { BillyBobGame } from './billy-bob/BillyBobGame';
import { CityOfDoomGame } from './city-of-doom/CityOfDoomGame';
import { BitsAndPiecesGame } from './bits-and-pieces/BitsAndPiecesGame';
import { BeepsAndBlipsGame } from './beeps-and-blips/BeepsAndBlipsGame';
import { ManchesterGame } from './manchester/ManchesterGame';
import { BossGame } from './boss/BossGame';
import { DedantGame } from './dedant/DedantGame';
import { HambosAdventuresGame } from './hambos-adventures/HambosAdventuresGame';
import { TimeWarpTickersGame } from './time-warp-tickers/TimeWarpTickersGame';
import { JigsawGame } from './jigsaw/JigsawGame';
import { NinjaAssaultGame } from './ninja-assault/NinjaAssaultGame';
import { RobbieAndRobotsGame } from './robbie-and-robots/RobbieAndRobotsGame';

export const Q4_GAMES: MinigameCatalogueEntry[] = [
  { id: minigameId('q4_billy_bob'), label: 'Billy Bob', feature: engineFeatureId('proximity-lasso-interaction'), create: () => new BillyBobGame() },
  { id: minigameId('q4_city_of_doom'), label: 'City of Doom', feature: engineFeatureId('smash-trigger-timing'), create: () => new CityOfDoomGame() },
  { id: minigameId('q4_bits_and_pieces'), label: 'Bits and Pieces', feature: engineFeatureId('instanced-collectible-field'), create: () => new BitsAndPiecesGame() },
  { id: minigameId('q4_beeps_and_blips'), label: 'Beeps and Blips', feature: engineFeatureId('scripted-path-motion'), create: () => new BeepsAndBlipsGame() },
  { id: minigameId('q4_manchester'), label: 'Manchester', feature: engineFeatureId('scripted-sine-opponent'), create: () => new ManchesterGame() },
  { id: minigameId('q4_boss'), label: 'Boss', feature: engineFeatureId('boss-affix-phase-telegraph'), create: () => new BossGame() },
  { id: minigameId('q4_dedant'), label: 'Dedant', feature: engineFeatureId('path-follow-to-target'), create: () => new DedantGame() },
  { id: minigameId('q4_hambos_adventures'), label: "Hambo's Adventures", feature: engineFeatureId('pickup-magnet'), create: () => new HambosAdventuresGame() },
  { id: minigameId('q4_time_warp_tickers'), label: 'Time Warp Tickers', feature: engineFeatureId('global-time-scale'), create: () => new TimeWarpTickersGame() },
  { id: minigameId('q4_jigsaw'), label: 'Jigsaw', feature: engineFeatureId('grab-release-state-machine'), create: () => new JigsawGame() },
  { id: minigameId('q4_ninja_assault'), label: 'Ninja Assault', feature: engineFeatureId('hitbox-expansion-window'), create: () => new NinjaAssaultGame() },
  { id: minigameId('q4_robbie_and_robots'), label: 'Robbie and the Robots', feature: engineFeatureId('patrol-hazard-spawn'), create: () => new RobbieAndRobotsGame() },
];

/** Ids in catalogue order, DERIVED so there is no second list to keep in sync. */
export const Q4_GAME_IDS = Q4_GAMES.map((game) => game.id);
