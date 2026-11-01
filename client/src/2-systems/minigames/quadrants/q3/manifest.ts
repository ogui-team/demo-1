/**
 * 2-systems/minigames/quadrants/q3/manifest.ts
 * Quadrant Q3 — The Weird & Bizarre (Games 27–39).
 *
 * One {@link MinigameCatalogueEntry} per game. This quadrant shipped with every
 * instance branded `q1_*`, so its own manifest ids could never resolve; the
 * catalogue test now compares each entry id against the instance it creates.
 */

import { minigameId, type MinigameCatalogueEntry } from '../../types';
import { NonHumanGame } from './non-human/NonHumanGame';
import { CrybabyGame } from './crybaby/CrybabyGame';
import { SlashersGame } from './slashers/SlashersGame';
import { CrazyShuffleGame } from './crazy-shuffle/CrazyShuffleGame';
import { FuzzPowerGame } from './fuzz-power/FuzzPowerGame';
import { ShootingGalleryGame } from './shooting-gallery/ShootingGalleryGame';
import { LollipopsGame } from './lollipops/LollipopsGame';
import { EvilEmpireGame } from './evil-empire/EvilEmpireGame';
import { SombrerosGame } from './sombreros/SombrerosGame';
import { StormOverDesertGame } from './storm-over-desert/StormOverDesertGame';
import { MashManGame } from './mash-man/MashManGame';
import { TheyCameGame } from './they-came/TheyCameGame';
import { LaserLeagueGame } from './laser-league/LaserLeagueGame';

export const Q3_GAMES: MinigameCatalogueEntry[] = [
  { id: minigameId('q3_non_human'), label: 'Non-Human', create: () => new NonHumanGame() },
  { id: minigameId('q3_crybaby'), label: 'Crybaby', create: () => new CrybabyGame() },
  { id: minigameId('q3_slashers'), label: 'Slashers', create: () => new SlashersGame() },
  { id: minigameId('q3_crazy_shuffle'), label: 'Crazy Shuffle', create: () => new CrazyShuffleGame() },
  { id: minigameId('q3_fuzz_power'), label: 'Fuzz Power', create: () => new FuzzPowerGame() },
  { id: minigameId('q3_shooting_gallery'), label: 'Shooting Gallery', create: () => new ShootingGalleryGame() },
  { id: minigameId('q3_lollipops'), label: 'Lollipops', create: () => new LollipopsGame() },
  { id: minigameId('q3_evil_empire'), label: 'Evil Empire', create: () => new EvilEmpireGame() },
  { id: minigameId('q3_sombreros'), label: 'Sombreros', create: () => new SombrerosGame() },
  { id: minigameId('q3_storm_over_desert'), label: 'Storm Over The Desert', create: () => new StormOverDesertGame() },
  { id: minigameId('q3_mash_man'), label: 'Mash Man', create: () => new MashManGame() },
  { id: minigameId('q3_they_came'), label: 'They Came...', create: () => new TheyCameGame() },
  { id: minigameId('q3_laser_league'), label: 'Laser League', create: () => new LaserLeagueGame() },
];

/** Ids in catalogue order, DERIVED so there is no second list to keep in sync. */
export const Q3_GAME_IDS = Q3_GAMES.map((game) => game.id);
