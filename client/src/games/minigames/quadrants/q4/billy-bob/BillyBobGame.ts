/**
 * 2-systems/minigames/quadrants/q4/billy-bob/BillyBobGame.ts
 * Game 40 — Billy Bob. Cowboy rides the frontier, lasso targets.
 * Move: arrows/WASD. Lasso: Space/pointer.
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
import { ProximityLasso } from '../../../../../2-systems/gameplay/systems/interaction/ProximityLasso';

export class BillyBobGame implements Minigame {
  readonly id = minigameId('q4_billy_bob');

  private scene: THREE.Group | null = null;
  private cowboy: THREE.Object3D | null = null;
  private targets: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private proximityLasso: ProximityLasso | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: trees around the frontier ──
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

    // ── Cowboy: player avatar model ──
    const cowboyModel = createBestAvailableInstance('model_player_avatar');
    if (cowboyModel) {
      cowboyModel.position.set(-6, 0.6, 0);
      cowboyModel.scale.setScalar(0.8);
      this.cowboy = cowboyModel;
      ctx.scene.add(this.cowboy);
      ctx.registerTeardown(() => ctx.scene?.remove(this.cowboy!));
    } else {
      const cGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
      const cMat = glowMaterial(PALETTE.neonOrange, 1.2);
      this.cowboy = new THREE.Mesh(cGeo, cMat);
      this.cowboy.position.set(-6, 0.6, 0);
      ctx.scene.add(this.cowboy);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    this.proximityLasso = new ProximityLasso({
      radius: 2.0,
    });

    // ── Targets: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const target = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (target) {
        target.position.set(2 + i * 3, 0.4, (Engine.random.next() - 0.5) * 6);
        target.scale.setScalar(0.5);
        ctx.scene.add(target);
        ctx.registerTeardown(() => ctx.scene?.remove(target));
        this.targets.push(target);
      } else {
        const tGeo = new THREE.SphereGeometry(0.35, 12, 12);
        const tMat = glowMaterial(PALETTE.neonCyan, 1);
        const target = new THREE.Mesh(tGeo, tMat);
        target.position.set(2 + i * 3, 0.4, (Engine.random.next() - 0.5) * 6);
        ctx.scene.add(target);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.targets.push(target);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cowboy) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cowboy.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.cowboy.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.cowboy.position.x = Math.min(Math.max(this.cowboy.position.x, -8), 8);
      this.cowboy.position.z = Math.min(Math.max(this.cowboy.position.z, -8), 8);
      this.cowboy.position.y = 0.6 + bob(this.time, 2, 0.08);
      spin(this.cowboy, dt, 1);
    }

    const cbox = new THREE.Box3().setFromObject(this.cowboy!);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      spin(t, dt, 2);
      t.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      
      // Proximity lasso interaction
      const lassoResult = this.proximityLasso?.update(
        this.cowboy!.position,
        t.position,
        keys.has('Space') || input?.pointerDown === true,
      );
      if (lassoResult?.lassoed) {
        this.scene?.remove(t);
        this.targets.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          t.position.x,
          t.position.y,
          t.position.z,
          PALETTE.neonCyan,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const nt = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (nt) {
          nt.position.set(2 + Engine.random.next() * 12, 0.4, (Engine.random.next() - 0.5) * 6);
          nt.scale.setScalar(0.5);
          ctx.scene.add(nt);
          ctx.registerTeardown(() => ctx.scene?.remove(nt));
          this.targets.push(nt);
        } else {
          const tGeo = new THREE.SphereGeometry(0.35, 12, 12);
          const tMat = glowMaterial(PALETTE.neonCyan, 1);
          const nt = new THREE.Mesh(tGeo, tMat);
          nt.position.set(2 + Engine.random.next() * 12, 0.4, (Engine.random.next() - 0.5) * 6);
          ctx.scene.add(nt);
          ctx.registerTeardown(tGeo);
          ctx.registerTeardown(tMat);
          this.targets.push(nt);
        }
        continue;
      }
      
      if (cbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
        this.scene?.remove(t);
        this.targets.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          t.position.x,
          t.position.y,
          t.position.z,
          PALETTE.neonCyan,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const nt = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (nt) {
          nt.position.set(2 + Engine.random.next() * 12, 0.4, (Engine.random.next() - 0.5) * 6);
          nt.scale.setScalar(0.5);
          ctx.scene.add(nt);
          ctx.registerTeardown(() => ctx.scene?.remove(nt));
          this.targets.push(nt);
        } else {
          const tGeo = new THREE.SphereGeometry(0.35, 12, 12);
          const tMat = glowMaterial(PALETTE.neonCyan, 1);
          const nt = new THREE.Mesh(tGeo, tMat);
          nt.position.set(2 + Engine.random.next() * 12, 0.4, (Engine.random.next() - 0.5) * 6);
          ctx.scene.add(nt);
          ctx.registerTeardown(tGeo);
          ctx.registerTeardown(tMat);
          this.targets.push(nt);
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
    if (this.cowboy) { ctx.scene?.remove(this.cowboy); this.cowboy = null; }
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
