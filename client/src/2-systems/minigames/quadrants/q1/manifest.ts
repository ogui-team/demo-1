/**
 * 2-systems/minigames/quadrants/q1/manifest.ts
 * Quadrant Q1 — The Arcade Classics (Games 01–13).
 *
 * Exports Q1_GAMES: the self-contained manifest of all 13 Q1 minigame
 * factories. Disjoint from q2/q3/q4 — zero-collision partition.
 */

import type { MinigameFactory } from '../../types';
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

export const Q1_GAMES: MinigameFactory[] = [
  () => new FireBreathersGame(),
  () => new StarEvilGame(),
  () => new IlluminatorGame(),
  () => new GForceFightersGame(),
  () => new OozeGame(),
  () => new SilverSwordGame(),
  () => new CriticalBypassGame(),
  () => new JupiterScopeGame(),
  () => new AlfredoGame(),
  () => new OperationFullMoonGame(),
  () => new DamBustersGame(),
  () => new ThrustersGame(),
  () => new HauntedHallsGame(),
];

export const Q1_GAME_IDS = [
  'q1_fire_breathers',
  'q1_star_evil',
  'q1_illuminator',
  'q1_g_force_fighters',
  'q1_ooze',
  'q1_silver_sword',
  'q1_critical_bypass',
  'q1_jupiter_scope',
  'q1_alfredo',
  'q1_operation_full_moon',
  'q1_dam_busters',
  'q1_thrusters',
  'q1_haunted_halls',
] as const;
