/**
 * 2-systems/minigames/quadrants/q1/manifest.ts
 * Quadrant Q1 — The Arcade Classics (Games 01–13).
 *
 * One {@link MinigameCatalogueEntry} per game: id, label, feature and factory in
 * a single record. Do NOT split this back into parallel `Q1_GAMES` /
 * `Q1_GAME_IDS` arrays — that shape let 26 of the 52 games be authored with the
 * wrong quadrant id and still compile (see `types.ts`,
 * `MinigameCatalogueEntry`).
 *
 * `feature` names the ONE engine module this game proves. The ids are declared
 * in `../../ENGINE_FEATURES` (single source of truth) and the coverage test
 * fails if a game names a feature nobody declared, if two games share one, or
 * if the game does not actually import the module once marked wired.
 */

import { minigameId, engineFeatureId, type MinigameCatalogueEntry } from '../../types';
import { FireBreathersGame } from './fire-breathers/FireBreathersGame';
import { StarEvilGame } from './star-evil/StarEvilGame';
import { IlluminatorGame } from './illuminator/IlluminatorGame';
import { GForceFightersGame } from './g-force-fighters/GForceFightersGame';
import { OozeGame } from './ooze/OozeGame';
import { SilverSwordGame } from './silver-sword/SilverSwordGame';
import { CriticalBypassGame } from './critical-bypass/CriticalBypassGame';
import { JupiterScopeGame } from './jupiter-scope/JupiterScopeGame';
import { AlfredoGame } from './alfredo/AlfredoGame';
import { OperationFullMoonGame } from './operation-full-moon/OperationFullMoonGame';
import { DamBustersGame } from './dam-busters/DamBustersGame';
import { ThrustersGame } from './thrusters/ThrustersGame';
import { HauntedHallsGame } from './haunted-halls/HauntedHallsGame';

export const Q1_GAMES: MinigameCatalogueEntry[] = [
  { id: minigameId('q1_fire_breathers'), label: 'Fire Breathers', feature: engineFeatureId('vfx-particle-burst'), create: () => new FireBreathersGame() },
  { id: minigameId('q1_star_evil'), label: 'Star Evil', feature: engineFeatureId('projectile-lifetime-pool'), create: () => new StarEvilGame() },
  { id: minigameId('q1_illuminator'), label: 'Illuminator', feature: engineFeatureId('dynamic-point-light-pool'), create: () => new IlluminatorGame() },
  { id: minigameId('q1_g_force_fighters'), label: 'G-Force Fighters', feature: engineFeatureId('spatial-hash-nearest'), create: () => new GForceFightersGame() },
  { id: minigameId('q1_ooze'), label: 'Ooze', feature: engineFeatureId('spring-scale-feedback'), create: () => new OozeGame() },
  { id: minigameId('q1_silver_sword'), label: 'Silver Sword', feature: engineFeatureId('hitstop-impact'), create: () => new SilverSwordGame() },
  { id: minigameId('q1_critical_bypass'), label: 'Critical Bypass', feature: engineFeatureId('raycast-node-picking'), create: () => new CriticalBypassGame() },
  { id: minigameId('q1_jupiter_scope'), label: 'Jupiter Scope', feature: engineFeatureId('proximity-lock-on'), create: () => new JupiterScopeGame() },
  { id: minigameId('q1_alfredo'), label: 'Alfredo and the Fettucini', feature: engineFeatureId('ballistic-projectile-arc'), create: () => new AlfredoGame() },
  { id: minigameId('q1_operation_full_moon'), label: 'Operation Full-Moon', feature: engineFeatureId('gravity-thrust-integration'), create: () => new OperationFullMoonGame() },
  { id: minigameId('q1_dam_busters'), label: 'Dam Busters', feature: engineFeatureId('area-of-effect-blast'), create: () => new DamBustersGame() },
  { id: minigameId('q1_thrusters'), label: 'Thrusters', feature: engineFeatureId('camera-trauma-shake'), create: () => new ThrustersGame() },
  { id: minigameId('q1_haunted_halls'), label: 'Haunted Halls of Wentworth', feature: engineFeatureId('ai-wander-pursuit'), create: () => new HauntedHallsGame() },
];

/** Ids in catalogue order, DERIVED so there is no second list to keep in sync. */
export const Q1_GAME_IDS = Q1_GAMES.map((game) => game.id);
