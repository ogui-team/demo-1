/**
 * 2-systems/minigames/cheetahmen/CheetahmenGame.ts
 * The Cheetahmen — flagship minigame (game 52).
 *
 * 3 playable brothers (Aries clubs, Hercules fists, Apollo crossbow), combat
 * hitboxes, procedural arena, strict resource disposal. Implements Minigame.
 *
 * Doctrine #2: all animation/combat/hitbox state advances in tick(dt).
 * Doctrine #5: velocity and projectile vectors never mutate base positions —
 * all three.js ops use fresh clones or addVectors/subVectors.
 * Doctrine #10: every geometry/material/map registered via ctx.registerTeardown
 * and disposed on teardown.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../types';
import {
  buildArena,
  buildBrother,
  buildWeapon,
  buildEnemy,
  buildProjectile,
  disposeGroup,
  type BrotherType,
  type WeaponType,
  type EnemyType,
} from './CheetahmenBuilder';
import {
  applyDamage,
  hitboxesOverlap,
  makeHitbox,
  meleeHitbox,
  projectileHitbox,
  type Combatant,
  type Hitbox,
} from './CheetahmenCombat';
import { InvulnerabilityFrames } from '@engine/2-systems/gameplay/systems/combat/InvulnerabilityFrames';

const BROTHER_TYPES: BrotherType[] = ['aries', 'hercules', 'apollo'];
const BROTHER_NAMES: Record<BrotherType, string> = {
  aries: 'Aries',
  hercules: 'Hercules',
  apollo: 'Apollo',
};
const WEAPON_FOR: Record<BrotherType, WeaponType> = {
  aries: 'clubs',
  hercules: 'fists',
  apollo: 'crossbow',
};
const MOVE_SPEED = 7;
const ATTACK_COOLDOWN = 0.5;
const PROJECTILE_SPEED = 18;
const PROJECTILE_LIFE = 1.2;
const ENEMY_SPEED = 3;
const ENEMY_SPAWN_INTERVAL = 2.0;
const CAMERA_LOOK_AT_HEIGHT = 1.4;

interface BrotherState {
  type: BrotherType;
  mesh: THREE.Group;
  weapon: THREE.Group | null;
  combatant: Combatant;
  facing: THREE.Vector3;
  attackTimer: number;
  animTime: number;
}

interface Projectile {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  life: number;
  damage: number;
  ownerId: string;
  hitbox: Hitbox;
}

interface Enemy {
  mesh: THREE.Group;
  combatant: Combatant;
  facing: THREE.Vector3;
  hitbox: Hitbox;
}

export class CheetahmenGame implements Minigame {
  readonly id = minigameId('cheetahmen');

    private _iFrames: InvulnerabilityFrames | null = null;
private scene: THREE.Group | null = null;
  private arena: THREE.Group | null = null;
  private brothers: BrotherState[] = [];
  private activeIndex = 0;
  private enemies: Enemy[] = [];
  private projectiles: Projectile[] = [];
  private spawnTimer = 0;
  private gameTime = 0;
  private keys = new Set<string>();
  private unsubs: (() => void)[] = [];
  private light: THREE.DirectionalLight | null = null;
  private ambient: THREE.AmbientLight | null = null;

  get activeBrother(): BrotherState | null {
    return this.brothers[this.activeIndex] ?? null;
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // Lights
    this.ambient = new THREE.AmbientLight(0x404040, 0.6);
    this.scene.add(this.ambient);
    ctx.registerTeardown(this.ambient);

    this.light = new THREE.DirectionalLight(0xffffff, 0.8);
    this.light.position.set(10, 15, 10);
    this.light.castShadow = true;
    this.scene.add(this.light);
    ctx.registerTeardown(this.light);

    // Arena
    this.arena = buildArena(40);
    this.scene.add(this.arena);
    registerGroupTeardown(ctx, this.arena);

    // Build 3 brothers
    let x = -6;
    for (const type of BROTHER_TYPES) {
      const mesh = buildBrother(type);
      mesh.position.set(x, 0.6, 0);
      x += 6;
      this.scene.add(mesh);
      const facing = new THREE.Vector3(0, 0, 1);
      const weapon = buildWeapon(WEAPON_FOR[type]);
      if (weapon) {
        weapon.position.set(0, 1.2, 0);
        mesh.add(weapon);
        registerGroupTeardown(ctx, weapon);
      }
      registerGroupTeardown(ctx, mesh);
      const combatant: Combatant = {
        id: `cheetahmen_${type}`,
        mesh,
        health: type === 'hercules' ? 180 : 120,
        maxHealth: type === 'hercules' ? 180 : 120,
        isEnemy: false,
        invulnerableUntil: 0,
      };
      this.brothers.push({
        type,
        mesh,
        weapon,
        combatant,
        facing,
        attackTimer: 0,
        animTime: 0,
      });
    }

    // Active brother highlighted
    this.updateActiveHighlight();

    // Input listeners
    this.unsubs.push(
      ctx.addEventListener('keydown', (event) => {
        this.keys.add(event.key);
        if (event.key === '1') this.switchBrother(ctx, 0);
        else if (event.key === '2') this.switchBrother(ctx, 1);
        else if (event.key === '3') this.switchBrother(ctx, 2);
        else if (event.key === ' ') this.attemptAttack(ctx);
      }),
    );
    this.unsubs.push(
      ctx.addEventListener('keyup', (event) => {
        this.keys.delete(event.key);
      }),
    );
  }

  private switchBrother(ctx: MinigameContext, index: number): void {
    if (index < 0 || index >= this.brothers.length) return;
    if (index === this.activeIndex) return;
    this.activeIndex = index;
    this.updateActiveHighlight();
    ctx.emit('game_started', { id: this.id });
  }

  private updateActiveHighlight(): void {
    for (let i = 0; i < this.brothers.length; i++) {
      const b = this.brothers[i];
      b.mesh.traverse((child) => {
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshLambertMaterial) {
          child.material.emissive.setHex(i === this.activeIndex ? 0x222200 : 0x000000);
        }
      });
    }
  }

  private attemptAttack(ctx: MinigameContext): void {
    const brother = this.activeBrother;
    if (!brother || brother.attackTimer > 0) return;
    brother.attackTimer = ATTACK_COOLDOWN;
    brother.animTime = 0;

    const facing = brother.facing.clone();
    const damage = brother.type === 'hercules' ? 40 : brother.type === 'aries' ? 30 : 0;

    if (brother.type === 'apollo') {
      this.spawnProjectile(ctx, brother, facing);
    } else {
      const hitbox = meleeHitbox(brother.combatant, facing, damage, brother.combatant.id);
      this.applyHitboxToEnemies(hitbox);
    }
  }

  private spawnProjectile(ctx: MinigameContext, brother: BrotherState, direction: THREE.Vector3): void {
    const start = brother.mesh.position.clone();
    start.y = 1.4;
    const mesh = buildProjectile();
    mesh.position.copy(start);
    this.scene!.add(mesh);
    ctx.registerTeardown(mesh.geometry as THREE.BufferGeometry);
    ctx.registerTeardown(mesh.material as THREE.Material);
    const velocity = direction.clone().multiplyScalar(PROJECTILE_SPEED);
    const hitbox = projectileHitbox(start, direction, 35, brother.combatant.id);
    this.projectiles.push({ mesh, velocity, life: PROJECTILE_LIFE, damage: 35, ownerId: brother.combatant.id, hitbox });
  }

  private applyHitboxToEnemies(hitbox: Hitbox): void {
    for (const enemy of this.enemies) {
      if (hitboxesOverlap(hitbox, enemy.hitbox)) {
        applyDamage(enemy.combatant, hitbox.damage, this.gameTime);
      }
    }
  }

  private updateEnemies(ctx: MinigameContext, dt: number): void {
    this.spawnTimer += dt;
    if (this.spawnTimer >= ENEMY_SPAWN_INTERVAL) {
      this.spawnTimer = 0;
      this.spawnEnemy(ctx);
    }

    const brother = this.activeBrother;
    if (!brother) return;
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      const dir = new THREE.Vector3().subVectors(brother.mesh.position, enemy.mesh.position).normalize();
      enemy.facing.copy(dir);
      enemy.mesh.position.x += dir.x * ENEMY_SPEED * dt;
      enemy.mesh.position.z += dir.z * ENEMY_SPEED * dt;
      enemy.mesh.lookAt(enemy.mesh.position.clone().add(dir));

      // Enemy hitbox
      enemy.hitbox = makeHitbox(enemy.mesh.position, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, enemy.combatant.id);

      // Touch damage to active brother
      if (brother) {
        const bBox = new THREE.Box3().setFromObject(brother.mesh);
        if (enemy.hitbox.box.intersectsBox(bBox)) {
          applyDamage(brother.combatant, 10, this.gameTime);
        }
      }

      if (enemy.combatant.health <= 0) {
        ctx.scene.remove(enemy.mesh);
        disposeGroup(enemy.mesh);
        this.enemies.splice(i, 1);
      }
    }
  }

  private spawnEnemy(ctx: MinigameContext): void {
    const type: EnemyType = Engine.random.next() < 0.15 ? 'boss' : 'dog';
    const mesh = buildEnemy(type);
    const angle = Engine.random.next() * Math.PI * 2;
    const dist = 25;
    mesh.position.set(Math.cos(angle) * dist, 0.6, Math.sin(angle) * dist);
    this.scene!.add(mesh);
    registerGroupTeardown(ctx, mesh);
    const combatant: Combatant = {
      id: `cheetahmen_enemy_${Date.now()}`,
      mesh,
      health: type === 'boss' ? 100 : 50,
      maxHealth: type === 'boss' ? 100 : 50,
      isEnemy: true,
      invulnerableUntil: 0,
    };
    const facing = new THREE.Vector3(0, 0, 1);
    const hitbox = makeHitbox(mesh.position, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, combatant.id);
    this.enemies.push({ mesh, combatant, facing, hitbox });
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      // Doctrine #5: never mutate base position with in-place add on a stored vector
      const next = p.mesh.position.clone().add(p.velocity.clone().multiplyScalar(dt));
      p.mesh.position.copy(next);

      p.hitbox = makeHitbox(next, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.35, 0.35, 0.9), p.damage, p.ownerId);

      for (const enemy of this.enemies) {
        if (hitboxesOverlap(p.hitbox, enemy.hitbox)) {
          applyDamage(enemy.combatant, p.damage, this.gameTime);
        }
      }

      p.life -= dt;
      if (p.life <= 0) {
        this.scene!.remove(p.mesh);
        (p.mesh.geometry as THREE.BufferGeometry).dispose();
        (p.mesh.material as THREE.Material).dispose();
        this.projectiles.splice(i, 1);
      }
    }
  }

  private updateAnimations(dt: number): void {
    for (const brother of this.brothers) {
      brother.animTime += dt;
      if (brother.attackTimer > 0) {
        brother.attackTimer = Math.max(0, brother.attackTimer - dt);
      }
      // Bobbing idle animation
      const bob = Math.sin(brother.animTime * 4) * 0.06;
      brother.mesh.position.y = 0.6 + bob;
      if (brother.weapon) {
        brother.weapon.position.y = 1.2 + bob;
      }
    }
  }

  tick(ctx: MinigameContext, dt: number): void {
    this.gameTime += dt;
    const brother = this.activeBrother;
    if (!brother) return;

    // Movement (Doctrine #5: use clones, never mutate base vectors in place)
    const move = new THREE.Vector3(0, 0, 0);
    if (this.keys.has('ArrowLeft') || this.keys.has('a')) move.x -= 1;
    if (this.keys.has('ArrowRight') || this.keys.has('d')) move.x += 1;
    if (this.keys.has('ArrowUp') || this.keys.has('w')) move.z -= 1;
    if (this.keys.has('ArrowDown') || this.keys.has('s')) move.z += 1;

    if (move.lengthSq() > 0) {
      move.normalize();
      const delta = move.multiplyScalar(MOVE_SPEED * dt);
      brother.mesh.position.x += delta.x;
      brother.mesh.position.z += delta.z;
      brother.facing.copy(move);
      brother.mesh.lookAt(brother.mesh.position.clone().add(move));
    }

    this.updateAnimations(dt);
    this.updateEnemies(ctx, dt);
    this.updateProjectiles(dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return 0;
  }
  teardown(ctx: MinigameContext): void {
    // Remove projectiles and dispose
    for (const p of this.projectiles) {
      this.scene?.remove(p.mesh);
      (p.mesh.geometry as THREE.BufferGeometry).dispose();
      (p.mesh.material as THREE.Material).dispose();
    }
    this.projectiles = [];

    // Remove enemies and dispose
    for (const e of this.enemies) {
      this.scene?.remove(e.mesh);
      disposeGroup(e.mesh);
    }
    this.enemies = [];

    // Remove brothers and weapons
    for (const b of this.brothers) {
      if (b.weapon) {
        b.mesh.remove(b.weapon);
        disposeGroup(b.weapon);
      }
      this.scene?.remove(b.mesh);
      disposeGroup(b.mesh);
    }
    this.brothers = [];

    // Remove arena
    if (this.arena) {
      this.scene?.remove(this.arena);
      disposeGroup(this.arena);
      this.arena = null;
    }

    // Lights
    if (this.light) {
      this.scene?.remove(this.light);
      (this.light as unknown as { dispose?: () => void }).dispose?.();
      this.light = null;
    }
    if (this.ambient) {
      this.scene?.remove(this.ambient);
      (this.ambient as unknown as { dispose?: () => void }).dispose?.();
      this.ambient = null;
    }

    // Input listeners
    for (const unsub of this.unsubs) {
      unsub();
    }
    this.unsubs = [];

    this.scene = null;
    this.keys.clear();
  }
}

/** Register every geometry and material inside a group with the teardown registry. */
function registerGroupTeardown(ctx: MinigameContext, root: THREE.Group): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      ctx.registerTeardown(child.geometry as THREE.BufferGeometry);
      ctx.registerTeardown(child.material as THREE.Material);
    }
  });
}
