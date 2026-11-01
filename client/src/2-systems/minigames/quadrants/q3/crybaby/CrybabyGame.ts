/**
 * 2-systems/minigames/quadrants/q3/crybaby/CrybabyGame.ts
 * Game 28 — Crybaby. Catch falling tears as a sad cloud. Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class CrybabyGame implements Minigame {
  readonly id = minigameId('q3_crybaby');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private cloud: THREE.Mesh | null = null;
  private tears: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.5);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const cGeo = new THREE.SphereGeometry(0.8, 14, 14);
    const cMat = glowMaterial(PALETTE.neonPink, 1.2);
    this.cloud = new THREE.Mesh(cGeo, cMat);
    this.cloud.position.set(0, 1, 0);
    ctx.scene.add(this.cloud);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 15; i++) {
      const tGeo = new THREE.SphereGeometry(0.12, 8, 8);
      const tMat = glowMaterial(PALETTE.neonCyan, 1);
      const tear = new THREE.Mesh(tGeo, tMat);
      tear.position.set((Math.random() - 0.5) * 14, 5 + i * 1.5, 0);
      ctx.scene.add(tear);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.tears.push(tear);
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
        tear.position.x += Math.sin(this.time + i) * dt * 0.5;
        spin(tear, dt, 2);
        if (tear.position.y < -2) {
          tear.position.y = 8;
          tear.position.x = (Math.random() - 0.5) * 14;
        }
        if (cloudBox.intersectsBox(new THREE.Box3().setFromObject(tear))) {
          this.scene?.remove(tear);
          this.tears.splice(i, 1);
          this.score++;
          const tGeo = new THREE.SphereGeometry(0.12, 8, 8);
          const tMat = glowMaterial(PALETTE.neonCyan, 1);
          const nt = new THREE.Mesh(tGeo, tMat);
          nt.position.set((Math.random() - 0.5) * 14, 8, 0);
          ctx.scene.add(nt);
          ctx.registerTeardown(tGeo);
          ctx.registerTeardown(tMat);
          this.tears.push(nt);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.cloud) { ctx.scene?.remove(this.cloud); this.cloud = null; }
    for (const tear of this.tears) ctx.scene?.remove(tear);
    this.tears = [];
  }
}
