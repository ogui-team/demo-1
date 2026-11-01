/**
 * 2-systems/minigames/cheetahmen/CheetahmenCombat.ts
 * Combat system: hitboxes, attack animations, damage application.
 */

import * as THREE from 'three';

export interface Hitbox {
  readonly box: THREE.Box3;
  readonly active: boolean;
  readonly damage: number;
  readonly ownerId: string;
}

export interface Combatant {
  readonly id: string;
  readonly mesh: THREE.Group;
  health: number;
  maxHealth: number;
  readonly isEnemy: boolean;
  invulnerableUntil: number;
}

const HITBOX_OFFSET = new THREE.Vector3(0, 0, 0);
const HITBOX_SIZE = new THREE.Vector3(1, 1, 1);

/** Create an axis-aligned hitbox around a mesh position with an offset. */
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
export function applyDamage(c: Combatant, amount: number, now: number): boolean {
  if (now < c.invulnerableUntil) return false;
  c.health = Math.max(0, c.health - amount);
  c.invulnerableUntil = now + 0.6;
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
  return makeHitbox(pos, offset, new THREE.Vector3(1.1, 1.0, 1.1), damage, ownerId);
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

export { HITBOX_OFFSET, HITBOX_SIZE };
