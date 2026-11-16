/**
 * 2-systems/minigames/cheetahmen/CheetahmenStage.ts
 * Stage definitions for the action-platformer minigame.
 *
 * Each stage declares its type, layout, enemy wave schedule, boss spawn, and
 * goal condition. One owner of the stage schedule — no parallel arrays.
 */

import type { CharacterType, EnemyType, StageType, EnginePropKind } from './CheetahmenTypes';
export type { CharacterType, EnemyType, StageType };

export interface EnemyWave {
  /** Seconds after stage start when this wave spawns. */
  time: number;
  type: EnemyType;
  count: number;
  /** Interval between individual spawns within the wave (seconds). */
  interval: number;
}

export interface StageSection {
  /** Z position where this section begins. */
  startZ: number;
  /** Z position of the barrier (cannot advance past until cleared). */
  barrierZ: number;
  /** Enemies to spawn in this section: [type, count, zOffset from startZ]. */
  spawns: [EnemyType, number, number][];
}

export interface BossPattern {
  /** Seconds after boss spawn when this pattern becomes active. */
  time: number;
  /** Pattern id — must match a handler in CheetahmenGame. */
  pattern: 'walk' | 'jump_slam' | 'projectile_burst' | 'shockwave' | 'enrage';
  /** Duration the pattern stays active (seconds). */
  duration: number;
}

export interface StageDef {
  id: string;
  label: string;
  type: StageType;
  size: number;
  /** Ground Y for this stage. */
  groundY: number;
  /** Enemy waves (beat-em-up and boss stages) - legacy time-based. */
  waves?: EnemyWave[];
  /** Sections for scrolling beat-em-up stages. */
  sections?: StageSection[];
  /** Boss spawn time (boss stages only). */
  bossTime?: number;
  /** Boss attack patterns (boss stages only). */
  bossPatterns?: BossPattern[];
  /** Platforms (platformer stages): [x, y, z, w, h, d]. */
  platforms?: [number, number, number, number, number, number][];
  /** Props (platformer stages): [x, y, z, w, h, d]. */
  props?: [number, number, number, number, number, number][];
  /** Engine props placed in this stage: [kind, x, y, z]. */
  engineProps?: [EnginePropKind, number, number, number][];
  /** Goal position (platformer stages). */
  goal?: [number, number, number];
  /** Time limit in seconds (null = none). */
  timeLimit?: number;
}


/** Per-character combat stats. */
export interface CharacterStats {
  maxHealth: number;
  moveSpeed: number;
  attackCooldown: number;
  specialCooldown: number;
}

/** Per-enemy archetype combat stats. */
export interface EnemyStats {
  maxHealth: number;
  moveSpeed: number;
  damage: number;
  attackCooldown: number;
}

export const CHARACTER_STATS: Record<CharacterType, CharacterStats> = {
  aries:   { maxHealth: 100, moveSpeed: 8,  attackCooldown: 0.6, specialCooldown: 1.2 },
  hercules:{ maxHealth: 140, moveSpeed: 7,  attackCooldown: 0.8, specialCooldown: 1.5 },
  apollo:  { maxHealth: 80,  moveSpeed: 9,  attackCooldown: 0.5, specialCooldown: 1.0 },
};

export const ENEMY_STATS: Record<EnemyType, EnemyStats> = {
  grunt:  { maxHealth: 50,  moveSpeed: 5, damage: 15, attackCooldown: 1.5 },
  brute:  { maxHealth: 90,  moveSpeed: 4, damage: 25, attackCooldown: 2.0 },
  flyer:  { maxHealth: 40,  moveSpeed: 6, damage: 12, attackCooldown: 1.2 },
  thug:   { maxHealth: 60,  moveSpeed: 5, damage: 18, attackCooldown: 1.4 },
  ninja:  { maxHealth: 45,  moveSpeed: 7, damage: 14, attackCooldown: 1.1 },
};

/** All stage definitions. Single owner of the stage schedule. */
export const STAGE_DEFS: StageDef[] = [
  // ── Beat-em-up stages (1-7) ──
  {
    id: 'stage_1',
    label: 'Stage 1 — The Street',
    type: 'beat-em-up',
    size: 120,
    groundY: 0.6,
    sections: [
      { startZ: -50, barrierZ: -30, spawns: [['grunt', 3, -45], ['grunt', 2, -38]] },
      { startZ: -30, barrierZ: -10, spawns: [['grunt', 4, -25], ['brute', 1, -18]] },
      { startZ: -10, barrierZ: 10, spawns: [['grunt', 3, -5], ['flyer', 2, 0], ['brute', 1, 5]] },
      { startZ: 10, barrierZ: 30, spawns: [['grunt', 4, 15], ['brute', 2, 22]] },
      { startZ: 30, barrierZ: 50, spawns: [['grunt', 3, 35], ['flyer', 3, 40], ['brute', 2, 45]] },
    ],
    engineProps: [
      ['anvil', -40, 0.6, 0],
      ['barrel', -20, 0.6, 0],
      ['fence', 0, 0.6, 0],
      ['bridge', 20, 0.6, 0],
      ['smithy', 40, 0.6, 0],
    ],
    goal: [55, 0.6, 0],
  },
  {
    id: 'stage_2',
    label: 'Stage 2 — The Climb',
    type: 'platformer',
    size: 48,
    groundY: 0.6,
    platforms: [
      [0, 0.6, 0, 4, 0.2, 4],
      [0, 1.6, 3, 4, 0.2, 4],
      [0, 2.0, 6, 4, 0.2, 4],
      [0, 1.6, 9, 4, 0.2, 4],
      [0, 0.6, 12, 4, 0.2, 4],
      [0, 1.6, 15, 4, 0.2, 4],
      [0, 2.0, 18, 4, 0.2, 4],
      [0, 1.6, 21, 4, 0.2, 4],
    ],
    props: [
      [2, 1.0, 4, 1, 1, 1],
      [-2, 1.0, 7, 1, 1, 1],
      [2, 1.0, 10, 1, 1, 1],
      [-2, 1.0, 13, 1, 1, 1],
      [2, 1.0, 16, 1, 1, 1],
      [-2, 1.0, 19, 1, 1, 1],
    ],
    engineProps: [
      ['anvil', 2, 0.6, 4],
      ['barrel', -2, 0.6, 10],
      ['fence', 2, 0.6, 16],
    ],
    goal: [0, 2.0, 21],
    timeLimit: 90,
  },
  {
    id: 'stage_3',
    label: 'Stage 3 — The Keep',
    type: 'boss',
    size: 32,
    groundY: 0.6,
    waves: [
      { time: 1.0, type: 'grunt', count: 6, interval: 0.5 },
      { time: 5.0, type: 'brute', count: 3, interval: 0.8 },
    ],
    bossTime: 10.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 4.0 },
      { time: 4.0, pattern: 'jump_slam', duration: 2.0 },
      { time: 6.0, pattern: 'walk', duration: 3.0 },
      { time: 9.0, pattern: 'projectile_burst', duration: 2.0 },
      { time: 11.0, pattern: 'walk', duration: 3.0 },
      { time: 14.0, pattern: 'shockwave', duration: 2.0 },
      { time: 16.0, pattern: 'walk', duration: 3.0 },
      { time: 19.0, pattern: 'projectile_burst', duration: 2.0 },
    ],
    engineProps: [
      ['anvil', -6, 0.6, -6],
      ['smithy', 6, 0.6, -6],
      ['fence', 0, 0.6, 8],
    ],
    timeLimit: 120,
  },
  {
    id: 'stage_4',
    label: 'Stage 4 — The Sewers',
    type: 'beat-em-up',
    size: 120,
    groundY: 0.6,
    sections: [
      { startZ: -50, barrierZ: -30, spawns: [['grunt', 4, -45], ['thug', 2, -38]] },
      { startZ: -30, barrierZ: -10, spawns: [['brute', 2, -25], ['ninja', 2, -18]] },
      { startZ: -10, barrierZ: 10, spawns: [['grunt', 3, -5], ['thug', 3, 0], ['brute', 1, 5]] },
      { startZ: 10, barrierZ: 30, spawns: [['ninja', 4, 15], ['brute', 2, 22]] },
      { startZ: 30, barrierZ: 50, spawns: [['grunt', 4, 35], ['thug', 3, 40], ['ninja', 2, 45]] },
    ],
    engineProps: [
      ['barrel', -40, 0.6, 0],
      ['fence', -20, 0.6, 0],
      ['bridge', 0, 0.6, 0],
      ['anvil', 20, 0.6, 0],
      ['smithy', 40, 0.6, 0],
    ],
    goal: [55, 0.6, 0],
  },
  {
    id: 'stage_5',
    label: 'Stage 5 — The Slums',
    type: 'beat-em-up',
    size: 120,
    groundY: 0.6,
    sections: [
      { startZ: -50, barrierZ: -30, spawns: [['thug', 3, -45], ['ninja', 2, -38]] },
      { startZ: -30, barrierZ: -10, spawns: [['brute', 3, -25], ['grunt', 4, -18]] },
      { startZ: -10, barrierZ: 10, spawns: [['ninja', 3, -5], ['thug', 3, 0], ['brute', 1, 5]] },
      { startZ: 10, barrierZ: 30, spawns: [['grunt', 4, 15], ['ninja', 3, 22]] },
      { startZ: 30, barrierZ: 50, spawns: [['brute', 3, 35], ['thug', 4, 40], ['ninja', 3, 45]] },
    ],
    engineProps: [
      ['smithy', -40, 0.6, 0],
      ['bridge', -20, 0.6, 0],
      ['barrel', 0, 0.6, 0],
      ['fence', 20, 0.6, 0],
      ['anvil', 40, 0.6, 0],
    ],
    goal: [55, 0.6, 0],
  },
  {
    id: 'stage_6',
    label: 'Stage 6 — The Foundry',
    type: 'boss',
    size: 32,
    groundY: 0.6,
    waves: [
      { time: 1.0, type: 'brute', count: 4, interval: 0.6 },
      { time: 4.0, type: 'thug', count: 5, interval: 0.5 },
    ],
    bossTime: 10.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 3.0 },
      { time: 3.0, pattern: 'jump_slam', duration: 2.0 },
      { time: 5.0, pattern: 'walk', duration: 3.0 },
      { time: 8.0, pattern: 'shockwave', duration: 2.0 },
      { time: 10.0, pattern: 'walk', duration: 3.0 },
      { time: 13.0, pattern: 'projectile_burst', duration: 2.0 },
      { time: 15.0, pattern: 'walk', duration: 3.0 },
      { time: 18.0, pattern: 'jump_slam', duration: 2.0 },
    ],
    engineProps: [
      ['anvil', -6, 0.6, -6],
      ['smithy', 6, 0.6, -6],
      ['barrel', 0, 0.6, 8],
    ],
    timeLimit: 120,
  },
  {
    id: 'stage_7',
    label: 'Stage 7 — The Docks',
    type: 'beat-em-up',
    size: 120,
    groundY: 0.6,
    sections: [
      { startZ: -50, barrierZ: -30, spawns: [['brute', 2, -45], ['ninja', 3, -38]] },
      { startZ: -30, barrierZ: -10, spawns: [['thug', 4, -25], ['brute', 2, -18]] },
      { startZ: -10, barrierZ: 10, spawns: [['grunt', 4, -5], ['thug', 3, 0], ['ninja', 2, 5]] },
      { startZ: 10, barrierZ: 30, spawns: [['brute', 3, 15], ['ninja', 4, 22]] },
      { startZ: 30, barrierZ: 50, spawns: [['thug', 4, 35], ['brute', 3, 40], ['ninja', 4, 45]] },
    ],
    engineProps: [
      ['anvil', -40, 0.6, 0],
      ['barrel', -20, 0.6, 0],
      ['bridge', 0, 0.6, 0],
      ['fence', 20, 0.6, 0],
      ['smithy', 40, 0.6, 0],
    ],
    goal: [55, 0.6, 0],
  },
  // ── Platformer stages (8-14) ──
  {
    id: 'stage_8',
    label: 'Stage 8 — The Rooftops',
    type: 'platformer',
    size: 48,
    groundY: 0.6,
    platforms: [
      [0, 0.6, 0, 4, 0.2, 4],
      [-4, 1.4, 4, 4, 0.2, 4],
      [4, 2.2, 8, 4, 0.2, 4],
      [0, 3.0, 12, 4, 0.2, 4],
      [-4, 3.8, 16, 4, 0.2, 4],
      [4, 4.6, 20, 4, 0.2, 4],
      [0, 5.4, 24, 4, 0.2, 4],
      [-4, 6.2, 28, 4, 0.2, 4],
    ],
    props: [
      [2, 1.0, 6, 1, 1, 1],
      [-2, 1.0, 10, 1, 1, 1],
      [2, 1.0, 14, 1, 1, 1],
      [-2, 1.0, 18, 1, 1, 1],
      [2, 1.0, 22, 1, 1, 1],
    ],
    engineProps: [
      ['fence', 2, 0.6, 6],
      ['barrel', -2, 0.6, 14],
      ['bridge', 2, 0.6, 20],
    ],
    goal: [0, 7.0, 30],
    timeLimit: 90,
  },
  {
    id: 'stage_9',
    label: 'Stage 9 — The Tower',
    type: 'boss',
    size: 32,
    groundY: 0.6,
    waves: [
      { time: 1.0, type: 'ninja', count: 5, interval: 0.5 },
      { time: 4.0, type: 'flyer', count: 4, interval: 0.7 },
    ],
    bossTime: 10.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 3.0 },
      { time: 3.0, pattern: 'projectile_burst', duration: 2.0 },
      { time: 5.0, pattern: 'walk', duration: 3.0 },
      { time: 8.0, pattern: 'jump_slam', duration: 2.0 },
      { time: 10.0, pattern: 'walk', duration: 3.0 },
      { time: 13.0, pattern: 'shockwave', duration: 2.0 },
      { time: 15.0, pattern: 'walk', duration: 3.0 },
      { time: 18.0, pattern: 'projectile_burst', duration: 2.0 },
    ],
    engineProps: [
      ['anvil', -6, 0.6, -6],
      ['fence', 0, 0.6, 8],
      ['smithy', 6, 0.6, -6],
    ],
    timeLimit: 120,
  },
  {
    id: 'stage_10',
    label: 'Stage 10 — The Caverns',
    type: 'platformer',
    size: 48,
    groundY: 0.6,
    platforms: [
      [0, 0.6, 0, 4, 0.2, 4],
      [4, 1.2, 4, 4, 0.2, 4],
      [-4, 2.0, 8, 4, 0.2, 4],
      [0, 2.8, 12, 4, 0.2, 4],
      [4, 3.6, 16, 4, 0.2, 4],
      [-4, 4.4, 20, 4, 0.2, 4],
      [0, 5.2, 24, 4, 0.2, 4],
      [4, 6.0, 28, 4, 0.2, 4],
    ],
    props: [
      [2, 1.0, 6, 1, 1, 1],
      [-2, 1.0, 10, 1, 1, 1],
      [2, 1.0, 14, 1, 1, 1],
      [-2, 1.0, 18, 1, 1, 1],
    ],
    engineProps: [
      ['barrel', 2, 0.6, 8],
      ['fence', -2, 0.6, 16],
      ['bridge', 2, 0.6, 24],
    ],
    goal: [4, 6.8, 30],
    timeLimit: 90,
  },
  {
    id: 'stage_11',
    label: 'Stage 11 — The Market',
    type: 'beat-em-up',
    size: 120,
    groundY: 0.6,
    sections: [
      { startZ: -50, barrierZ: -30, spawns: [['grunt', 4, -45], ['thug', 3, -38]] },
      { startZ: -30, barrierZ: -10, spawns: [['ninja', 3, -25], ['brute', 2, -18]] },
      { startZ: -10, barrierZ: 10, spawns: [['thug', 4, -5], ['grunt', 4, 0], ['brute', 1, 5]] },
      { startZ: 10, barrierZ: 30, spawns: [['ninja', 4, 15], ['thug', 3, 22]] },
      { startZ: 30, barrierZ: 50, spawns: [['grunt', 4, 35], ['ninja', 4, 40], ['brute', 3, 45]] },
    ],
    engineProps: [
      ['smithy', -40, 0.6, 0],
      ['bridge', -20, 0.6, 0],
      ['anvil', 0, 0.6, 0],
      ['barrel', 20, 0.6, 0],
      ['fence', 40, 0.6, 0],
    ],
    goal: [55, 0.6, 0],
  },
  {
    id: 'stage_12',
    label: 'Stage 12 — The Arena',
    type: 'boss',
    size: 32,
    groundY: 0.6,
    waves: [
      { time: 1.0, type: 'brute', count: 5, interval: 0.5 },
      { time: 4.0, type: 'thug', count: 6, interval: 0.5 },
    ],
    bossTime: 10.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 3.0 },
      { time: 3.0, pattern: 'shockwave', duration: 2.0 },
      { time: 5.0, pattern: 'walk', duration: 3.0 },
      { time: 8.0, pattern: 'projectile_burst', duration: 2.0 },
      { time: 10.0, pattern: 'walk', duration: 3.0 },
      { time: 13.0, pattern: 'jump_slam', duration: 2.0 },
      { time: 15.0, pattern: 'walk', duration: 3.0 },
      { time: 18.0, pattern: 'shockwave', duration: 2.0 },
    ],
    engineProps: [
      ['anvil', -6, 0.6, -6],
      ['barrel', 0, 0.6, 8],
      ['smithy', 6, 0.6, -6],
    ],
    timeLimit: 120,
  },
  {
    id: 'stage_13',
    label: 'Stage 13 — The Spire',
    type: 'platformer',
    size: 48,
    groundY: 0.6,
    platforms: [
      [0, 0.6, 0, 4, 0.2, 4],
      [-4, 1.5, 4, 4, 0.2, 4],
      [4, 2.4, 8, 4, 0.2, 4],
      [0, 3.3, 12, 4, 0.2, 4],
      [-4, 4.2, 16, 4, 0.2, 4],
      [4, 5.1, 20, 4, 0.2, 4],
      [0, 6.0, 24, 4, 0.2, 4],
      [-4, 6.9, 28, 4, 0.2, 4],
    ],
    props: [
      [2, 1.0, 6, 1, 1, 1],
      [-2, 1.0, 10, 1, 1, 1],
      [2, 1.0, 14, 1, 1, 1],
      [-2, 1.0, 18, 1, 1, 1],
      [2, 1.0, 22, 1, 1, 1],
    ],
    engineProps: [
      ['fence', 2, 0.6, 8],
      ['barrel', -2, 0.6, 16],
      ['bridge', 2, 0.6, 24],
    ],
    goal: [-4, 7.7, 30],
    timeLimit: 90,
  },
  {
    id: 'stage_14',
    label: 'Stage 14 — The Docks',
    type: 'platformer',
    size: 48,
    groundY: 0.6,
    platforms: [
      [0, 0.6, 0, 4, 0.2, 4],
      [4, 1.0, 4, 4, 0.2, 4],
      [-4, 1.6, 8, 4, 0.2, 4],
      [0, 2.4, 12, 4, 0.2, 4],
      [4, 3.2, 16, 4, 0.2, 4],
      [-4, 4.0, 20, 4, 0.2, 4],
      [0, 4.8, 24, 4, 0.2, 4],
      [4, 5.6, 28, 4, 0.2, 4],
    ],
    props: [
      [2, 1.0, 6, 1, 1, 1],
      [-2, 1.0, 10, 1, 1, 1],
      [2, 1.0, 14, 1, 1, 1],
      [-2, 1.0, 18, 1, 1, 1],
    ],
    engineProps: [
      ['bridge', 2, 0.6, 8],
      ['fence', -2, 0.6, 16],
      ['barrel', 2, 0.6, 24],
    ],
    goal: [4, 6.4, 30],
    timeLimit: 90,
  },
  // ── Boss stages (15-20) ──
  {
    id: 'stage_15',
    label: 'Stage 15 — Oni Blacksmith',
    type: 'boss',
    size: 48,
    groundY: 0.6,
    waves: [
      { time: 1.0, type: 'brute', count: 4, interval: 0.5 },
      { time: 4.0, type: 'thug', count: 4, interval: 0.5 },
    ],
    bossTime: 8.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 3.0 },
      { time: 3.0, pattern: 'jump_slam', duration: 2.0 },
      { time: 5.0, pattern: 'walk', duration: 3.0 },
      { time: 8.0, pattern: 'shockwave', duration: 2.0 },
      { time: 10.0, pattern: 'walk', duration: 3.0 },
      { time: 13.0, pattern: 'projectile_burst', duration: 2.0 },
      { time: 15.0, pattern: 'walk', duration: 3.0 },
      { time: 18.0, pattern: 'jump_slam', duration: 2.0 },
    ],
    engineProps: [
      ['anvil', -8, 0.6, -8],
      ['smithy', 8, 0.6, -8],
      ['barrel', 0, 0.6, 12],
    ],
    timeLimit: 180,
  },
  {
    id: 'stage_16',
    label: 'Stage 16 — The Depths',
    type: 'beat-em-up',
    size: 120,
    groundY: 0.6,
    sections: [
      { startZ: -50, barrierZ: -30, spawns: [['ninja', 4, -45], ['brute', 2, -38]] },
      { startZ: -30, barrierZ: -10, spawns: [['thug', 4, -25], ['flyer', 3, -18]] },
      { startZ: -10, barrierZ: 10, spawns: [['brute', 3, -5], ['thug', 4, 0], ['ninja', 2, 5]] },
      { startZ: 10, barrierZ: 30, spawns: [['flyer', 4, 15], ['brute', 3, 22]] },
      { startZ: 30, barrierZ: 50, spawns: [['thug', 4, 35], ['ninja', 4, 40], ['brute', 4, 45]] },
    ],
    engineProps: [
      ['bridge', -40, 0.6, 0],
      ['anvil', -20, 0.6, 0],
      ['fence', 0, 0.6, 0],
      ['barrel', 20, 0.6, 0],
      ['smithy', 40, 0.6, 0],
    ],
    goal: [55, 0.6, 0],
  },
  {
    id: 'stage_17',
    label: 'Stage 17 — The Summit',
    type: 'platformer',
    size: 48,
    groundY: 0.6,
    platforms: [
      [0, 0.6, 0, 4, 0.2, 4],
      [-4, 1.3, 4, 4, 0.2, 4],
      [4, 2.0, 8, 4, 0.2, 4],
      [0, 2.7, 12, 4, 0.2, 4],
      [-4, 3.4, 16, 4, 0.2, 4],
      [4, 4.1, 20, 4, 0.2, 4],
      [0, 4.8, 24, 4, 0.2, 4],
      [-4, 5.5, 28, 4, 0.2, 4],
    ],
    props: [
      [2, 1.0, 6, 1, 1, 1],
      [-2, 1.0, 10, 1, 1, 1],
      [2, 1.0, 14, 1, 1, 1],
      [-2, 1.0, 18, 1, 1, 1],
    ],
    engineProps: [
      ['barrel', 2, 0.6, 10],
      ['fence', -2, 0.6, 18],
      ['bridge', 2, 0.6, 26],
    ],
    goal: [-4, 6.3, 30],
    timeLimit: 90,
  },
  {
    id: 'stage_18',
    label: 'Stage 18 — Jorogumo Lair',
    type: 'boss',
    size: 48,
    groundY: 0.6,
    waves: [
      { time: 1.0, type: 'flyer', count: 4, interval: 0.6 },
      { time: 4.0, type: 'ninja', count: 4, interval: 0.5 },
    ],
    bossTime: 8.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 3.0 },
      { time: 3.0, pattern: 'projectile_burst', duration: 2.0 },
      { time: 5.0, pattern: 'walk', duration: 3.0 },
      { time: 8.0, pattern: 'shockwave', duration: 2.0 },
      { time: 10.0, pattern: 'walk', duration: 3.0 },
      { time: 13.0, pattern: 'jump_slam', duration: 2.0 },
      { time: 15.0, pattern: 'walk', duration: 3.0 },
      { time: 18.0, pattern: 'projectile_burst', duration: 2.0 },
    ],
    engineProps: [
      ['anvil', -8, 0.6, -8],
      ['smithy', 8, 0.6, -8],
      ['barrel', 0, 0.6, 12],
    ],
    timeLimit: 180,
  },
  {
    id: 'stage_19',
    label: 'Stage 19 — The Palace',
    type: 'beat-em-up',
    size: 120,
    groundY: 0.6,
    sections: [
      { startZ: -50, barrierZ: -30, spawns: [['brute', 3, -45], ['thug', 4, -38]] },
      { startZ: -30, barrierZ: -10, spawns: [['ninja', 4, -25], ['flyer', 3, -18]] },
      { startZ: -10, barrierZ: 10, spawns: [['thug', 4, -5], ['brute', 3, 0], ['ninja', 2, 5]] },
      { startZ: 10, barrierZ: 30, spawns: [['flyer', 4, 15], ['thug', 3, 22]] },
      { startZ: 30, barrierZ: 50, spawns: [['brute', 4, 35], ['thug', 4, 40], ['ninja', 4, 45]] },
    ],
    engineProps: [
      ['smithy', -40, 0.6, 0],
      ['bridge', -20, 0.6, 0],
      ['anvil', 0, 0.6, 0],
      ['barrel', 20, 0.6, 0],
      ['fence', 40, 0.6, 0],
    ],
    goal: [55, 0.6, 0],
  },
  {
    id: 'stage_20',
    label: 'Stage 20 — The Temple',
    type: 'boss',
    size: 48,
    groundY: 0.6,
    waves: [
      { time: 1.0, type: 'thug', count: 5, interval: 0.5 },
      { time: 4.0, type: 'brute', count: 3, interval: 0.7 },
    ],
    bossTime: 8.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 3.0 },
      { time: 3.0, pattern: 'shockwave', duration: 2.0 },
      { time: 5.0, pattern: 'walk', duration: 3.0 },
      { time: 8.0, pattern: 'projectile_burst', duration: 2.0 },
      { time: 10.0, pattern: 'walk', duration: 3.0 },
      { time: 13.0, pattern: 'jump_slam', duration: 2.0 },
      { time: 15.0, pattern: 'walk', duration: 3.0 },
      { time: 18.0, pattern: 'shockwave', duration: 2.0 },
    ],
    engineProps: [
      ['anvil', -8, 0.6, -8],
      ['barrel', 0, 0.6, 12],
      ['smithy', 8, 0.6, -8],
    ],
    timeLimit: 180,
  },
  // ── End boss stage ──
  {
    id: 'stage_21',
    label: 'Stage 21 — The Chimera',
    type: 'end-boss',
    size: 64,
    groundY: 0.6,
    waves: [],
    bossTime: 1.0,
    bossPatterns: [
      { time: 0.0, pattern: 'walk', duration: 4.0 },
      { time: 4.0, pattern: 'projectile_burst', duration: 3.0 },
      { time: 7.0, pattern: 'walk', duration: 4.0 },
      { time: 11.0, pattern: 'jump_slam', duration: 3.0 },
      { time: 14.0, pattern: 'walk', duration: 4.0 },
      { time: 18.0, pattern: 'shockwave', duration: 3.0 },
      { time: 21.0, pattern: 'walk', duration: 4.0 },
      { time: 25.0, pattern: 'projectile_burst', duration: 3.0 },
      { time: 28.0, pattern: 'walk', duration: 4.0 },
      { time: 32.0, pattern: 'jump_slam', duration: 3.0 },
    ],
    engineProps: [
      ['anvil', -12, 0.6, -12],
      ['smithy', 12, 0.6, -12],
      ['fence', 0, 0.6, 20],
    ],
    timeLimit: 300,
  },
];

/** Lookup by stage id. Throws on unknown id (no catch-all default). */
export function findStageDef(id: string): StageDef {
  const def = STAGE_DEFS.find((s) => s.id === id);
  if (!def) {
    throw new Error(`[CheetahmenStage] Unknown stage id "${id}".`);
  }
  return def;
}

/** All playable character types in order. */
export const PLAYABLE_CHARACTERS: CharacterType[] = ['aries', 'hercules', 'apollo'];
