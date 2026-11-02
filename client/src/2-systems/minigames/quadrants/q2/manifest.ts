/**
 * 2-systems/minigames/quadrants/q2/manifest.ts
 * Quadrant Q2 — The Action Scrollers (Games 14–26).
 *
 * One {@link MinigameCatalogueEntry} per game. This quadrant shipped with every
 * instance branded `q1_*`, so its own manifest ids could never resolve; the
 * catalogue test now compares each entry id against the instance it creates.
 *
 * `feature` names the ONE engine module this game proves — declared in
 * `../../ENGINE_FEATURES`, validated by EngineFeatureCoverage.test.ts.
 */

import { minigameId, engineFeatureId, type MinigameCatalogueEntry } from '../../types';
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
  { id: minigameId('q2_chill_out'), label: 'Chill Out', feature: engineFeatureId('trigger-zone-volume'), create: () => new ChillOutGame() },
  { id: minigameId('q2_sharks'), label: 'Sharks', feature: engineFeatureId('run-death-state'), create: () => new SharksGame() },
  { id: minigameId('q2_megalonia'), label: 'Megalonia', feature: engineFeatureId('contact-hit-flash'), create: () => new MegaloniaGame() },
  { id: minigameId('q2_french_baker'), label: 'French Baker', feature: engineFeatureId('axis-locked-catch'), create: () => new FrenchBakerGame() },
  { id: minigameId('q2_atmos_quake'), label: 'Atmos Quake', feature: engineFeatureId('moving-platform-carry'), create: () => new AtmosQuakeGame() },
  { id: minigameId('q2_meong'), label: 'Meong', feature: engineFeatureId('grid-segment-follow'), create: () => new MeongGame() },
  { id: minigameId('q2_space_dreams'), label: 'Space Dreams', feature: engineFeatureId('inertial-drift-momentum'), create: () => new SpaceDreamsGame() },
  { id: minigameId('q2_streemerz'), label: 'Streemerz', feature: engineFeatureId('persistent-grid-state'), create: () => new StreemerzGame() },
  { id: minigameId('q2_spread_fire'), label: 'Spread Fire', feature: engineFeatureId('cellular-automaton-spread'), create: () => new SpreadFireGame() },
  { id: minigameId('q2_bubblegum_rosie'), label: 'Bubblegum Rosie', feature: engineFeatureId('buoyancy-rise'), create: () => new BubblegumRosieGame() },
  { id: minigameId('q2_micro_mike'), label: 'Micro Mike', feature: engineFeatureId('fluid-drag'), create: () => new MicroMikeGame() },
  { id: minigameId('q2_underground'), label: 'Underground', feature: engineFeatureId('destructible-block-terrain'), create: () => new UndergroundGame() },
  { id: minigameId('q2_rocket_jockey'), label: 'Rocket Jockey', feature: engineFeatureId('fov-punch-feedback'), create: () => new RocketJockeyGame() },
];

/** Ids in catalogue order, DERIVED so there is no second list to keep in sync. */
export const Q2_GAME_IDS = Q2_GAMES.map((game) => game.id);
