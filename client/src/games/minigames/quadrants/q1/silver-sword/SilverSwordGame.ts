/**
 * 2-systems/minigames/quadrants/q1/silver-sword/SilverSwordGame.ts
 * Game 06 — Silver Sword. Slash enemies with your sword. Click/Space to swing.
 * Move: arrows/WASD. Swing: Space/pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { HitstopStorage } from '@engine/1-kernel/core/kernel/HitstopStorage';

export class SilverSwordGame implements Minigame {
  readonly id = minigameId('q1_silver_sword');

  private scene: THREE.Group | null = null;
  private hero: THREE.Object3D | null = null;
  private sword: THREE.Mesh | null = null;
  private enemies: THREE.Object3D[] = [];
  private swing = 0;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private hitstopStorage: HitstopStorage | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: trees around the arena ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Rocks ──
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28, 0.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28);
        rock.scale.setScalar(0.5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // ── Hero: player avatar model ──
    const heroModel = createBestAvailableInstance('model_player_avatar');
    if (heroModel) {
      heroModel.position.set(0, 0.8, 0);
      this.hero = heroModel;
      ctx.scene.add(this.hero);
      ctx.registerTeardown(() => ctx.scene?.remove(this.hero!));
    } else {
      const hGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
      const hMat = mat(PALETTE.silver);
      this.hero = new THREE.Mesh(hGeo, hMat);
      this.hero.position.set(0, 0.8, 0);
      ctx.scene.add(this.hero);
      ctx.registerTeardown(hGeo);
      ctx.registerTeardown(hMat);
    }

    // ── Sword ──
    const sGeo = new THREE.BoxGeometry(0.1, 1.2, 0.1);
    const sMat = glowMaterial(PALETTE.neonCyan, 1);
    this.sword = new THREE.Mesh(sGeo, sMat);
    this.sword.position.set(0.5, 0.8, 0);
    ctx.scene.add(this.sword);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    // ── Enemies: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const enemy = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (enemy) {
        enemy.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        enemy.scale.setScalar(0.6);
        ctx.scene.add(enemy);
        ctx.registerTeardown(() => ctx.scene?.remove(enemy));
        this.enemies.push(enemy);
      } else {
        const eGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
        const eMat = mat(PALETTE.neonRed);
        const enemy = new THREE.Mesh(eGeo, eMat);
        enemy.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(enemy);
        ctx.registerTeardown(eGeo);
        ctx.registerTeardown(eMat);
        this.enemies.push(enemy);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.hero) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.hero.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.hero.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.hero.position.x = Math.min(Math.max(this.hero.position.x, -9), 9);
      this.hero.position.z = Math.min(Math.max(this.hero.position.z, -9), 9);
      this.hero.position.y = 0.8 + bob(this.time, 2, 0.08);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.swing <= 0) {
      this.swing = 0.5;
    }
    if (this.swing > 0) {
      this.swing -= dt * 4;
      if (this.sword && this.hero) {
        this.sword.position.copy(this.hero.position);
        this.sword.position.x += 0.6;
        this.sword.rotation.z = Math.sin(this.swing * 10) * 1.5;
        const sbox = new THREE.Box3().setFromObject(this.sword);
        for (let i = this.enemies.length - 1; i >= 0; i--) {
          const e = this.enemies[i];
          if (sbox.intersectsBox(new THREE.Box3().setFromObject(e))) {
            this.scene?.remove(e);
            this.enemies.splice(i, 1);
            this.score++;
            // Hit feedback: particle burst
            const { meshes, geo } = spawnBurst(
              ctx.scene,
              e.position.x,
              e.position.y,
              e.position.z,
              PALETTE.neonRed,
              10,
            );
            this.burstEntries.push({ meshes, geo });

            const ne = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
            if (ne) {
              ne.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
              ne.scale.setScalar(0.6);
              ctx.scene.add(ne);
              ctx.registerTeardown(() => ctx.scene?.remove(ne));
              this.enemies.push(ne);
            } else {
              const eGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
              const eMat = mat(PALETTE.neonRed);
              const ne = new THREE.Mesh(eGeo, eMat);
              ne.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
              ctx.scene.add(ne);
              ctx.registerTeardown(eGeo);
              ctx.registerTeardown(eMat);
              this.enemies.push(ne);
            }
          }
        }
      }
    } else if (this.sword && this.hero) {
      this.sword.position.copy(this.hero.position);
      this.sword.position.x += 0.6;
      this.sword.rotation.z = 0;
    }

    for (const e of this.enemies) {
      spin(e, dt, 1);
      e.position.x += Math.sin(this.time + e.position.z) * dt * 0.5;
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.hero) { ctx.scene?.remove(this.hero); this.hero = null; }
    if (this.sword) { ctx.scene?.remove(this.sword); this.sword = null; }
    for (const e of this.enemies) ctx.scene?.remove(e);
    this.enemies = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
