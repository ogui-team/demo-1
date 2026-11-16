/**
 * 2-systems/minigames/quadrants/q3/slashers/SlashersGame.ts
 * Game 29 — Slashers. Hack enemies with a glowing sword. Move: arrows/WASD.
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
import { MeleeSweep } from '../../../../../2-systems/gameplay/systems/combat/MeleeSweep';

export class SlashersGame implements Minigame {
  readonly id = minigameId('q3_slashers');

  private scene: THREE.Group | null = null;
  private sword: THREE.Object3D | null = null;
  private enemies: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private meleeSweep: MeleeSweep | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.sword = null;
    this.enemies = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.meleeSweep = null;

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

    // ── Sword: player avatar model ──
    const swordModel = createBestAvailableInstance('model_player_avatar');
    if (swordModel) {
      swordModel.position.set(0, 0.8, 0);
      swordModel.scale.setScalar(0.8);
      this.sword = swordModel;
      ctx.scene.add(this.sword);
      ctx.registerTeardown(() => ctx.scene?.remove(this.sword!));
    } else {
      const swGeo = new THREE.BoxGeometry(0.15, 1.2, 0.15);
      const swMat = glowMaterial(PALETTE.neonCyan, 1.5);
      this.sword = new THREE.Mesh(swGeo, swMat);
      this.sword.position.set(0, 0.8, 0);
      ctx.scene.add(this.sword);
      ctx.registerTeardown(swGeo);
      ctx.registerTeardown(swMat);
    }

    this.meleeSweep = new MeleeSweep({
      arcRadians: Math.PI,
      reach: 1.5,
    });

    // ── Enemies: tiki witchdoctor models ──
    for (let i = 0; i < 10; i++) {
      const enemy = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (enemy) {
        enemy.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.6, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
        enemy.scale.setScalar(0.6);
        ctx.scene.add(enemy);
        ctx.registerTeardown(() => ctx.scene?.remove(enemy));
        this.enemies.push(enemy);
      } else {
        const eGeo = new THREE.IcosahedronGeometry(0.5, 1);
        const eMat = mat(PALETTE.neonRed);
        const enemy = new THREE.Mesh(eGeo, eMat);
        enemy.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.6, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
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

    if (this.sword) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.sword.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.sword.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.sword.position.x = Math.min(Math.max(this.sword.position.x, -7), 7);
      this.sword.position.z = Math.min(Math.max(this.sword.position.z, -7), 7);
      this.sword.position.y = 0.8 + bob(this.time, 3, 0.08);
      spin(this.sword, dt, 2);
    }

    if (this.sword) {
      const swordBox = new THREE.Box3().setFromObject(this.sword);
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const enemy = this.enemies[i];
        spin(enemy, dt, 1);
        enemy.position.x += (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * dt;
        enemy.position.z += (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * dt;
        
        // Use melee sweep for hit detection
        const sweepResult = this.meleeSweep?.test(
          this.sword.position,
          0, // facing angle
          enemy.position,
        );
        if (sweepResult?.hit) {
          this.scene?.remove(enemy);
          this.enemies.splice(i, 1);
          this.score++;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            enemy.position.x,
            enemy.position.y,
            enemy.position.z,
            PALETTE.neonRed,
            10,
          );
          this.burstEntries.push({ meshes, geo });

          const ne = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
          if (ne) {
            ne.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.6, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
            ne.scale.setScalar(0.6);
            ctx.scene.add(ne);
            ctx.registerTeardown(() => ctx.scene?.remove(ne));
            this.enemies.push(ne);
          } else {
            const eGeo = new THREE.IcosahedronGeometry(0.5, 1);
            const eMat = mat(PALETTE.neonRed);
            const ne = new THREE.Mesh(eGeo, eMat);
            ne.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 0.6, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14);
            ctx.scene.add(ne);
            ctx.registerTeardown(eGeo);
            ctx.registerTeardown(eMat);
            this.enemies.push(ne);
          }
        }
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.sword) { ctx.scene?.remove(this.sword); this.sword = null; }
    for (const enemy of this.enemies) ctx.scene?.remove(enemy);
    this.enemies = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
