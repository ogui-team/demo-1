/**
 * 2-systems/minigames/quadrants/q4/manchester/ManchesterGame.ts
 * Game 44 — Manchester. Kick the ball past the goalie.
 * Aim/kick: arrows/WASD. Shoot: Space/pointer.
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
import { ScriptedOpponent } from '../../../../../2-systems/gameplay/systems/ai/ScriptedOpponent';

export class ManchesterGame implements Minigame {
  readonly id = minigameId('q4_manchester');

  private scene: THREE.Group | null = null;
  private goalie: THREE.Object3D | null = null;
  private ball: THREE.Object3D | null = null;
  private kickTimer = 0;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private scriptedOpponent: ScriptedOpponent | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.goalie = null;
    this.ball = null;
    this.kickTimer = 0;
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.scriptedOpponent = null;

    // ── Environment: trees around the pitch ──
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

    // ── Goalie: player avatar model ──
    const goalieModel = createBestAvailableInstance('model_player_avatar');
    if (goalieModel) {
      goalieModel.position.set(0, 0.8, -7);
      goalieModel.scale.setScalar(1.2);
      this.goalie = goalieModel;
      ctx.scene.add(this.goalie);
      ctx.registerTeardown(() => ctx.scene?.remove(this.goalie!));
    } else {
      const gGeo = new THREE.BoxGeometry(1.4, 1.6, 0.4);
      const gMat = glowMaterial(PALETTE.neonCyan, 1);
      this.goalie = new THREE.Mesh(gGeo, gMat);
      this.goalie.position.set(0, 0.8, -7);
      ctx.scene.add(this.goalie);
      ctx.registerTeardown(gGeo);
      ctx.registerTeardown(gMat);
    }

    // ── Ball: player avatar model ──
    const ballModel = createBestAvailableInstance('model_player_avatar');
    if (ballModel) {
      ballModel.position.set(0, 0.35, 5);
      ballModel.scale.setScalar(0.4);
      this.ball = ballModel;
      ctx.scene.add(this.ball);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ball!));
    } else {
      const bGeo = new THREE.SphereGeometry(0.25, 12, 12);
      const bMat = mat(PALETTE.neonOrange);
      this.ball = new THREE.Mesh(bGeo, bMat);
      this.ball.position.set(0, 0.35, 5);
      ctx.scene.add(this.ball);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.goalie) {
      this.goalie.position.x = Math.sin(this.time * 2) * 2.5;
      spin(this.goalie, dt, 1);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.kickTimer <= 0 && this.ball) {
      this.kickTimer = 1;
    }
    if (this.kickTimer > 0) {
      this.kickTimer -= dt;
      if (this.ball) {
        this.ball.position.z -= 10 * dt;
        this.ball.position.y = 0.35 + Math.sin(this.kickTimer * 8) * 0.4;
        if (this.ball.position.z < -8) {
          this.ball.position.set(0, 0.35, 5);
          this.ball.position.x = 0;
          this.kickTimer = 0;
          this.score++;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            this.ball.position.x,
            this.ball.position.y,
            this.ball.position.z,
            PALETTE.neonOrange,
            10,
          );
          this.burstEntries.push({ meshes, geo });
        }
      }
    }

    if (this.ball && this.goalie) {
      const gbox = new THREE.Box3().setFromObject(this.goalie);
      const bbox = new THREE.Box3().setFromObject(this.ball);
      if (gbox.intersectsBox(bbox) && this.ball.position.z < -6) {
        this.ball.position.set(0, 0.35, 5);
        this.ball.position.x = 0;
        this.kickTimer = 0;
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
    if (this.goalie) { ctx.scene?.remove(this.goalie); this.goalie = null; }
    if (this.ball) { ctx.scene?.remove(this.ball); this.ball = null; }
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
