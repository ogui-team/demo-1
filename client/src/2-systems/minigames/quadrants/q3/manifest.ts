/**
 * 2-systems/minigames/quadrants/q3/manifest.ts
 * Quadrant Q3 — The Weird & Bizarre (Games 27–39).
 */

import type { MinigameFactory } from '../../types';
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

export const Q3_GAMES: MinigameFactory[] = [
  () => new NonHumanGame(),
  () => new CrybabyGame(),
  () => new SlashersGame(),
  () => new CrazyShuffleGame(),
  () => new FuzzPowerGame(),
  () => new ShootingGalleryGame(),
  () => new LollipopsGame(),
  () => new EvilEmpireGame(),
  () => new SombrerosGame(),
  () => new StormOverDesertGame(),
  () => new MashManGame(),
  () => new TheyCameGame(),
  () => new LaserLeagueGame(),
];

export const Q3_GAME_IDS = [
  'q3_non_human',
  'q3_crybaby',
  'q3_slashers',
  'q3_crazy_shuffle',
  'q3_fuzz_power',
  'q3_shooting_gallery',
  'q3_lollipops',
  'q3_evil_empire',
  'q3_sombreros',
  'q3_storm_over_desert',
  'q3_mash_man',
  'q3_they_came',
  'q3_laser_league',
] as const;
