/**
 * 2-systems/minigames/quadrants/q2/manifest.ts
 * Quadrant Q2 — The Action Scrollers (Games 14–26).
 */

import type { MinigameFactory } from '../../types';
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

export const Q2_GAMES: MinigameFactory[] = [
  () => new ChillOutGame(),
  () => new SharksGame(),
  () => new MegaloniaGame(),
  () => new FrenchBakerGame(),
  () => new AtmosQuakeGame(),
  () => new MeongGame(),
  () => new SpaceDreamsGame(),
  () => new StreemerzGame(),
  () => new SpreadFireGame(),
  () => new BubblegumRosieGame(),
  () => new MicroMikeGame(),
  () => new UndergroundGame(),
  () => new RocketJockeyGame(),
];

export const Q2_GAME_IDS = [
  'q2_chill_out',
  'q2_sharks',
  'q2_megalonia',
  'q2_french_baker',
  'q2_atmos_quake',
  'q2_meong',
  'q2_space_dreams',
  'q2_streemerz',
  'q2_spread_fire',
  'q2_bubblegum_rosie',
  'q2_micro_mike',
  'q2_underground',
  'q2_rocket_jockey',
] as const;
