/**
 * 2-systems/minigames/quadrants/q2/atmos-quake/AtmosQuakeGame.ts
 * Game 18 — Atmos Quake. Stay on the shifting platform as it quakes.
 * Move: arrows/WASD to balance.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class AtmosQuakeGame implements Minigame {
  readonly id = minigameId('q2_atmos_quake');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private platform: THREE.Mesh | null = null;
  private score = 0;
  private time = 0;
  private shake = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.5);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const pGeo = new THREE.BoxGeometry(6, 0.3, 6);
    const pMat = glowMaterial(PALETTE.neonOrange, 1);
    this.platform = new THREE.Mesh(pGeo, pMat);
    this.platform.position.set(0, 0.4, 0);
    ctx.scene.add(this.platform);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    const plGeo = new THREE.CapsuleGeometry(0.25, 0.8, 4, 8);
    const plMat = mat(PALETTE.neonCyan);
    this.player = new THREE.Mesh(plGeo, plMat);
    this.player.position.set(0, 1, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(plGeo);
    ctx.registerTeardown(plMat);
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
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
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    if (this.platform) { ctx.scene?.remove(this.platform); this.platform = null; }
  }
}
