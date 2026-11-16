/**
 * 2-systems/minigames/quadrants/q3/lollipops/LollipopsGame.ts
 * Game 33 — Lollipops. Collect lollipops, avoid broccoli.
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
import { RiskRewardScore } from '../../../../../2-systems/gameplay/systems/score/RiskRewardScore';

export class LollipopsGame implements Minigame {
  readonly id = minigameId('q3_lollipops');

  private scene: THREE.Group | null = null;
  private kid: THREE.Object3D | null = null;
  private lollipops: THREE.Object3D[] = [];
  private broccoli: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private riskRewardScore: RiskRewardScore | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.kid = null;
    this.lollipops = [];
    this.broccoli = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.riskRewardScore = null;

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

    // ── Kid: player avatar model ──
    const kidModel = createBestAvailableInstance('model_player_avatar');
    if (kidModel) {
      kidModel.position.set(0, 0.6, 0);
      kidModel.scale.setScalar(0.7);
      this.kid = kidModel;
      ctx.scene.add(this.kid);
      ctx.registerTeardown(() => ctx.scene?.remove(this.kid!));
    } else {
      const kGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
      const kMat = mat(PALETTE.neonYellow);
      this.kid = new THREE.Mesh(kGeo, kMat);
      this.kid.position.set(0, 0.6, 0);
      ctx.scene.add(this.kid);
      ctx.registerTeardown(kGeo);
      ctx.registerTeardown(kMat);
    }

    this.riskRewardScore = new RiskRewardScore({
      startScore: 0,
      floor: 0,
      rewardMultiplier: 1,
      penaltyMultiplier: 1,
    });

    // ── Lollipops: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const lollipop = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (lollipop) {
        lollipop.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.5, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        lollipop.scale.setScalar(0.4);
        ctx.scene.add(lollipop);
        ctx.registerTeardown(() => ctx.scene?.remove(lollipop));
        this.lollipops.push(lollipop);
      } else {
        const lGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.6, 8);
        const lMat = glowMaterial(PALETTE.neonPink, 1);
        const lollipop = new THREE.Mesh(lGeo, lMat);
        lollipop.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.5, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        ctx.scene.add(lollipop);
        ctx.registerTeardown(lGeo);
        ctx.registerTeardown(lMat);
        this.lollipops.push(lollipop);
      }
    }
    // ── Broccoli: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const broc = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (broc) {
        broc.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.5, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        broc.scale.setScalar(0.5);
        ctx.scene.add(broc);
        ctx.registerTeardown(() => ctx.scene?.remove(broc));
        this.broccoli.push(broc);
      } else {
        const bGeo = new THREE.ConeGeometry(0.4, 0.8, 4);
        const bMat = mat(PALETTE.neonGreen);
        const broc = new THREE.Mesh(bGeo, bMat);
        broc.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.5, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        ctx.scene.add(broc);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.broccoli.push(broc);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.kid) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.kid.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.kid.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.kid.position.x = Math.min(Math.max(this.kid.position.x, -7), 7);
      this.kid.position.z = Math.min(Math.max(this.kid.position.z, -7), 7);
      this.kid.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.kid, dt, 1.5);
    }

    if (this.kid) {
      const kbox = new THREE.Box3().setFromObject(this.kid);
      for (let i = this.lollipops.length - 1; i >= 0; i--) {
        const l = this.lollipops[i];
        spin(l, dt, 1.5);
        if (kbox.intersectsBox(new THREE.Box3().setFromObject(l))) {
          this.scene?.remove(l);
          this.lollipops.splice(i, 1);
          this.riskRewardScore?.reward(2);
          this.score = this.riskRewardScore?.getScore() ?? 0;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            l.position.x,
            l.position.y,
            l.position.z,
            PALETTE.neonPink,
            8,
          );
          this.burstEntries.push({ meshes, geo });

          const nl = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
          if (nl) {
            nl.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.5, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
            nl.scale.setScalar(0.4);
            ctx.scene.add(nl);
            ctx.registerTeardown(() => ctx.scene?.remove(nl));
            this.lollipops.push(nl);
          } else {
            const lGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.6, 8);
            const lMat = glowMaterial(PALETTE.neonPink, 1);
            const nl = new THREE.Mesh(lGeo, lMat);
            nl.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.5, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
            ctx.scene.add(nl);
            ctx.registerTeardown(lGeo);
            ctx.registerTeardown(lMat);
            this.lollipops.push(nl);
          }
        }
      }
      for (const b of this.broccoli) {
        spin(b, dt, 0.8);
        if (kbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
          this.riskRewardScore?.penalty(1);
          this.score = this.riskRewardScore?.getScore() ?? Math.max(0, this.score - 1);
          b.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.5, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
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
    if (this.kid) { ctx.scene?.remove(this.kid); this.kid = null; }
    for (const l of this.lollipops) ctx.scene?.remove(l);
    for (const b of this.broccoli) ctx.scene?.remove(b);
    this.lollipops = [];
    this.broccoli = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
