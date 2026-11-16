/**
 * 2-systems/minigames/quadrants/q4/dedant/DedantGame.ts
 * Game 46 — Dedant. Guide the ant to sugar cubes.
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
import { PathfindingSystem } from '../../../../../2-systems/gameplay/systems/ai/PathfindingSystem';

export class DedantGame implements Minigame {
  readonly id = minigameId('q4_dedant');

  private scene: THREE.Group | null = null;
  private ant: THREE.Object3D | null = null;
  private sugars: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private pathfindingSystem: PathfindingSystem | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.ant = null;
    this.sugars = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.pathfindingSystem = null;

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

    // ── Ant: player avatar model ──
    const antModel = createBestAvailableInstance('model_player_avatar');
    if (antModel) {
      antModel.position.set(0, 0.4, 0);
      antModel.scale.setScalar(0.6);
      this.ant = antModel;
      ctx.scene.add(this.ant);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ant!));
    } else {
      const aGeo = new THREE.CapsuleGeometry(0.25, 0.7, 4, 8);
      const aMat = mat(PALETTE.slateGray);
      this.ant = new THREE.Mesh(aGeo, aMat);
      this.ant.position.set(0, 0.4, 0);
      ctx.scene.add(this.ant);
      ctx.registerTeardown(aGeo);
      ctx.registerTeardown(aMat);
    }

    this.pathfindingSystem = new PathfindingSystem({
      cellSize: 1,
      width: 16,
      height: 16,
    });

    // ── Sugars: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const sugar = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (sugar) {
        sugar.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.25, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        sugar.scale.setScalar(0.3);
        ctx.scene.add(sugar);
        ctx.registerTeardown(() => ctx.scene?.remove(sugar));
        this.sugars.push(sugar);
      } else {
        const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
        const sMat = glowMaterial(PALETTE.neonYellow, 1);
        const sugar = new THREE.Mesh(sGeo, sMat);
        sugar.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.25, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(sugar);
        ctx.registerTeardown(sGeo);
        ctx.registerTeardown(sMat);
        this.sugars.push(sugar);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ant) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ant.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.ant.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.ant.position.x = Math.min(Math.max(this.ant.position.x, -8), 8);
      this.ant.position.z = Math.min(Math.max(this.ant.position.z, -8), 8);
      this.ant.position.y = 0.4 + bob(this.time, 4, 0.06);
      spin(this.ant, dt, 3);
    }

    const abox = new THREE.Box3().setFromObject(this.ant!);
    for (let i = this.sugars.length - 1; i >= 0; i--) {
      const s = this.sugars[i];
      spin(s, dt, 2);
      s.position.y = 0.25 + Math.sin(this.time + i) * 0.08;
      if (abox.intersectsBox(new THREE.Box3().setFromObject(s))) {
        this.scene?.remove(s);
        this.sugars.splice(i, 1);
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
          ns.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.25, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ns.scale.setScalar(0.3);
          ctx.scene.add(ns);
          ctx.registerTeardown(() => ctx.scene?.remove(ns));
          this.sugars.push(ns);
        } else {
          const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
          const sMat = glowMaterial(PALETTE.neonYellow, 1);
          const ns = new THREE.Mesh(sGeo, sMat);
          ns.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.25, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ctx.scene.add(ns);
          ctx.registerTeardown(sGeo);
          ctx.registerTeardown(sMat);
          this.sugars.push(ns);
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
    if (this.ant) { ctx.scene?.remove(this.ant); this.ant = null; }
    for (const s of this.sugars) ctx.scene?.remove(s);
    this.sugars = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
