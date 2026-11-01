/**
 * 2-systems/minigames/quadrants/q4/manifest.ts
 * Quadrant Q4 — The Final Showdown (Games 40–51).
 *
 * One {@link MinigameCatalogueEntry} per game: id, label and factory in a single
 * record. Games 40–51 here plus the Cheetahmen flagship are the 52.
 */

import { minigameId, type MinigameCatalogueEntry } from '../../types';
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
  { id: minigameId('q4_billy_bob'), label: 'Billy Bob', create: () => new BillyBobGame() },
  { id: minigameId('q4_city_of_doom'), label: 'City of Doom', create: () => new CityOfDoomGame() },
  { id: minigameId('q4_bits_and_pieces'), label: 'Bits and Pieces', create: () => new BitsAndPiecesGame() },
  { id: minigameId('q4_beeps_and_blips'), label: 'Beeps and Blips', create: () => new BeepsAndBlipsGame() },
  { id: minigameId('q4_manchester'), label: 'Manchester', create: () => new ManchesterGame() },
  { id: minigameId('q4_boss'), label: 'Boss', create: () => new BossGame() },
  { id: minigameId('q4_dedant'), label: 'Dedant', create: () => new DedantGame() },
  { id: minigameId('q4_hambos_adventures'), label: "Hambo's Adventures", create: () => new HambosAdventuresGame() },
  { id: minigameId('q4_time_warp_tickers'), label: 'Time Warp Tickers', create: () => new TimeWarpTickersGame() },
  { id: minigameId('q4_jigsaw'), label: 'Jigsaw', create: () => new JigsawGame() },
  { id: minigameId('q4_ninja_assault'), label: 'Ninja Assault', create: () => new NinjaAssaultGame() },
  { id: minigameId('q4_robbie_and_robots'), label: 'Robbie and the Robots', create: () => new RobbieAndRobotsGame() },
];

/** Ids in catalogue order, DERIVED so there is no second list to keep in sync. */
export const Q4_GAME_IDS = Q4_GAMES.map((game) => game.id);
