/**
 * 2-systems/minigames/quadrants/q2/chill-out/ChillOutGame.ts
 * Game 14 — Chill Out. Ice-skate across the rink, hit score zones.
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
import { BlockoutTriggerRuntimeSystem } from '@engine/2-systems/gameplay/systems/world/BlockoutTriggerRuntimeSystem';

export class ChillOutGame implements Minigame {
  readonly id = minigameId('q2_chill_out');

    private _triggerSystem: BlockoutTriggerRuntimeSystem | null = null;
private scene: THREE.Group | null = null;
  private skater: THREE.Object3D | null = null;
  private zones: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: trees around the rink ──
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

    // ── Skater: player avatar model ──
    const skaterModel = createBestAvailableInstance('model_player_avatar');
    if (skaterModel) {
      skaterModel.position.set(0, 0.4, 0);
      skaterModel.scale.setScalar(0.8);
      this.skater = skaterModel;
      ctx.scene.add(this.skater);
      ctx.registerTeardown(() => ctx.scene?.remove(this.skater!));
    } else {
      const sGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
      const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.skater = new THREE.Mesh(sGeo, sMat);
      this.skater.position.set(0, 0.4, 0);
      ctx.scene.add(this.skater);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }

    // ── Zones: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const zone = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (zone) {
        zone.position.set(-8 + Engine.random.next() * 16, 0.06, -8 + Engine.random.next() * 16);
        zone.scale.setScalar(0.4);
        ctx.scene.add(zone);
        ctx.registerTeardown(() => ctx.scene?.remove(zone));
        this.zones.push(zone);
      } else {
        const zGeo = new THREE.CircleGeometry(0.7, 10);
        const zMat = glowMaterial(PALETTE.neonPink, 1);
        const zone = new THREE.Mesh(zGeo, zMat);
        zone.rotation.x = -Math.PI / 2;
        zone.position.set(-8 + Engine.random.next() * 16, 0.06, -8 + Engine.random.next() * 16);
        ctx.scene.add(zone);
        ctx.registerTeardown(zGeo);
        ctx.registerTeardown(zMat);
        this.zones.push(zone);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.skater) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.skater.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.skater.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.skater.position.x = Math.min(Math.max(this.skater.position.x, -10), 10);
      this.skater.position.z = Math.min(Math.max(this.skater.position.z, -10), 10);
      this.skater.position.y = 0.4 + bob(this.time, 4, 0.08);
      spin(this.skater, dt, 2);
    }

    const pbox = new THREE.Box3().setFromObject(this.skater!);
    for (const z of this.zones) {
      spin(z, dt, 1);
      z.position.y = 0.06 + bob(this.time, 2, 0.05);
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(z))) {
        this.score++;
        z.position.set(-8 + Engine.random.next() * 16, 0.06, -8 + Engine.random.next() * 16);
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          z.position.x,
          z.position.y,
          z.position.z,
          PALETTE.neonPink,
          8,
        );
        this.burstEntries.push({ meshes, geo });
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
    if (this.skater) { ctx.scene?.remove(this.skater); this.skater = null; }
    for (const z of this.zones) ctx.scene?.remove(z);
    this.zones = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
