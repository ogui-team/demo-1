/**
 * 2-systems/minigames/quadrants/q2/manifest.ts
 * Quadrant Q2 — The Action Scrollers (Games 14–26).
 *
 * One {@link MinigameCatalogueEntry} per game. This quadrant shipped with every
 * instance branded `q1_*`, so its own manifest ids could never resolve; the
 * catalogue test now compares each entry id against the instance it creates.
 */

import { minigameId, type MinigameCatalogueEntry } from '../../types';
import { ChillOutGame } from './chill-out/ChillOutGame';
import { SharksGame } from './sharks/SharksGame';
import { MegaloniaGame } from './megalonia/MegaloniaGame';
import { FrenchBakerGame } from './french-baker/FrenchBakerGame';
import { AtmosQuakeGame } from './atmos-quake/AtmosQuakeGame';
import { MeongGame } from './meong/MeongGame';
import { SpaceDreamsGame } from './space-dreams/SpaceDreamsGame';
import { StreemerzGame } from './streemerz/StreemerzGame';
import { SpreadFireGame } from './spread-fire/SpreadFireGame';
import { BubblegumRosieGame } from './bubblegum-rosie/BubblegumRosieGame';
import { MicroMikeGame } from './micro-mike/MicroMikeGame';
import { UndergroundGame } from './underground/UndergroundGame';
import { RocketJockeyGame } from './rocket-jockey/RocketJockeyGame';

export const Q2_GAMES: MinigameCatalogueEntry[] = [
  { id: minigameId('q2_chill_out'), label: 'Chill Out', create: () => new ChillOutGame() },
  { id: minigameId('q2_sharks'), label: 'Sharks', create: () => new SharksGame() },
  { id: minigameId('q2_megalonia'), label: 'Megalonia', create: () => new MegaloniaGame() },
  { id: minigameId('q2_french_baker'), label: 'French Baker', create: () => new FrenchBakerGame() },
  { id: minigameId('q2_atmos_quake'), label: 'Atmos Quake', create: () => new AtmosQuakeGame() },
  { id: minigameId('q2_meong'), label: 'Meong', create: () => new MeongGame() },
  { id: minigameId('q2_space_dreams'), label: 'Space Dreams', create: () => new SpaceDreamsGame() },
  { id: minigameId('q2_streemerz'), label: 'Streemerz', create: () => new StreemerzGame() },
  { id: minigameId('q2_spread_fire'), label: 'Spread Fire', create: () => new SpreadFireGame() },
  { id: minigameId('q2_bubblegum_rosie'), label: 'Bubblegum Rosie', create: () => new BubblegumRosieGame() },
  { id: minigameId('q2_micro_mike'), label: 'Micro Mike', create: () => new MicroMikeGame() },
  { id: minigameId('q2_underground'), label: 'Underground', create: () => new UndergroundGame() },
  { id: minigameId('q2_rocket_jockey'), label: 'Rocket Jockey', create: () => new RocketJockeyGame() },
];

/** Ids in catalogue order, DERIVED so there is no second list to keep in sync. */
export const Q2_GAME_IDS = Q2_GAMES.map((game) => game.id);
