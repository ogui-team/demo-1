/**
 * 2-systems/minigames/quadrants/q3/crybaby/CrybabyGame.ts
 * Game 28 — Crybaby. Catch falling tears as a sad cloud. Move: arrows/WASD.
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
import { SinusDrift } from '../../../../../2-systems/gameplay/systems/simulation/SinusDrift';

export class CrybabyGame implements Minigame {
  readonly id = minigameId('q3_crybaby');

  private scene: THREE.Group | null = null;
  private cloud: THREE.Object3D | null = null;
  private tears: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private sinusDrift: SinusDrift | null = null;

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

    // ── Cloud: player avatar model ──
    const cloudModel = createBestAvailableInstance('model_player_avatar');
    if (cloudModel) {
      cloudModel.position.set(0, 1, 0);
      cloudModel.scale.setScalar(1.2);
      this.cloud = cloudModel;
      ctx.scene.add(this.cloud);
      ctx.registerTeardown(() => ctx.scene?.remove(this.cloud!));
    } else {
      const cGeo = new THREE.SphereGeometry(0.8, 14, 14);
      const cMat = glowMaterial(PALETTE.neonPink, 1.2);
      this.cloud = new THREE.Mesh(cGeo, cMat);
      this.cloud.position.set(0, 1, 0);
      ctx.scene.add(this.cloud);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    this.sinusDrift = new SinusDrift({
      speed: 1.0,
      amplitude: 0.5,
      frequency: 2.0,
      seed: 42,
    });

    // ── Tears: tiki witchdoctor models ──
    for (let i = 0; i < 15; i++) {
      const tear = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (tear) {
        tear.position.set((Engine.random.next() - 0.5) * 14, 5 + i * 1.5, 0);
        tear.scale.setScalar(0.3);
        ctx.scene.add(tear);
        ctx.registerTeardown(() => ctx.scene?.remove(tear));
        this.tears.push(tear);
      } else {
        const tGeo = new THREE.SphereGeometry(0.12, 8, 8);
        const tMat = glowMaterial(PALETTE.neonCyan, 1);
        const tear = new THREE.Mesh(tGeo, tMat);
        tear.position.set((Engine.random.next() - 0.5) * 14, 5 + i * 1.5, 0);
        ctx.scene.add(tear);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.tears.push(tear);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cloud) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cloud.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.cloud.position.x = Math.min(Math.max(this.cloud.position.x, -7), 7);
      this.cloud.position.y = 1 + bob(this.time, 3, 0.08);
      spin(this.cloud, dt, 1);
    }

    if (this.cloud) {
      const cloudBox = new THREE.Box3().setFromObject(this.cloud);
      for (let i = this.tears.length - 1; i >= 0; i--) {
        const tear = this.tears[i];
        tear.position.y -= 3 * dt;
        const drift = this.sinusDrift?.getDrift(tear.position.x, tear.position.z, this.time);
        if (drift) {
          tear.position.x += drift.x * dt;
          tear.position.z += drift.z * dt;
        }
        tear.position.x += Math.sin(this.time + i) * dt * 0.5;
        spin(tear, dt, 2);
        if (tear.position.y < -2) {
          tear.position.y = 8;
          tear.position.x = (Engine.random.next() - 0.5) * 14;
        }
        if (cloudBox.intersectsBox(new THREE.Box3().setFromObject(tear))) {
          this.scene?.remove(tear);
          this.tears.splice(i, 1);
          this.score++;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            tear.position.x,
            tear.position.y,
            tear.position.z,
            PALETTE.neonCyan,
            6,
          );
          this.burstEntries.push({ meshes, geo });

          const nt = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
          if (nt) {
            nt.position.set((Engine.random.next() - 0.5) * 14, 8, 0);
            nt.scale.setScalar(0.3);
            ctx.scene.add(nt);
            ctx.registerTeardown(() => ctx.scene?.remove(nt));
            this.tears.push(nt);
          } else {
            const tGeo = new THREE.SphereGeometry(0.12, 8, 8);
            const tMat = glowMaterial(PALETTE.neonCyan, 1);
            const nt = new THREE.Mesh(tGeo, tMat);
            nt.position.set((Engine.random.next() - 0.5) * 14, 8, 0);
            ctx.scene.add(nt);
            ctx.registerTeardown(tGeo);
            ctx.registerTeardown(tMat);
            this.tears.push(nt);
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
    if (this.cloud) { ctx.scene?.remove(this.cloud); this.cloud = null; }
    for (const tear of this.tears) ctx.scene?.remove(tear);
    this.tears = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
