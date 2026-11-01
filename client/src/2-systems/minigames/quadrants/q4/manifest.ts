/**
 * 2-systems/minigames/quadrants/q4/manifest.ts
 * Quadrant Q4 — The Final Showdown (Games 40–51).
 *
 * Exports Q4_GAMES: the self-contained manifest of all 12 Q4 minigame
 * factories. Disjoint from q1/q2/q3 — zero-collision partition.
 */

import type { MinigameFactory } from '../../types';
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

export const Q4_GAMES: MinigameFactory[] = [
  () => new BillyBobGame(),
  () => new CityOfDoomGame(),
  () => new BitsAndPiecesGame(),
  () => new BeepsAndBlipsGame(),
  () => new ManchesterGame(),
  () => new BossGame(),
  () => new DedantGame(),
  () => new HambosAdventuresGame(),
  () => new TimeWarpTickersGame(),
  () => new JigsawGame(),
  () => new NinjaAssaultGame(),
  () => new RobbieAndRobotsGame(),
];

export const Q4_GAME_IDS = [
  'q4_billy_bob',
  'q4_city_of_doom',
  'q4_bits_and_pieces',
  'q4_beeps_and_blips',
  'q4_manchester',
  'q4_boss',
  'q4_dedant',
  'q4_hambos_adventures',
  'q4_time_warp_tickers',
  'q4_jigsaw',
  'q4_ninja_assault',
  'q4_robbie_and_robots',
] as const;