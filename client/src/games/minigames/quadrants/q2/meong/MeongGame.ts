/**
 * 2-systems/minigames/quadrants/q2/meong/MeongGame.ts
 * Game 19 — Meong. Eat dots, grow longer. Move: arrows/WASD.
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
import { GridChain } from '../../../../../2-systems/gameplay/systems/grid/GridChain';

export class MeongGame implements Minigame {
  readonly id = minigameId('q2_meong');

  private scene: THREE.Group | null = null;
  private head: THREE.Object3D | null = null;
  private body: THREE.Object3D[] = [];
  private food: THREE.Object3D | null = null;
  private dirX = 0;
  private dirZ = 1;
  private moveTimer = 0;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private gridChain: GridChain | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.head = null;
    this.body = [];
    this.food = null;
    this.dirX = 0;
    this.dirZ = 1;
    this.moveTimer = 0;
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.gridChain = null;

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

    // ── Head: player avatar model ──
    const headModel = createBestAvailableInstance('model_player_avatar');
    if (headModel) {
      headModel.position.set(0, 0.4, 0);
      headModel.scale.setScalar(0.5);
      this.head = headModel;
      ctx.scene.add(this.head);
      ctx.registerTeardown(() => ctx.scene?.remove(this.head!));
    } else {
      const hGeo = new THREE.SphereGeometry(0.35, 10, 10);
      const hMat = glowMaterial(PALETTE.neonGreen, 1.2);
      this.head = new THREE.Mesh(hGeo, hMat);
      this.head.position.set(0, 0.4, 0);
      ctx.scene.add(this.head);
      ctx.registerTeardown(hGeo);
      ctx.registerTeardown(hMat);
    }

    this.gridChain = new GridChain({
      stepSize: 0.7,
      maxSegments: 50,
    });
    this.gridChain.init(0, 0, 0, 1);

    // ── Food: tiki witchdoctor model ──
    const foodModel = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
    if (foodModel) {
      foodModel.position.set(3, 0.4, 3);
      foodModel.scale.setScalar(0.3);
      this.food = foodModel;
      ctx.scene.add(this.food);
      ctx.registerTeardown(() => ctx.scene?.remove(this.food!));
    } else {
      const fGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const fMat = mat(PALETTE.neonPink);
      this.food = new THREE.Mesh(fGeo, fMat);
      this.food.position.set(3, 0.4, 3);
      ctx.scene.add(this.food);
      ctx.registerTeardown(fGeo);
      ctx.registerTeardown(fMat);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (keys.has('ArrowLeft') || keys.has('KeyA')) { this.dirX = -1; this.dirZ = 0; }
    if (keys.has('ArrowRight') || keys.has('KeyD')) { this.dirX = 1; this.dirZ = 0; }
    if (keys.has('ArrowUp') || keys.has('KeyW')) { this.dirX = 0; this.dirZ = -1; }
    if (keys.has('ArrowDown') || keys.has('KeyS')) { this.dirX = 0; this.dirZ = 1; }

    this.moveTimer += dt;
    if (this.moveTimer > 0.15 && this.head) {
      this.moveTimer = 0;
      this.gridChain?.setHeading(this.dirX, this.dirZ);
      this.gridChain?.step();
      const state = this.gridChain?.getState();
      if (state) {
        this.head.position.set(state.head.x, 0.4, state.head.z);
        this.head.position.x = Math.min(Math.max(this.head.position.x, -5.5), 5.5);
        this.head.position.z = Math.min(Math.max(this.head.position.z, -5.5), 5.5);
        // Sync body segments
        for (let i = 0; i < this.body.length && i < state.segments.length; i++) {
          this.body[i].position.set(state.segments[i].x, 0.4, state.segments[i].z);
        }
      }
    }
    if (this.head) {
      spin(this.head, dt, 2);
      this.head.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    if (this.food && this.head) {
      if (this.head.position.distanceTo(this.food.position) < 0.5) {
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          this.food.position.x,
          this.food.position.y,
          this.food.position.z,
          PALETTE.neonPink,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const seg = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (seg) {
          seg.position.copy(this.body.length > 0 ? this.body[this.body.length - 1].position : this.head.position);
          seg.scale.setScalar(0.3);
          ctx.scene.add(seg);
          ctx.registerTeardown(() => ctx.scene?.remove(seg));
          this.body.push(seg);
        } else {
          const segGeo = new THREE.SphereGeometry(0.3, 8, 8);
          const segMat = mat(PALETTE.neonGreen);
          const seg = new THREE.Mesh(segGeo, segMat);
          seg.position.copy(this.body.length > 0 ? this.body[this.body.length - 1].position : this.head.position);
          ctx.scene.add(seg);
          ctx.registerTeardown(segGeo);
          ctx.registerTeardown(segMat);
          this.body.push(seg);
        }
        this.food.position.set(-5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 10, 0.4, -5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 10);
      }
    }
    for (const seg of this.body) spin(seg, dt, 1);

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.head) { ctx.scene?.remove(this.head); this.head = null; }
    if (this.food) { ctx.scene?.remove(this.food); this.food = null; }
    for (const b of this.body) ctx.scene?.remove(b);
    this.body = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
