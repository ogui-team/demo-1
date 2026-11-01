/**
 * 2-systems/minigames/quadrants/q1/thrusters/ThrustersGame.ts
 * Game 12 — Thrusters. Navigate your ship through rings.
 * Move: arrows/WASD. Boost: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class ThrustersGame implements Minigame {
  readonly id = minigameId('q1_thrusters');

  private scene: THREE.Group | null = null;
  private ship: THREE.Mesh | null = null;
  private rings: THREE.Mesh[] = [];
  private passed = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;
  private boost = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const sGeo = new THREE.ConeGeometry(0.3, 0.8, 4);
    const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.ship = new THREE.Mesh(sGeo, sMat);
    this.ship.position.set(0, 1, 0);
    this.ship.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.ship);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    for (let i = 0; i < 6; i++) {
      const rGeo = new THREE.TorusGeometry(0.8, 0.1, 8, 16);
      const rMat = glowMaterial(PALETTE.neonYellow, 1);
      const ring = new THREE.Mesh(rGeo, rMat);
      ring.position.set(-6 + Math.random() * 12, 1 + Math.random() * 2, -6 + Math.random() * 12);
      ctx.scene.add(ring);
      ctx.registerTeardown(rGeo);
      ctx.registerTeardown(rMat);
      this.rings.push(ring);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ship) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      const spd = (keys.has('Space') || input?.pointerDown === true) ? 10 : 5;
      this.ship.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * spd * dt;
      this.ship.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * spd * dt;
      this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
      this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);
      this.ship.position.y = 1 + bob(this.time, 3, 0.1);
      spin(this.ship, dt, 2);
    }

    const sbox = new THREE.Box3().setFromObject(this.ship!);
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      spin(r, dt, 1);
      if (sbox.intersectsBox(new THREE.Box3().setFromObject(r))) {
        this.scene?.remove(r);
        this.rings.splice(i, 1);
        this.passed++;
        const rGeo = new THREE.TorusGeometry(0.8, 0.1, 8, 16);
        const rMat = glowMaterial(PALETTE.neonYellow, 1);
        const nr = new THREE.Mesh(rGeo, rMat);
        nr.position.set(-6 + Math.random() * 12, 1 + Math.random() * 2, -6 + Math.random() * 12);
        ctx.scene.add(nr);
        ctx.registerTeardown(rGeo);
        ctx.registerTeardown(rMat);
        this.rings.push(nr);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const r of this.rings) ctx.scene?.remove(r);
    this.rings = [];
  }
}
