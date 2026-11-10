/**
 * 2-systems/minigames/cheetahmen/CheetahmenGame.ts
 * The Cheetahmen — flagship minigame (game 52).
 *
 * 3 playable brothers (Aries clubs, Hercules fists, Apollo crossbow), combat
 * hitboxes, procedural arena, strict resource disposal. Implements Minigame.
 *
 * ENGINE FEATURE: `iframe-invulnerability` — post-hit invulnerability is driven
 * by the engine's InvulnerabilityFrames combat rule, not a private timer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../types';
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
const MAX_ENEMIES = 12;
const IFRAME_DURATION = 0.6;

interface BrotherState {
  type: BrotherType;
  mesh: THREE.Group;
  weapon: THREE.Group | null;
  combatant: Combatant;
  facing: THREE.Vector3;
  attackTimer: number;
  animTime: number;
  iFrames: InvulnerabilityFrames;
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

  private scene: THREE.Group | null = null;
  private arena: THREE.Group | null = null;
  private brothers: BrotherState[] = [];
  private activeIndex = 0;
  private enemies: Enemy[] = [];
  private projectiles: Projectile[] = [];
  private spawnTimer = 0;
  private gameTime = 0;
  private score = 0;
  private kills = 0;
  private gameOver = false;
  private keys = new Set<string>();
  private unsubs: (() => void)[] = [];
  private light: THREE.DirectionalLight | null = null;
  private ambient: THREE.AmbientLight | null = null;

  get activeBrother(): BrotherState | null {
    return this.brothers[this.activeIndex] ?? null;
  }

  get isGameOver(): boolean {
    return this.gameOver;
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.score = 0;
    this.kills = 0;
    this.gameOver = false;
    this.gameTime = 0;
    this.spawnTimer = 0;

    this.ambient = new THREE.AmbientLight(0x404040, 0.6);
    this.scene.add(this.ambient);
    ctx.registerTeardown(this.ambient);

    this.light = new THREE.DirectionalLight(0xffffff, 0.8);
    this.light.position.set(10, 15, 10);
    this.scene.add(this.light);
    ctx.registerTeardown(this.light);

    this.arena = buildArena(40);
    this.scene.add(this.arena);
    registerGroupTeardown(ctx, this.arena);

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
        iFrames: new InvulnerabilityFrames({ duration: IFRAME_DURATION }),
      });
    }

    this.updateActiveHighlight();

    this.unsubs.push(
      ctx.addEventListener('keydown', (event) => {
        this.keys.add(event.key);
        this.keys.add(event.code);
        if (event.key === '1') this.switchBrother(ctx, 0);
        else if (event.key === '2') this.switchBrother(ctx, 1);
        else if (event.key === '3') this.switchBrother(ctx, 2);
        else if (event.key === ' ' || event.code === 'Space') this.attemptAttack(ctx);
      }),
    );
    this.unsubs.push(
      ctx.addEventListener('keyup', (event) => {
        this.keys.delete(event.key);
        this.keys.delete(event.code);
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
    if (this.gameOver) return;
    const brother = this.activeBrother;
    if (!brother || brother.attackTimer > 0) return;
    brother.attackTimer = ATTACK_COOLDOWN;
    brother.animTime = 0;

    const facing = brother.facing.clone();
    const damage = brother.type === 'hercules' ? 40 : brother.type === 'aries' ? 30 : 35;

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
      if (enemy.combatant.health <= 0) continue;
      if (hitboxesOverlap(hitbox, enemy.hitbox)) {
        applyDamage(enemy.combatant, hitbox.damage, this.gameTime);
      }
    }
  }

  private updateEnemies(ctx: MinigameContext, dt: number): void {
    this.spawnTimer += dt;
    if (!this.gameOver && this.spawnTimer >= ENEMY_SPAWN_INTERVAL && this.enemies.length < MAX_ENEMIES) {
      this.spawnTimer = 0;
      this.spawnEnemy(ctx);
    }

    const brother = this.activeBrother;
    if (!brother) return;

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (enemy.combatant.health > 0) {
        const dir = new THREE.Vector3().subVectors(brother.mesh.position, enemy.mesh.position);
        if (dir.lengthSq() > 0.0001) dir.normalize();
        enemy.facing.copy(dir);
        enemy.mesh.position.x += dir.x * ENEMY_SPEED * dt;
        enemy.mesh.position.z += dir.z * ENEMY_SPEED * dt;
        enemy.mesh.lookAt(enemy.mesh.position.clone().add(dir.lengthSq() > 0 ? dir : new THREE.Vector3(0, 0, 1)));
      }

      enemy.hitbox = makeHitbox(enemy.mesh.position, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, enemy.combatant.id);

      // Touch damage to active brother (engine iframe rule gates repeated hits)
      if (!this.gameOver && enemy.combatant.health > 0) {
        const bBox = new THREE.Box3().setFromObject(brother.mesh);
        if (enemy.hitbox.box.intersectsBox(bBox) && !brother.iFrames.isInvulnerable()) {
          applyDamage(brother.combatant, 10, this.gameTime);
          brother.iFrames.trigger();
          if (brother.combatant.health <= 0) {
            this.gameOver = true;
          }
        }
      }

      if (enemy.combatant.health <= 0) {
        this.kills++;
        this.score += 100;
        this.scene?.remove(enemy.mesh);
        disposeGroup(enemy.mesh);
        this.enemies.splice(i, 1);
      }
    }
  }

  private random(): number {
    const e = (globalThis as { Engine?: { random?: { next?: () => number } } }).Engine;
    return e?.random?.next ? e.random.next() : Math.random();
  }

  private spawnEnemy(ctx: MinigameContext): void {
    const type: EnemyType = this.random() < 0.15 ? 'boss' : 'dog';
    const mesh = buildEnemy(type);
    const angle = this.random() * Math.PI * 2;
    const dist = 25;
    mesh.position.set(Math.cos(angle) * dist, 0.6, Math.sin(angle) * dist);
    this.scene!.add(mesh);
    registerGroupTeardown(ctx, mesh);
    const combatant: Combatant = {
      id: `cheetahmen_enemy_${this.kills + this.enemies.length}_${Math.floor(this.gameTime * 1000)}`,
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

  private updateProjectiles(_ctx: MinigameContext, dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      const next = p.mesh.position.clone().add(p.velocity.clone().multiplyScalar(dt));
      p.mesh.position.copy(next);

      p.hitbox = makeHitbox(next, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.35, 0.35, 0.9), p.damage, p.ownerId);

      let hit = false;
      for (const enemy of this.enemies) {
        if (enemy.combatant.health <= 0) continue;
        if (hitboxesOverlap(p.hitbox, enemy.hitbox)) {
          applyDamage(enemy.combatant, p.damage, this.gameTime);
          hit = true;
          break;
        }
      }

      p.life -= dt;
      if (hit || p.life <= 0) {
        this.scene?.remove(p.mesh);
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
      brother.iFrames.step(dt);
      const bob = Math.sin(brother.animTime * 4) * 0.06;
      brother.mesh.position.y = 0.6 + bob;
      if (brother.weapon) {
        brother.weapon.position.y = 1.2 + bob;
      }
      // Visual flash while invulnerable
      if (brother.iFrames.isInvulnerable()) {
        brother.mesh.visible = Math.floor(this.gameTime * 20) % 2 === 0;
      } else {
        brother.mesh.visible = true;
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    if (!this.scene) return;
    this.gameTime += dt;
    const brother = this.activeBrother;
    if (!brother) return;

    // Prefer harness input snapshot, fall back to internal key listeners
    const keys = input?.keys ?? this.keys;
    const move = new THREE.Vector3(0, 0, 0);
    if (keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a')) move.x -= 1;
    if (keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d')) move.x += 1;
    if (keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w')) move.z -= 1;
    if (keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s')) move.z += 1;

    if (!this.gameOver && move.lengthSq() > 0) {
      move.normalize();
      const delta = move.multiplyScalar(MOVE_SPEED * dt);
      brother.mesh.position.x += delta.x;
      brother.mesh.position.z += delta.z;
      brother.mesh.position.x = Math.max(-18, Math.min(18, brother.mesh.position.x));
      brother.mesh.position.z = Math.max(-18, Math.min(18, brother.mesh.position.z));
      brother.facing.copy(move);
      brother.mesh.lookAt(brother.mesh.position.clone().add(move));
    }

    // Pointer/space attack via input snapshot (edge-like by cooldown)
    if (!this.gameOver && (input?.pointerDown || keys.has('Space') || keys.has(' '))) {
      this.attemptAttack(ctx);
    }

    // Brother switching via harness input keys (1/2/3)
    if (keys.has('Digit1') || keys.has('1')) this.switchBrother(ctx, 0);
    else if (keys.has('Digit2') || keys.has('2')) this.switchBrother(ctx, 1);
    else if (keys.has('Digit3') || keys.has('3')) this.switchBrother(ctx, 2);

    this.updateAnimations(dt);
    this.updateEnemies(ctx, dt);
    this.updateProjectiles(ctx, dt);

    // Survival score trickle
    if (!this.gameOver) this.score += dt * 2;
  }

  /** Score earned in the current session. */
  getScore(): number {
    return Math.floor(this.score);
  }

  teardown(_ctx: MinigameContext): void {
    for (const p of this.projectiles) {
      this.scene?.remove(p.mesh);
      (p.mesh.geometry as THREE.BufferGeometry).dispose();
      (p.mesh.material as THREE.Material).dispose();
    }
    this.projectiles = [];

    for (const e of this.enemies) {
      this.scene?.remove(e.mesh);
      disposeGroup(e.mesh);
    }
    this.enemies = [];

    for (const b of this.brothers) {
      if (b.weapon) {
        b.mesh.remove(b.weapon);
        disposeGroup(b.weapon);
      }
      this.scene?.remove(b.mesh);
      disposeGroup(b.mesh);
    }
    this.brothers = [];

    if (this.arena) {
      this.scene?.remove(this.arena);
      disposeGroup(this.arena);
      this.arena = null;
    }

    if (this.light) {
      this.scene?.remove(this.light);
      this.light = null;
    }
    if (this.ambient) {
      this.scene?.remove(this.ambient);
      this.ambient = null;
    }

    for (const unsub of this.unsubs) {
      unsub();
    }
    this.unsubs = [];

    for (const b of this.brothers) b.iFrames.reset();
    this.scene = null;
    this.keys.clear();
    this.gameOver = false;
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
