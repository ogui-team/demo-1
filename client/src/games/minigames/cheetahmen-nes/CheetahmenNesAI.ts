/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesAI.ts
 * Enemy behaviours and boss patterns. Deterministic, no THREE.
 */

import type { NesBossState, NesEnemyState, NesPlayerState } from './CheetahmenNesTypes';

const ENEMY_SPEED = 2.5;
const BOSS_SPEED = 1.5;

/** Advance every enemy one step toward the player on the X axis. */
export function updateEnemies(enemies: NesEnemyState[], player: NesPlayerState, dt: number): void {
  for (const enemy of enemies) {
    const dir = player.x - enemy.x;
    const move = dir > 0 ? 1 : dir < 0 ? -1 : 0;
    enemy.facing = move >= 0 ? 1 : -1;
    enemy.x += move * ENEMY_SPEED * dt;
  }
}

/** Advance the boss one step: it paces toward the player and bobs at home height. */
export function updateBoss(boss: NesBossState, player: NesPlayerState, dt: number): void {
  const dir = player.x - boss.x;
  const move = dir > 0 ? 1 : dir < 0 ? -1 : 0;
  boss.facing = move >= 0 ? 1 : -1;
  boss.x += move * BOSS_SPEED * dt;
  boss.y = boss.homeY;
}