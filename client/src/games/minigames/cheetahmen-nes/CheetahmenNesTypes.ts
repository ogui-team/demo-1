/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesTypes.ts
 * Single source of truth for the NES Cheetahmen recreation type contract.
 * Every module in this directory imports its types from here.
 */

/** Playable brothers (2 stages each). */
export type NesCharacterId = 'aries' | 'hercules' | 'apollo';

/** Play-style: authentic rules, forgiving retro, or assist (no glitches). */
export type NesMode = 'authentic' | 'retro' | 'assist';

/** Regular enemy archetypes. */
export type NesEnemyType =
  | 'bat'
  | 'shield'
  | 'satan'
  | 'ooze'
  | 'robot'
  | 'slasher'
  | 'bricker';

/** Bosses: one per boss stage. */
export type NesBossType = 'hyena' | 'rhino' | 'scavenger';

/** Stage structural flavour. */
export type NesStageKind = 'belt' | 'side' | 'boss' | 'bonus' | 'glitch';

/** Secret entrance kinds that lead to Level 9. */
export type NesSecretKind = 'waterfall' | 'hideout' | 'pit';

/** One frame of intent, built from the harness key set. */
export interface NesIntent {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  jump: boolean;
  attack: boolean;
  start: boolean;
}

/** A secret entrance placed along a stage. */
export interface NesSecretDef {
  readonly kind: NesSecretKind;
  readonly x: number;
  readonly width: number;
}

/** Full stage definition. One owner of the stage schedule. */
export interface NesStageDef {
  readonly id: string;
  readonly label: string;
  /** 0-based main-stage index; -1 for the bonus/glitch rooms. */
  readonly stageIndex: number;
  readonly kind: NesStageKind;
  /** Camera/movement mode. */
  readonly mode: 'belt' | 'side';
  readonly groundY: number;
  readonly startX: number;
  readonly goalX: number;
  readonly bossTriggerX?: number;
  readonly boss?: NesBossType;
  readonly secrets?: readonly NesSecretDef[];
  readonly palette: readonly number[];
}

/** Live player runtime state. */
export interface NesPlayerState {
  character: NesCharacterId;
  x: number;
  y: number;
  vy: number;
  facing: 1 | -1;
  grounded: boolean;
  health: number;
  maxHealth: number;
  invulnerabilityTimer: number;
  hurtTimer: number;
  attackTimer: number;
  animTime: number;
}

/** Live enemy runtime state. */
export interface NesEnemyState {
  readonly id: number;
  readonly type: NesEnemyType;
  x: number;
  y: number;
  vy: number;
  facing: 1 | -1;
  health: number;
  readonly maxHealth: number;
}

/** Live boss runtime state. */
export interface NesBossState {
  readonly type: NesBossType;
  x: number;
  y: number;
  readonly homeY: number;
  health: number;
  readonly maxHealth: number;
  facing: 1 | -1;
}

/** Every drawable frame in the procedural atlas. */
export const NES_FRAME_IDS = [
  'aries_idle',
  'aries_run',
  'aries_jump',
  'aries_attack',
  'hercules_idle',
  'hercules_run',
  'hercules_jump',
  'hercules_attack',
  'apollo_idle',
  'apollo_run',
  'apollo_jump',
  'apollo_attack',
  'enemy_bat',
  'enemy_shield',
  'enemy_satan',
  'enemy_ooze',
  'enemy_robot',
  'enemy_slasher',
  'enemy_bricker',
  'boss_hyena',
  'boss_rhino',
  'boss_scavenger',
  'tile_ground',
  'tile_brick',
  'tile_ladder',
  'tile_water',
  'icon_1up',
  'icon_heart',
  'projectile_arrow',
] as const;

export type NesFrameId = (typeof NES_FRAME_IDS)[number];

// ─── Tunables (shared by player, combat and game) ───────────────────────────
export const NES_GRAVITY = 30;
export const NES_JUMP_IMPULSE = 11;
export const NES_MOVE_SPEED = 6;
export const NES_MAX_LIVES = 4;
export const NES_HP = 4;
export const NES_IFRAME_SECONDS = 0.6;