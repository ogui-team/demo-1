/**
 * 2-systems/minigames/quadrants/q3/non-human/NonHumanGame.ts
 * Game 27 — Non-Human. Robot navigates a maze. Move: arrows/WASD.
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
import { CollisionResponse } from '../../../../../2-systems/gameplay/systems/physics/CollisionResponse';

export class NonHumanGame implements Minigame {
  readonly id = minigameId('q3_non_human');

  private scene: THREE.Group | null = null;
  private robot: THREE.Object3D | null = null;
  private walls: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private collisionResponse: CollisionResponse | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.robot = null;
    this.walls = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.collisionResponse = null;

    // ── Environment: trees around the maze ──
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

    // ── Robot: player avatar model ──
    const robotModel = createBestAvailableInstance('model_player_avatar');
    if (robotModel) {
      robotModel.position.set(0, 0.4, 0);
      robotModel.scale.setScalar(0.7);
      this.robot = robotModel;
      ctx.scene.add(this.robot);
      ctx.registerTeardown(() => ctx.scene?.remove(this.robot!));
    } else {
      const rGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
      const rMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.robot = new THREE.Mesh(rGeo, rMat);
      this.robot.position.set(0, 0.4, 0);
      ctx.scene.add(this.robot);
      ctx.registerTeardown(rGeo);
      ctx.registerTeardown(rMat);
    }

    this.collisionResponse = new CollisionResponse();

    // ── Walls: tiki witchdoctor models ──
    for (let i = 0; i < 20; i++) {
      const wall = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (wall) {
        wall.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10, 0.5, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10);
        wall.scale.setScalar(0.5);
        ctx.scene.add(wall);
        ctx.registerTeardown(() => ctx.scene?.remove(wall));
        this.walls.push(wall);
      } else {
        const wGeo = new THREE.BoxGeometry(1, 1, 1);
        const wMat = mat(PALETTE.slateGray);
        const wall = new THREE.Mesh(wGeo, wMat);
        wall.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10, 0.5, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10);
        ctx.scene.add(wall);
        ctx.registerTeardown(wGeo);
        ctx.registerTeardown(wMat);
        this.walls.push(wall);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.robot) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.robot.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 4 * dt;
      this.robot.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 4 * dt;
      this.robot.position.x = Math.min(Math.max(this.robot.position.x, -5), 5);
      this.robot.position.z = Math.min(Math.max(this.robot.position.z, -5), 5);
      this.robot.position.y = 0.4 + bob(this.time, 2, 0.05);
      spin(this.robot, dt, 1);
    }

    if (this.robot) {
      const robotBox = new THREE.Box3().setFromObject(this.robot);
      for (const wall of this.walls) {
        const wallBox = new THREE.Box3().setFromObject(wall);
        if (robotBox.intersectsBox(wallBox)) {
          const result = this.collisionResponse?.resolve(
            { min: robotBox.min, max: robotBox.max },
            { min: wallBox.min, max: wallBox.max },
          );
          if (result) {
            this.robot.position.x += result.offset.x;
            this.robot.position.z += result.offset.z;
          }
          this.score++;
          wall.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10, 0.5, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10);
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            wall.position.x,
            wall.position.y,
            wall.position.z,
            PALETTE.neonCyan,
            6,
          );
          this.burstEntries.push({ meshes, geo });
        }
        spin(wall, dt, 0.5);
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
    if (this.robot) { ctx.scene?.remove(this.robot); this.robot = null; }
    for (const wall of this.walls) ctx.scene?.remove(wall);
    this.walls = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
