/**
 * client/src/games/minigames/cheetahmen/CheetahmenCombat.ts
 * Combat system: hitboxes, attack animations, damage application.
 */

import * as THREE from 'three';
import type { Combatant, Hitbox, EnemyAttack, StageClear } from './CheetahmenTypes';

export const INVULNERABILITY_DURATION = 0.6;

/** Create an axis-aligned hitbox centered at position+offset. */
export function makeHitbox(
  position: THREE.Vector3,
  offset: THREE.Vector3,
  size: THREE.Vector3,
  damage: number,
  ownerId: string,
): Hitbox {
  const center = position.clone().add(offset);
  const half = size.clone().multiplyScalar(0.5);
  const box = new THREE.Box3(center.clone().sub(half), center.clone().add(half));
  return { box, active: true, damage, ownerId };
}

/** Test two hitboxes for overlap. */
export function hitboxesOverlap(a: Hitbox, b: Hitbox): boolean {
  return a.box.intersectsBox(b.box);
}

/** Apply damage to a combatant if not invulnerable. Returns true if damage applied. */
export function applyDamage(combatant: Combatant, amount: number, now: number): boolean {
  if (combatant.health <= 0) return false;
  if (now < combatant.invulnerableUntil) return false;
  combatant.health = Math.max(0, combatant.health - amount);
  combatant.invulnerableUntil = now + INVULNERABILITY_DURATION;
  return true;
}

/** Build a melee hitbox in front of a combatant facing direction. */
export function meleeHitbox(
  combatant: Combatant,
  facing: THREE.Vector3,
  damage: number,
  ownerId: string,
): Hitbox {
  const pos = combatant.mesh.position.clone();
  const offset = facing.clone().multiplyScalar(0.9);
  offset.y = 0.8;
  return makeHitbox(pos, offset, new THREE.Vector3(1.4, 1.2, 1.4), damage, ownerId);
}

/** Build a ranged projectile hitbox (thin forward box). */
export function projectileHitbox(
  position: THREE.Vector3,
  direction: THREE.Vector3,
  damage: number,
  ownerId: string,
): Hitbox {
  const offset = direction.clone().multiplyScalar(0.3);
  offset.y = 0.7;
  return makeHitbox(position, offset, new THREE.Vector3(0.35, 0.35, 0.9), damage, ownerId);
}

/** Build an enemy melee hitbox in front of the enemy facing direction. */
export function enemyMeleeHitbox(
  enemy: Combatant,
  facing: THREE.Vector3,
  damage: number,
  ownerId: string,
): Hitbox {
  const pos = enemy.mesh.position.clone();
  const offset = facing.clone().multiplyScalar(1.0);
  offset.y = 0.7;
  return makeHitbox(pos, offset, new THREE.Vector3(1.6, 1.2, 1.6), damage, ownerId);
}

/** Apply knockback to a target along the given direction. */
export function applyKnockback(
  target: { mesh: THREE.Group; velY: number; grounded: boolean },
  direction: THREE.Vector3,
  force: number,
): void {
  target.mesh.position.x += direction.x * force;
  target.mesh.position.z += direction.z * force;
  target.velY = force * 0.8;
  target.grounded = false;
}

/** Start an enemy attack telegraph. */
export function startEnemyAttack(
  damage: number,
  knockback = 2,
  telegraphDuration = 0.4,
  activeDuration = 0.2,
): EnemyAttack {
  return {
    telegraphing: true,
    telegraphTime: telegraphDuration,
    active: false,
    activeTime: activeDuration,
    damage,
    knockback,
  };
}

/** Update an enemy attack state each frame. Returns true while the attack is active. */
export function updateEnemyAttack(attack: EnemyAttack, dt: number): boolean {
  if (attack.telegraphing) {
    attack.telegraphTime -= dt;
    if (attack.telegraphTime <= 0) {
      attack.telegraphing = false;
      attack.active = true;
    }
    return false;
  }
  if (attack.active) {
    attack.activeTime -= dt;
    return attack.activeTime > 0;
  }
  return false;
}

/** Test whether a combatant has reached a goal position (platformer stages). */
export function reachedGoal(
  position: THREE.Vector3,
  goal: THREE.Vector3,
  tolerance = 0.8,
): boolean {
  return position.distanceTo(goal) <= tolerance;
}

/** Test whether all enemies are defeated (beat-em-up stages). */
export function allEnemiesDefeated(enemies: Combatant[]): boolean {
  return enemies.length > 0 && enemies.every((e) => e.health <= 0);
}

/** Test whether the boss is defeated. */
export function bossDefeated(boss: Combatant | null): boolean {
  return boss !== null && boss.health <= 0;
}
