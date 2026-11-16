/**
 * 2-systems/minigames/quadrants/q3/shooting-gallery/ShootingGalleryGame.ts
 * Game 32 — Shooting Gallery. Shoot targets as they pop up.
 * Aim: arrows/WASD. Shoot: Space/pointer.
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
import { GroundCursorDecal } from '@engine/2-systems/render/GroundCursorDecal';

export class ShootingGalleryGame implements Minigame {
  readonly id = minigameId('q3_shooting_gallery');

    private _groundCursor: GroundCursorDecal | null = null;
private scene: THREE.Group | null = null;
  private aim: THREE.Object3D | null = null;
  private targets: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this._groundCursor = null;
    this.aim = null;
    this.targets = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];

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

    // ── Aim: player avatar model ──
    const aimModel = createBestAvailableInstance('model_player_avatar');
    if (aimModel) {
      aimModel.position.set(0, 1, 0);
      aimModel.scale.setScalar(0.6);
      this.aim = aimModel;
      ctx.scene.add(this.aim);
      ctx.registerTeardown(() => ctx.scene?.remove(this.aim!));
    } else {
      const aGeo = new THREE.ConeGeometry(0.15, 0.5, 4);
      const aMat = mat(PALETTE.neonCyan);
      this.aim = new THREE.Mesh(aGeo, aMat);
      this.aim.position.set(0, 1, 0);
      ctx.scene.add(this.aim);
      ctx.registerTeardown(aGeo);
      ctx.registerTeardown(aMat);
      }

      // ── Targets: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const target = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (target) {
        target.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 1, -4 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 8);
        target.scale.setScalar(0.5);
        ctx.scene.add(target);
        ctx.registerTeardown(() => ctx.scene?.remove(target));
        this.targets.push(target);
      } else {
        const tGeo = new THREE.SphereGeometry(0.35, 10, 10);
        const tMat = glowMaterial(PALETTE.neonRed, 1);
        const target = new THREE.Mesh(tGeo, tMat);
        target.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 1, -4 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 8);
        ctx.scene.add(target);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.targets.push(target);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.aim) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.aim.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.aim.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.aim.position.x = Math.min(Math.max(this.aim.position.x, -7), 7);
      this.aim.position.z = Math.min(Math.max(this.aim.position.z, -7), 7);
      this.aim.position.y = 1 + bob(this.time, 3, 0.08);
      spin(this.aim, dt, 2);
    }

    if (this.aim) {
      const abox = new THREE.Box3().setFromObject(this.aim);
      for (let i = this.targets.length - 1; i >= 0; i--) {
        const t = this.targets[i];
        spin(t, dt, 1.5);
        t.position.y = 1 + Math.sin(this.time + i) * 0.15;
        if ((keys.has('Space') || input?.pointerDown === true) && abox.intersectsBox(new THREE.Box3().setFromObject(t))) {
          this.scene?.remove(t);
          this.targets.splice(i, 1);
          this.score++;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            t.position.x,
            t.position.y,
            t.position.z,
            PALETTE.neonRed,
            10,
          );
          this.burstEntries.push({ meshes, geo });

          const nt = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
          if (nt) {
            nt.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 1, -4 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 8);
            nt.scale.setScalar(0.5);
            ctx.scene.add(nt);
            ctx.registerTeardown(() => ctx.scene?.remove(nt));
            this.targets.push(nt);
          } else {
            const tGeo = new THREE.SphereGeometry(0.35, 10, 10);
            const tMat = glowMaterial(PALETTE.neonRed, 1);
            const nt = new THREE.Mesh(tGeo, tMat);
            nt.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 1, -4 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 8);
            ctx.scene.add(nt);
            ctx.registerTeardown(tGeo);
            ctx.registerTeardown(tMat);
            this.targets.push(nt);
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
    if (this.aim) { ctx.scene?.remove(this.aim); this.aim = null; }
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
