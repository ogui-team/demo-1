/**
 * 2-systems/minigames/quadrants/q4/hambos-adventures/HambosAdventuresGame.ts
 * Game 47 — Hambo's Adventures. Hambo collects bananas.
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
import { PickupMagnet } from '../../../../../2-systems/gameplay/systems/pickup/PickupMagnet';

export class HambosAdventuresGame implements Minigame {
  readonly id = minigameId('q4_hambos_adventures');

  private scene: THREE.Group | null = null;
  private hambo: THREE.Object3D | null = null;
  private bananas: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private pickupMagnet: PickupMagnet | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.hambo = null;
    this.bananas = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.pickupMagnet = null;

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

    // ── Hambo: player avatar model ──
    const hamboModel = createBestAvailableInstance('model_player_avatar');
    if (hamboModel) {
      hamboModel.position.set(0, 0.6, 0);
      hamboModel.scale.setScalar(0.8);
      this.hambo = hamboModel;
      ctx.scene.add(this.hambo);
      ctx.registerTeardown(() => ctx.scene?.remove(this.hambo!));
    } else {
      const hGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
      const hMat = mat(PALETTE.neonOrange);
      this.hambo = new THREE.Mesh(hGeo, hMat);
      this.hambo.position.set(0, 0.6, 0);
      ctx.scene.add(this.hambo);
      ctx.registerTeardown(hGeo);
      ctx.registerTeardown(hMat);
    }

    // ── Bananas: tiki witchdoctor models ──
    for (let i = 0; i < 10; i++) {
      const banana = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (banana) {
        banana.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        banana.scale.setScalar(0.3);
        ctx.scene.add(banana);
        ctx.registerTeardown(() => ctx.scene?.remove(banana));
        this.bananas.push(banana);
      } else {
        const bGeo = new THREE.SphereGeometry(0.2, 8, 8);
        const bMat = glowMaterial(PALETTE.neonYellow, 1);
        const banana = new THREE.Mesh(bGeo, bMat);
        banana.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(banana);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.bananas.push(banana);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.hambo) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.hambo.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.hambo.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.hambo.position.x = Math.min(Math.max(this.hambo.position.x, -8), 8);
      this.hambo.position.z = Math.min(Math.max(this.hambo.position.z, -8), 8);
      this.hambo.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.hambo, dt, 2);
    }

    const hbox = new THREE.Box3().setFromObject(this.hambo!);
    for (let i = this.bananas.length - 1; i >= 0; i--) {
      const b = this.bananas[i];
      spin(b, dt, 2);
      b.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (hbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
        this.scene?.remove(b);
        this.bananas.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          b.position.x,
          b.position.y,
          b.position.z,
          PALETTE.neonYellow,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const nb = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (nb) {
          nb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          nb.scale.setScalar(0.3);
          ctx.scene.add(nb);
          ctx.registerTeardown(() => ctx.scene?.remove(nb));
          this.bananas.push(nb);
        } else {
          const bGeo = new THREE.SphereGeometry(0.2, 8, 8);
          const bMat = glowMaterial(PALETTE.neonYellow, 1);
          const nb = new THREE.Mesh(bGeo, bMat);
          nb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ctx.scene.add(nb);
          ctx.registerTeardown(bGeo);
          ctx.registerTeardown(bMat);
          this.bananas.push(nb);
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
    if (this.hambo) { ctx.scene?.remove(this.hambo); this.hambo = null; }
    for (const b of this.bananas) ctx.scene?.remove(b);
    this.bananas = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
