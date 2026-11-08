/**
 * 2-systems/minigames/quadrants/q2/atmos-quake/AtmosQuakeGame.ts
 * Game 18 — Atmos Quake. Stay on the shifting platform as it quakes.
 * Move: arrows/WASD to balance.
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
import { MovingPlatform } from '../../../../../2-systems/gameplay/systems/physics/MovingPlatform';

export class AtmosQuakeGame implements Minigame {
  readonly id = minigameId('q2_atmos_quake');

  private scene: THREE.Group | null = null;
  private player: THREE.Object3D | null = null;
  private platform: THREE.Object3D | null = null;
  private score = 0;
  private time = 0;
  private shake = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private movingPlatform: MovingPlatform | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: trees around the platform ──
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

    // ── Platform: player avatar model ──
    const platformModel = createBestAvailableInstance('model_player_avatar');
    if (platformModel) {
      platformModel.position.set(0, 0.4, 0);
      platformModel.scale.setScalar(1.5);
      this.platform = platformModel;
      ctx.scene.add(this.platform);
      ctx.registerTeardown(() => ctx.scene?.remove(this.platform!));
    } else {
      const pGeo = new THREE.BoxGeometry(6, 0.3, 6);
      const pMat = glowMaterial(PALETTE.neonOrange, 1);
      this.platform = new THREE.Mesh(pGeo, pMat);
      this.platform.position.set(0, 0.4, 0);
      ctx.scene.add(this.platform);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    this.movingPlatform = new MovingPlatform({
      position: { x: 0, y: 0.4, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      carriesEntities: true,
    });

    // ── Player: player avatar model ──
    const playerModel = createBestAvailableInstance('model_player_avatar');
    if (playerModel) {
      playerModel.position.set(0, 1, 0);
      playerModel.scale.setScalar(0.6);
      this.player = playerModel;
      ctx.scene.add(this.player);
      ctx.registerTeardown(() => ctx.scene?.remove(this.player!));
    } else {
      const plGeo = new THREE.CapsuleGeometry(0.25, 0.8, 4, 8);
      const plMat = mat(PALETTE.neonCyan);
      this.player = new THREE.Mesh(plGeo, plMat);
      this.player.position.set(0, 1, 0);
      ctx.scene.add(this.player);
      ctx.registerTeardown(plGeo);
      ctx.registerTeardown(plMat);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    this.shake += dt * 3;
    const sx = Math.sin(this.shake) * 0.4;
    const sz = Math.cos(this.shake * 1.3) * 0.4;
    if (this.platform) {
      this.platform.position.x = sx;
      this.platform.position.z = sz;
      this.platform.position.y = 0.4 + Math.sin(this.shake * 2) * 0.1;
      spin(this.platform, dt, 0.5);
    }

    // Apply platform carry delta to player.
    if (this.movingPlatform && this.player) {
      const delta = this.movingPlatform.getCarryDelta();
      this.player.position.x += delta.x;
      this.player.position.z += delta.z;
    }

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -2.5), 2.5);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -2.5), 2.5);
      this.player.position.y = 1 + bob(this.time, 3, 0.05);
      spin(this.player, dt, 1.5);
    }

    this.score += dt;

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    if (this.platform) { ctx.scene?.remove(this.platform); this.platform = null; }
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
