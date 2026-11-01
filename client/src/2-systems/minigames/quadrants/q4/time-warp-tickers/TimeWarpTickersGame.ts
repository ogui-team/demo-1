/**
 * 2-systems/minigames/quadrants/q4/time-warp-tickers/TimeWarpTickersGame.ts
 * Game 48 — Time Warp Tickers. Collect clocks as time speeds up.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class TimeWarpTickersGame implements Minigame {
  readonly id = minigameId('q4_time_warp_tickers');

  private scene: THREE.Group | null = null;
  private traveller: THREE.Mesh | null = null;
  private clocks: THREE.Mesh[] = [];
  private speed = 1;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const tGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    const tMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.traveller = new THREE.Mesh(tGeo, tMat);
    this.traveller.position.set(0, 0.6, 0);
    ctx.scene.add(this.traveller);
    ctx.registerTeardown(tGeo);
    ctx.registerTeardown(tMat);

    for (let i = 0; i < 8; i++) {
      const cGeo = new THREE.TorusGeometry(0.3, 0.1, 8, 12);
      const cMat = glowMaterial(PALETTE.neonOrange, 1);
      const clock = new THREE.Mesh(cGeo, cMat);
      clock.position.set(-8 + Math.random() * 16, 0.4, -8 + Math.random() * 16);
      ctx.scene.add(clock);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
      this.clocks.push(clock);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt * this.speed;
    const keys = input?.keys ?? new Set<string>();

    if (this.traveller) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.traveller.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.traveller.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.traveller.position.x = Math.min(Math.max(this.traveller.position.x, -8), 8);
      this.traveller.position.z = Math.min(Math.max(this.traveller.position.z, -8), 8);
      this.traveller.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.traveller, dt * this.speed, 2);
    }

    const tbox = new THREE.Box3().setFromObject(this.traveller!);
    for (let i = this.clocks.length - 1; i >= 0; i--) {
      const c = this.clocks[i];
      spin(c, dt * this.speed, 2);
      c.position.y = 0.4 + Math.sin(this.time + i) * 0.08;
      if (tbox.intersectsBox(new THREE.Box3().setFromObject(c))) {
        this.scene?.remove(c);
        this.clocks.splice(i, 1);
        this.score++;
        this.speed = Math.min(this.speed + 0.15, 3);
        const cGeo = new THREE.TorusGeometry(0.3, 0.1, 8, 12);
        const cMat = glowMaterial(PALETTE.neonOrange, 1);
        const nc = new THREE.Mesh(cGeo, cMat);
        nc.position.set(-8 + Math.random() * 16, 0.4, -8 + Math.random() * 16);
        ctx.scene.add(nc);
        ctx.registerTeardown(cGeo);
        ctx.registerTeardown(cMat);
        this.clocks.push(nc);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.traveller) { ctx.scene?.remove(this.traveller); this.traveller = null; }
    for (const c of this.clocks) ctx.scene?.remove(c);
    this.clocks = [];
  }
}
