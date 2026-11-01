/**
 * 2-systems/minigames/quadrants/q1/manifest.ts
 * Quadrant Q1 — The Arcade Classics (Games 01–13).
 *
 * One {@link MinigameCatalogueEntry} per game: id, label and factory in a single
 * record. Do NOT split this back into parallel `Q1_GAMES` / `Q1_GAME_IDS` arrays
 * — that shape let 26 of the 52 games be authored with the wrong quadrant id and
 * still compile (see `types.ts`, `MinigameCatalogueEntry`).
 */

import { minigameId, type MinigameCatalogueEntry } from '../../types';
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
  { id: minigameId('q1_fire_breathers'), label: 'Fire Breathers', create: () => new FireBreathersGame() },
  { id: minigameId('q1_star_evil'), label: 'Star Evil', create: () => new StarEvilGame() },
  { id: minigameId('q1_illuminator'), label: 'Illuminator', create: () => new IlluminatorGame() },
  { id: minigameId('q1_g_force_fighters'), label: 'G-Force Fighters', create: () => new GForceFightersGame() },
  { id: minigameId('q1_ooze'), label: 'Ooze', create: () => new OozeGame() },
  { id: minigameId('q1_silver_sword'), label: 'Silver Sword', create: () => new SilverSwordGame() },
  { id: minigameId('q1_critical_bypass'), label: 'Critical Bypass', create: () => new CriticalBypassGame() },
  { id: minigameId('q1_jupiter_scope'), label: 'Jupiter Scope', create: () => new JupiterScopeGame() },
  { id: minigameId('q1_alfredo'), label: 'Alfredo and the Fettucini', create: () => new AlfredoGame() },
  { id: minigameId('q1_operation_full_moon'), label: 'Operation Full-Moon', create: () => new OperationFullMoonGame() },
  { id: minigameId('q1_dam_busters'), label: 'Dam Busters', create: () => new DamBustersGame() },
  { id: minigameId('q1_thrusters'), label: 'Thrusters', create: () => new ThrustersGame() },
  { id: minigameId('q1_haunted_halls'), label: 'Haunted Halls of Wentworth', create: () => new HauntedHallsGame() },
];

/** Ids in catalogue order, DERIVED so there is no second list to keep in sync. */
export const Q1_GAME_IDS = Q1_GAMES.map((game) => game.id);
