/**
 * 2-systems/minigames/quadrants/q2/space-dreams/SpaceDreamsGame.ts
 * Game 20 — Space Dreams. Collect stars as you drift through space.
 * Move: arrows/WASD.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { InertialDrift } from '../../../../gameplay/systems/physics/InertialDrift';

export class SpaceDreamsGame implements Minigame {
  readonly id = minigameId('q2_space_dreams');

  private scene: THREE.Group | null = null;
  private ship: THREE.Object3D | null = null;
  private stars: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private inertialDrift: InertialDrift | null = null;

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

    // ── Ship: player avatar model ──
    const shipModel = createBestAvailableInstance('model_player_avatar');
    if (shipModel) {
      shipModel.position.set(0, 0.8, 0);
      shipModel.rotation.x = -Math.PI / 2;
      this.ship = shipModel;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ship!));
    } else {
      const sGeo = new THREE.ConeGeometry(0.3, 0.8, 4);
      const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.ship = new THREE.Mesh(sGeo, sMat);
      this.ship.position.set(0, 0.8, 0);
      this.ship.rotation.x = -Math.PI / 2;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }

      this.inertialDrift = new InertialDrift({
        acceleration: 12.0,
        damping: 2.5,
        maxSpeed: 8.0,
      });

    // ── Stars: tiki witchdoctor models ──
    for (let i = 0; i < 12; i++) {
      const star = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (star) {
        star.position.set(-10 + Engine.random.next() * 20, 0.4 + Engine.random.next() * 2, -10 + Engine.random.next() * 20);
        star.scale.setScalar(0.3);
        ctx.scene.add(star);
        ctx.registerTeardown(() => ctx.scene?.remove(star));
        this.stars.push(star);
      } else {
        const stGeo = new THREE.SphereGeometry(0.25, 8, 8);
        const stMat = glowMaterial(PALETTE.neonYellow, 1);
        const star = new THREE.Mesh(stGeo, stMat);
        star.position.set(-10 + Engine.random.next() * 20, 0.4 + Engine.random.next() * 2, -10 + Engine.random.next() * 20);
        ctx.scene.add(star);
        ctx.registerTeardown(stGeo);
        ctx.registerTeardown(stMat);
        this.stars.push(star);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ship) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ship.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.ship.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
      this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);
      this.ship.position.y = 0.8 + bob(this.time, 3, 0.1);
      spin(this.ship, dt, 2);
    }

    const sbox = new THREE.Box3().setFromObject(this.ship!);
    for (let i = this.stars.length - 1; i >= 0; i--) {
      const st = this.stars[i];
      spin(st, dt, 1.5);
      st.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (sbox.intersectsBox(new THREE.Box3().setFromObject(st))) {
        this.scene?.remove(st);
        this.stars.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          st.position.x,
          st.position.y,
          st.position.z,
          PALETTE.neonYellow,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const ns = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (ns) {
          ns.position.set(-10 + Engine.random.next() * 20, 0.4 + Engine.random.next() * 2, -10 + Engine.random.next() * 20);
          ns.scale.setScalar(0.3);
          ctx.scene.add(ns);
          ctx.registerTeardown(() => ctx.scene?.remove(ns));
          this.stars.push(ns);
        } else {
          const stGeo = new THREE.SphereGeometry(0.25, 8, 8);
          const stMat = glowMaterial(PALETTE.neonYellow, 1);
          const ns = new THREE.Mesh(stGeo, stMat);
          ns.position.set(-10 + Engine.random.next() * 20, 0.4 + Engine.random.next() * 2, -10 + Engine.random.next() * 20);
          ctx.scene.add(ns);
          ctx.registerTeardown(stGeo);
          ctx.registerTeardown(stMat);
          this.stars.push(ns);
        }
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const s of this.stars) ctx.scene?.remove(s);
    this.stars = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
