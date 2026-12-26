/**
 * client/src/games/minigames/cheetahmen/CheetahmenTypes.ts
 * Single source of truth for the cheetahmen minigame type contract.
 * Every module in this directory imports its types from here.
 */

import * as THREE from 'three';
import type { HealthBar } from '../minigameHelpers';

/** Per-stage music track ids. One explicit track per stage flavour. */
export type CheetahmenMusicId =
  | 'stage_beat_em_up'
  | 'stage_platformer'
  | 'stage_boss'
  | 'stage_end_boss'
  | 'menu'
  | 'game_over';

/** Deterministic SFX ids. */
export type CheetahmenSoundId =
  | 'jump'
  | 'attack_normal'
  | 'attack_special'
  | 'enemy_hit'
  | 'enemy_defeated'
  | 'stage_clear'
  | 'boss_hit'
  | 'boss_defeated'
  | 'cheetah_death'
  | 'scream'
  | 'hookshot'
  | 'door_open';

/** Every id the audio module understands � music and SFX share one namespace. */
export type CheetahmenAudioId = CheetahmenMusicId | CheetahmenSoundId;

/** Playable character types. */
export type CharacterType = 'aries' | 'hercules' | 'apollo';

/** Enemy archetypes. */
export type EnemyType = 'grunt' | 'brute' | 'flyer' | 'thug' | 'ninja';

/** Stage flavour. */
export type StageType = 'beat-em-up' | 'platformer' | 'boss' | 'end-boss' | 'water';

/** Engine procedural prop kinds. */
export type EnginePropKind = 'anvil' | 'barrel' | 'fence' | 'bridge' | 'smithy';

/** Axis-aligned hitbox with damage metadata. */
export interface Hitbox {
  readonly box: THREE.Box3;
  readonly active: boolean;
  readonly damage: number;
  readonly ownerId: string;
}

/** Anything that can take damage and be tracked in combat. */
export interface Combatant {
  readonly id: string;
  readonly mesh: THREE.Group;
  health: number;
  maxHealth: number;
  readonly isEnemy: boolean;
  invulnerableUntil: number;
}

/** Enemy attack state � telegraph then strike. */
export interface EnemyAttack {
  telegraphing: boolean;
  telegraphTime: number;
  active: boolean;
  activeTime: number;
  damage: number;
  knockback: number;
}

/** Stage-clear condition result. */
export interface StageClear {
  cleared: boolean;
  reason: 'none' | 'goal' | 'boss_defeated' | 'time_expired' | 'all_enemies_defeated';
}

/** Live playable-character runtime state. */
export interface CharacterState {
  type: CharacterType;
  mesh: THREE.Group;
  combatant: Combatant;
  facing: THREE.Vector3;
  attackTimer: number;
  animTime: number;
  velY: number;
  grounded: boolean;
  healthBar: HealthBar;
  flashTimer: number;
  knockbackZ: number;
  isAlive: boolean;
  specialTimer: number;
  /** Metres from the mesh root down to the model's feet (0.65 * model scale). */
  footOffset: number;
  /** Ground contact shadow, kept on the support surface while jumping. */
  shadow: THREE.Mesh;
}

/** Live enemy runtime state. */
export interface EnemyState {
  mesh: THREE.Group;
  combatant: Combatant;
  hitbox: Hitbox;
  healthBar: HealthBar;
  type: EnemyType;
  velY: number;
  grounded: boolean;
  flyOffset: number;
  attack: EnemyAttack | null;
  telegraph: THREE.Mesh | null;
  outlineTelegraph: THREE.Mesh | null;
  facing: THREE.Vector3;
  attackCooldown: number;
  shadow: THREE.Mesh;
}

/** Boss telegraph visual state. */
export interface BossTelegraph {
  mesh: THREE.Mesh | null;
  outline: THREE.Mesh | null;
  radius: number;
  active: boolean;
  startTime: number;
  duration: number;
  expires: number;
}

/** Boss runtime state. */
export interface BossState {
  mesh: THREE.Group;
  combatant: Combatant;
  hitbox: Hitbox;
  healthBar: HealthBar;
  telegraph: BossTelegraph;
  phase: number;
  patternTimer: number;
  patternIndex: number;
  facing: THREE.Vector3;
  velY: number;
  grounded: boolean;
  currentPattern: string | null;
  lastPattern: string | null;
  staggerBar: number;
  maxStagger: number;
  shadow: THREE.Mesh;
}

/** One enemy spawn wave. */
export interface EnemyWave {
  time: number;
  type: EnemyType;
  count: number;
  interval: number;
}

/** One scrolling beat-em-up section. */
export interface StageSection {
  startZ: number;
  barrierZ: number;
  spawns: [EnemyType, number, number][];
}

/** One boss attack pattern. */
export interface BossPattern {
  time: number;
  pattern: 'walk' | 'jump_slam' | 'projectile_burst' | 'shockwave' | 'enrage';
  duration: number;
}

/** Full stage definition. */
export interface StageDef {
  id: string;
  label: string;
  type: StageType;
  size: number;
  groundY: number;
  waves?: EnemyWave[];
  sections?: StageSection[];
  bossTime?: number;
  bossPatterns?: BossPattern[];
  platforms?: [number, number, number, number, number, number][];
  props?: [number, number, number, number, number, number][];
  engineProps?: [EnginePropKind, number, number, number][];
  goal?: [number, number, number];
  timeLimit?: number;
}
