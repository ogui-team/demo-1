/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesCombat.ts
 * Damage, hit tables and enemy/boss construction. Pure logic, no THREE.
 */

import {
  NES_HP,
  NES_IFRAME_SECONDS,
  type NesBossState,
  type NesBossType,
  type NesEnemyState,
  type NesEnemyType,
  type NesMode,
  type NesPlayerState,
} from './CheetahmenNesTypes';

/** Boss hit counts (authentic NES values). */
export const BOSS_STATS: Record<NesBossType, { health: number; contactDamage: number }> = {
  hyena: { health: 5, contactDamage: 99 },
  rhino: { health: 8, contactDamage: 99 },
  scavenger: { health: 18, contactDamage: 99 },
};

/** Regular enemy health. */
export const ENEMY_STATS: Record<NesEnemyType, { health: number; damage: number }> = {
  bat: { health: 1, damage: 1 },
  shield: { health: 3, damage: 1 },
  satan: { health: 3, damage: 1 },
  ooze: { health: 2, damage: 1 },
  robot: { health: 3, damage: 1 },
  slasher: { health: 2, damage: 1 },
  bricker: { health: 3, damage: 1 },
};

/** The maximum health any regular enemy can have (for HUD scaling). */
export const ENEMY_MAX_HEALTH = 3;

export type NesDamageResult = 'hit' | 'dead';

/**
 * Apply damage to the player.
 *
 * Authentic rules: 4 HP, the first three hits are free (i-frames), the fourth
 * kills. Boss contact passes `ignoreIFrames` and is always lethal.
 */
export function applyPlayerDamage(
  player: NesPlayerState,
  amount: number,
  _mode: NesMode,
  ignoreIFrames = false,
): NesDamageResult {
  if (player.health <= 0) return 'dead';
  if (!ignoreIFrames && player.invulnerabilityTimer > 0) return 'hit';
  player.health = Math.max(0, player.health - amount);
  player.invulnerabilityTimer = NES_IFRAME_SECONDS;
  player.hurtTimer = NES_IFRAME_SECONDS;
  return player.health <= 0 ? 'dead' : 'hit';
}

/** Reset the player to full health for a fresh run. */
export function resetPlayerHealth(player: NesPlayerState, mode: NesMode): void {
  player.maxHealth = mode === 'assist' ? NES_HP + 2 : NES_HP;
  player.health = player.maxHealth;
  player.invulnerabilityTimer = 0;
  player.hurtTimer = 0;
}

/**
 * Can the player damage this enemy right now?
 *
 * The shield enemy blocks frontal hits: a player standing on the side the
 * shield faces cannot hurt it.
 */
export function canDamageEnemy(enemy: NesEnemyState, player: NesPlayerState): boolean {
  if (enemy.type === 'shield') {
    const inFront = (player.x - enemy.x) * enemy.facing > 0;
    if (inFront) return false;
  }
  return true;
}

let nextEnemyId = 1;

/** Construct a regular enemy from the shared health table. */
export function createEnemy(
  id: number,
  type: NesEnemyType,
  x: number,
  y: number,
  _z: number,
): NesEnemyState {
  const stats = ENEMY_STATS[type];
  return {
    id: id ?? nextEnemyId++,
    type,
    x,
    y,
    vy: 0,
    facing: -1,
    health: stats.health,
    maxHealth: stats.health,
  };
}

/** Construct a boss from the shared health table. */
export function createBoss(type: NesBossType, x: number, y: number): NesBossState {
  const stats = BOSS_STATS[type];
  return {
    type,
    x,
    y,
    homeY: y,
    health: stats.health,
    maxHealth: stats.health,
    facing: -1,
  };
}