/**
 * 2-systems/minigames/quadrants/q4/ninja-assault/NinjaAssaultGame.ts
 * Game 50 — Ninja Assault. Slice approaching enemies.
 * Move: arrows/WASD. Slash: Space/pointer.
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
import { HitboxExpansion } from '../../../../../2-systems/gameplay/systems/combat/HitboxExpansion';

export class NinjaAssaultGame implements Minigame {
  readonly id = minigameId('q4_ninja_assault');

  private scene: THREE.Group | null = null;
  private ninja: THREE.Object3D | null = null;
  private enemies: THREE.Object3D[] = [];
  private slash = 0;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private hitboxExpansion: HitboxExpansion | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.ninja = null;
    this.enemies = [];
    this.slash = 0;
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.hitboxExpansion = null;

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

    // ── Ninja: player avatar model ──
    const ninjaModel = createBestAvailableInstance('model_player_avatar');
    if (ninjaModel) {
      ninjaModel.position.set(0, 0.6, 0);
      ninjaModel.scale.setScalar(0.8);
      this.ninja = ninjaModel;
      ctx.scene.add(this.ninja);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ninja!));
    } else {
      const nGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
      const nMat = mat(PALETTE.slateGray);
      this.ninja = new THREE.Mesh(nGeo, nMat);
      this.ninja.position.set(0, 0.6, 0);
      ctx.scene.add(this.ninja);
      ctx.registerTeardown(nGeo);
      ctx.registerTeardown(nMat);
    }

    this.hitboxExpansion = new HitboxExpansion({
      baseRadius: 0.5,
      maxMultiplier: 2.0,
      windowDuration: 0.4,
      ease: 1.0,
    });

    // ── Enemies: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const enemy = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (enemy) {
        enemy.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8);
        enemy.scale.setScalar(0.6);
        ctx.scene.add(enemy);
        ctx.registerTeardown(() => ctx.scene?.remove(enemy));
        this.enemies.push(enemy);
      } else {
        const eGeo = new THREE.IcosahedronGeometry(0.4, 1);
        const eMat = mat(PALETTE.neonRed);
        const enemy = new THREE.Mesh(eGeo, eMat);
        enemy.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8);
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

    if (this.ninja) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ninja.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.ninja.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.ninja.position.x = Math.min(Math.max(this.ninja.position.x, -8), 8);
      this.ninja.position.z = Math.min(Math.max(this.ninja.position.z, -8), 8);
      this.ninja.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.ninja, dt, 2);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.slash <= 0) {
      this.slash = 0.4;
      this.hitboxExpansion?.begin(this.time);
    }
    if (this.slash > 0) {
      this.slash -= dt * 4;
      const hb = this.hitboxExpansion?.getAt(this.time);
      const nbox = new THREE.Box3().setFromObject(this.ninja!);
      nbox.expandByScalar(hb ? hb.radius : 1.2);
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (nbox.intersectsBox(new THREE.Box3().setFromObject(e))) {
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
            ne.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8);
            ne.scale.setScalar(0.6);
            ctx.scene.add(ne);
            ctx.registerTeardown(() => ctx.scene?.remove(ne));
            this.enemies.push(ne);
          } else {
            const eGeo = new THREE.IcosahedronGeometry(0.4, 1);
            const eMat = mat(PALETTE.neonRed);
            const ne = new THREE.Mesh(eGeo, eMat);
            ne.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8);
            ctx.scene.add(ne);
            ctx.registerTeardown(eGeo);
            ctx.registerTeardown(eMat);
            this.enemies.push(ne);
          }
        }
      }
    }

    for (const e of this.enemies) {
      spin(e, dt, 1);
      e.position.z += 3 * dt;
      if (e.position.z > 10) e.position.z = -8;
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.ninja) { ctx.scene?.remove(this.ninja); this.ninja = null; }
    for (const e of this.enemies) ctx.scene?.remove(e);
    this.enemies = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
