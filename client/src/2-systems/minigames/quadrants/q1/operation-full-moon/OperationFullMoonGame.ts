/**
 * 2-systems/minigames/quadrants/q1/operation-full-moon/OperationFullMoonGame.ts
 * Game 10 — Operation Full-Moon. Land your module on glowing pads.
 * Move: arrows/WASD. Thrust: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class OperationFullMoonGame implements Minigame {
  readonly id = minigameId('q1_operation_full_moon');

  private scene: THREE.Group | null = null;
  private module: THREE.Mesh | null = null;
  private pads: THREE.Mesh[] = [];
  private landed = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;
  private vy = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.7);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const mGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.8, 8);
    const mMat = mat(PALETTE.silver);
    this.module = new THREE.Mesh(mGeo, mMat);
    this.module.position.set(0, 4, 0);
    ctx.scene.add(this.module);
    ctx.registerTeardown(mGeo);
    ctx.registerTeardown(mMat);

    for (let i = 0; i < 5; i++) {
      const pGeo = new THREE.CircleGeometry(0.7, 8);
      const pMat = glowMaterial(PALETTE.neonGreen, 1);
      const pad = new THREE.Mesh(pGeo, pMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(-8 + Math.random() * 16, 0.05, -8 + Math.random() * 16);
      ctx.scene.add(pad);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
      this.pads.push(pad);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.module) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.module.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 4 * dt;
      this.module.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 4 * dt;
      this.module.position.x = Math.min(Math.max(this.module.position.x, -9), 9);
      this.module.position.z = Math.min(Math.max(this.module.position.z, -9), 9);

      const thrusting = keys.has('Space') || input?.pointerDown === true;
      if (thrusting) this.vy -= 6 * dt;
      this.vy += 8 * dt; // gravity
      this.module.position.y += this.vy * dt;

      if (this.module.position.y < 0.6) {
        this.module.position.y = 0.6;
        this.vy = 0;
        for (const pad of this.pads) {
          if (this.module.position.distanceTo(pad.position) < 1.2) {
            (pad.material as THREE.MeshPhongMaterial).emissiveIntensity = 3;
            this.landed++;
          }
        }
      }
      this.module.position.y = Math.max(this.module.position.y, 0.6);
      spin(this.module, dt, 0.5);
    }

    for (const pad of this.pads) {
      pad.position.y = 0.05 + bob(this.time, 2, 0.03);
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.module) { ctx.scene?.remove(this.module); this.module = null; }
    for (const p of this.pads) ctx.scene?.remove(p);
    this.pads = [];
  }
}
