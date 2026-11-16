/**
 * 2-systems/minigames/quadrants/q3/sombreros/SombrerosGame.ts
 * Game 35 — Sombreros. Catch sombreros on your head.
 * Move: arrows/WASD.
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
import { CatchWindow } from '../../../../../2-systems/gameplay/systems/timing/CatchWindow';

export class SombrerosGame implements Minigame {
  readonly id = minigameId('q3_sombreros');

  private scene: THREE.Group | null = null;
  private dude: THREE.Object3D | null = null;
  private hats: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private catchWindow: CatchWindow | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.dude = null;
    this.hats = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.catchWindow = null;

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

    // ── Dude: player avatar model ──
    const dudeModel = createBestAvailableInstance('model_player_avatar');
    if (dudeModel) {
      dudeModel.position.set(0, 0.6, 0);
      dudeModel.scale.setScalar(0.8);
      this.dude = dudeModel;
      ctx.scene.add(this.dude);
      ctx.registerTeardown(() => ctx.scene?.remove(this.dude!));
    } else {
      const dGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
      const dMat = mat(PALETTE.silver);
      this.dude = new THREE.Mesh(dGeo, dMat);
      this.dude.position.set(0, 0.6, 0);
      ctx.scene.add(this.dude);
      ctx.registerTeardown(dGeo);
      ctx.registerTeardown(dMat);
    }

    this.catchWindow = new CatchWindow({
      windowHalfWidth: 0.15,
    });

    // ── Hats: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const hat = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (hat) {
        hat.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 6, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        hat.scale.setScalar(0.4);
        ctx.scene.add(hat);
        ctx.registerTeardown(() => ctx.scene?.remove(hat));
        this.hats.push(hat);
      } else {
        const hGeo = new THREE.ConeGeometry(0.5, 0.4, 8);
        const hMat = mat(PALETTE.neonRed);
        const hat = new THREE.Mesh(hGeo, hMat);
        hat.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 6, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        ctx.scene.add(hat);
        ctx.registerTeardown(hGeo);
        ctx.registerTeardown(hMat);
        this.hats.push(hat);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.dude) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.dude.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.dude.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.dude.position.x = Math.min(Math.max(this.dude.position.x, -7), 7);
      this.dude.position.z = Math.min(Math.max(this.dude.position.z, -7), 7);
      this.dude.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.dude, dt, 1);
    }

    if (this.dude) {
      const dbox = new THREE.Box3().setFromObject(this.dude);
      for (let i = this.hats.length - 1; i >= 0; i--) {
        const h = this.hats[i];
        h.position.y -= 3 * dt;
        spin(h, dt, 2);
        if (h.position.y < 0.4) {
          h.position.y = 6;
          h.position.x = -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14;
        }
        if (dbox.intersectsBox(new THREE.Box3().setFromObject(h))) {
          this.scene?.remove(h);
          this.hats.splice(i, 1);
          this.score++;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            h.position.x,
            h.position.y,
            h.position.z,
            PALETTE.neonRed,
            8,
          );
          this.burstEntries.push({ meshes, geo });

          const nh = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
          if (nh) {
            nh.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 6, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
            nh.scale.setScalar(0.4);
            ctx.scene.add(nh);
            ctx.registerTeardown(() => ctx.scene?.remove(nh));
            this.hats.push(nh);
          } else {
            const hGeo = new THREE.ConeGeometry(0.5, 0.4, 8);
            const hMat = mat(PALETTE.neonRed);
            const nh = new THREE.Mesh(hGeo, hMat);
            nh.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 6, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
            ctx.scene.add(nh);
            ctx.registerTeardown(hGeo);
            ctx.registerTeardown(hMat);
            this.hats.push(nh);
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
    if (this.dude) { ctx.scene?.remove(this.dude); this.dude = null; }
    for (const h of this.hats) ctx.scene?.remove(h);
    this.hats = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
