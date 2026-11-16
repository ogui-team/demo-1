/**
 * 2-systems/minigames/quadrants/q1/haunted-halls/HauntedHallsGame.ts
 * Game 13 — Haunted Halls of Wentworth. Avoid ghosts, collect souls.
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
import { EnemyAISystem } from '@engine/2-systems/gameplay/systems/ai/EnemyAI';

export class HauntedHallsGame implements Minigame {
  readonly id = minigameId('q1_haunted_halls');

    private _ai: EnemyAISystem | null = null;
private scene: THREE.Group | null = null;
  private player: THREE.Object3D | null = null;
  private ghosts: THREE.Object3D[] = [];
  private souls: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this._ai = null;
    this.player = null;
    this.ghosts = [];
    this.souls = [];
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

    // ── Player: player avatar model ──
    const playerModel = createBestAvailableInstance('model_player_avatar');
    if (playerModel) {
      playerModel.position.set(0, 0.8, 0);
      this.player = playerModel;
      ctx.scene.add(this.player);
      ctx.registerTeardown(() => ctx.scene?.remove(this.player!));
    } else {
      const pGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
      const pMat = mat(PALETTE.silver);
      this.player = new THREE.Mesh(pGeo, pMat);
      this.player.position.set(0, 0.8, 0);
      ctx.scene.add(this.player);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    // ── Ghosts: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const ghost = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (ghost) {
        ghost.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ghost.scale.setScalar(0.6);
        ctx.scene.add(ghost);
        ctx.registerTeardown(() => ctx.scene?.remove(ghost));
        this.ghosts.push(ghost);
      } else {
        const gGeo = new THREE.SphereGeometry(0.4, 10, 10);
        const gMat = glowMaterial(PALETTE.neonGreen, 1);
        const ghost = new THREE.Mesh(gGeo, gMat);
        ghost.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(ghost);
        ctx.registerTeardown(gGeo);
        ctx.registerTeardown(gMat);
        this.ghosts.push(ghost);
      }
    }

    // ── Souls: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const soul = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (soul) {
        soul.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        soul.scale.setScalar(0.3);
        ctx.scene.add(soul);
        ctx.registerTeardown(() => ctx.scene?.remove(soul));
        this.souls.push(soul);
      } else {
        const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
        const sMat = glowMaterial(PALETTE.neonYellow, 1);
        const soul = new THREE.Mesh(sGeo, sMat);
        soul.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(soul);
        ctx.registerTeardown(sGeo);
        ctx.registerTeardown(sMat);
        this.souls.push(soul);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -9), 9);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -9), 9);
      this.player.position.y = 0.8 + bob(this.time, 2, 0.08);
    }

    const pbox = new THREE.Box3().setFromObject(this.player!);
    for (const g of this.ghosts) {
      spin(g, dt, 0.7);
      g.position.x += Math.sin(this.time + g.position.z) * dt * 0.6;
      g.position.z += Math.cos(this.time + g.position.x) * dt * 0.6;
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(g))) {
        this.score = Math.max(0, this.score - 1);
        g.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          g.position.x,
          g.position.y,
          g.position.z,
          PALETTE.neonGreen,
          6,
        );
        this.burstEntries.push({ meshes, geo });
      }
    }
    for (let i = this.souls.length - 1; i >= 0; i--) {
      const s = this.souls[i];
      spin(s, dt, 1.5);
      s.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(s))) {
        this.scene?.remove(s);
        this.souls.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          s.position.x,
          s.position.y,
          s.position.z,
          PALETTE.neonYellow,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const ns = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (ns) {
          ns.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ns.scale.setScalar(0.3);
          ctx.scene.add(ns);
          ctx.registerTeardown(() => ctx.scene?.remove(ns));
          this.souls.push(ns);
        } else {
          const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
          const sMat = glowMaterial(PALETTE.neonYellow, 1);
          const ns = new THREE.Mesh(sGeo, sMat);
          ns.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ctx.scene.add(ns);
          ctx.registerTeardown(sGeo);
          ctx.registerTeardown(sMat);
          this.souls.push(ns);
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
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const g of this.ghosts) ctx.scene?.remove(g);
    this.ghosts = [];
    for (const s of this.souls) ctx.scene?.remove(s);
    this.souls = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
