/**
 * 2-systems/minigames/quadrants/q3/fuzz-power/FuzzPowerGame.ts
 * Game 31 — Fuzz Power. Guide the fuzzy ball through obstacles.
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
import { ElasticBounce } from '../../../../../2-systems/gameplay/systems/physics/ElasticBounce';

export class FuzzPowerGame implements Minigame {
  readonly id = minigameId('q3_fuzz_power');

  private scene: THREE.Group | null = null;
  private fuzzy: THREE.Object3D | null = null;
  private obstacles: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private elasticBounce: ElasticBounce | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: trees around the arena ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + Engine.random.next() * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.6 + Engine.random.next() * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Rocks ──
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((Engine.random.next() - 0.5) * 28, 0.2, (Engine.random.next() - 0.5) * 28);
        rock.scale.setScalar(0.5 + Engine.random.next() * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // ── Fuzzy: player avatar model ──
    const fuzzyModel = createBestAvailableInstance('model_player_avatar');
    if (fuzzyModel) {
      fuzzyModel.position.set(0, 0.5, 0);
      fuzzyModel.scale.setScalar(0.6);
      this.fuzzy = fuzzyModel;
      ctx.scene.add(this.fuzzy);
      ctx.registerTeardown(() => ctx.scene?.remove(this.fuzzy!));
    } else {
      const fGeo = new THREE.SphereGeometry(0.4, 14, 14);
      const fMat = glowMaterial(PALETTE.neonPink, 1.2);
      this.fuzzy = new THREE.Mesh(fGeo, fMat);
      this.fuzzy.position.set(0, 0.5, 0);
      ctx.scene.add(this.fuzzy);
      ctx.registerTeardown(fGeo);
      ctx.registerTeardown(fMat);
    }

    this.elasticBounce = new ElasticBounce({
      restitution: 0.7,
      bounceThreshold: 0.5,
    });

    // ── Obstacles: tiki witchdoctor models ──
    for (let i = 0; i < 12; i++) {
      const obs = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (obs) {
        obs.position.set(-7 + Engine.random.next() * 14, 0.6, -7 + Engine.random.next() * 14);
        obs.scale.setScalar(0.5);
        ctx.scene.add(obs);
        ctx.registerTeardown(() => ctx.scene?.remove(obs));
        this.obstacles.push(obs);
      } else {
        const oGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
        const oMat = mat(PALETTE.neonOrange);
        const obs = new THREE.Mesh(oGeo, oMat);
        obs.position.set(-7 + Engine.random.next() * 14, 0.6, -7 + Engine.random.next() * 14);
        ctx.scene.add(obs);
        ctx.registerTeardown(oGeo);
        ctx.registerTeardown(oMat);
        this.obstacles.push(obs);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.fuzzy) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.fuzzy.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.fuzzy.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.fuzzy.position.x = Math.min(Math.max(this.fuzzy.position.x, -7), 7);
      this.fuzzy.position.z = Math.min(Math.max(this.fuzzy.position.z, -7), 7);
      this.fuzzy.position.y = 0.5 + bob(this.time, 4, 0.12);
      spin(this.fuzzy, dt, 2);
    }

    if (this.fuzzy) {
      const fbox = new THREE.Box3().setFromObject(this.fuzzy);
      for (let i = this.obstacles.length - 1; i >= 0; i--) {
        const o = this.obstacles[i];
        spin(o, dt, 0.8);
        o.position.y = 0.6 + Math.sin(this.time + i) * 0.1;
        if (fbox.intersectsBox(new THREE.Box3().setFromObject(o))) {
          this.score++;
          o.position.set(-7 + Engine.random.next() * 14, 0.6, -7 + Engine.random.next() * 14);
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            o.position.x,
            o.position.y,
            o.position.z,
            PALETTE.neonOrange,
            8,
          );
          this.burstEntries.push({ meshes, geo });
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
    if (this.fuzzy) { ctx.scene?.remove(this.fuzzy); this.fuzzy = null; }
    for (const o of this.obstacles) ctx.scene?.remove(o);
    this.obstacles = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
