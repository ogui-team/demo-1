/**
 * 2-systems/minigames/quadrants/q2/atmos-quake/AtmosQuakeGame.ts
 * Game 18 — Atmos Quake. Stay on the shifting platform as it quakes.
 * Move: arrows/WASD to balance. Fall off and the run ends.
 *
 * Exercises moving-platform-carry by driving the platform through MovingPlatform
 * and applying its carry delta to the player each frame.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, spin } from '../../../visuals';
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
  private gameOver = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private movingPlatform: MovingPlatform | null = null;

  private random(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.player = null;
    this.platform = null;
    this.score = 0;
    this.time = 0;
    this.shake = 0;
    this.gameOver = false;
    this.burstEntries = [];
    this.movingPlatform = null;

    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + this.random() * 4;
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
        tree.scale.setScalar(0.6 + this.random() * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((this.random() - 0.5) * 28, 0.2, (this.random() - 0.5) * 28);
        rock.scale.setScalar(0.5 + this.random() * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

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

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    const before = this.burstEntries.slice();
    updateBursts(this.scene, this.burstEntries, dt);
    this.disposeFinishedBursts(before);
    if (this.gameOver || !this.player || !this.platform || !this.movingPlatform) return;

    this.time += dt;
    const keys = input.keys;

    this.shake += dt * (3 + Math.min(this.time * 0.08, 2.5));
    const prevX = this.movingPlatform.position.x;
    const prevZ = this.movingPlatform.position.z;
    this.movingPlatform.position.x = Math.sin(this.shake) * 0.7;
    this.movingPlatform.position.z = Math.cos(this.shake * 1.3) * 0.7;
    this.movingPlatform.position.y = 0.4 + Math.sin(this.shake * 2) * 0.12;
    this.movingPlatform.velocity.x = (this.movingPlatform.position.x - prevX) / Math.max(dt, 1e-4);
    this.movingPlatform.velocity.z = (this.movingPlatform.position.z - prevZ) / Math.max(dt, 1e-4);

    this.platform.position.set(
      this.movingPlatform.position.x,
      this.movingPlatform.position.y,
      this.movingPlatform.position.z,
    );
    spin(this.platform, dt, 0.5);

    const delta = this.movingPlatform.getCarryDelta();
    this.player.position.x += delta.x;
    this.player.position.z += delta.z;

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const up = keys.has('ArrowUp') || keys.has('KeyW');
    const down = keys.has('ArrowDown') || keys.has('KeyS');
    this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
    this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
    this.player.position.y = 1 + bob(this.time, 3, 0.05);
    spin(this.player, dt, 1.5);

    const dx = this.player.position.x - this.platform.position.x;
    const dz = this.player.position.z - this.platform.position.z;
    if (Math.abs(dx) > 2.9 || Math.abs(dz) > 2.9) {
      this.gameOver = true;
      const { meshes, geo } = spawnBurst(ctx.scene, this.player.position.x, 0.8, this.player.position.z, PALETTE.neonOrange, 14);
      this.burstEntries.push({ meshes, geo });
      this.player.position.y = -1.2;
      return;
    }

    this.score += dt;
  }

  private disposeFinishedBursts(before: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[]): void {
    for (const entry of before) {
      if (this.burstEntries.includes(entry)) continue;
      entry.geo.dispose();
      for (const mesh of entry.meshes) (mesh.material as THREE.Material).dispose();
    }
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    if (this.platform) { ctx.scene?.remove(this.platform); this.platform = null; }
    for (const e of this.burstEntries) {
      ctx.scene?.remove(...e.meshes);
      e.geo.dispose();
      for (const mesh of e.meshes) (mesh.material as THREE.Material).dispose();
    }
    this.burstEntries = [];
    this.movingPlatform = null;
    this.gameOver = false;
    this.scene = null;
  }
}
