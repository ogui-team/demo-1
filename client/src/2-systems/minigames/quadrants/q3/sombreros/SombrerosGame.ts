/**
 * 2-systems/minigames/quadrants/q3/sombreros/SombrerosGame.ts
 * Game 35 — Sombreros. Catch sombreros on your head.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class SombrerosGame implements Minigame {
  readonly id = minigameId('q3_sombreros');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private dude: THREE.Mesh | null = null;
  private hats: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const dGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
    const dMat = mat(PALETTE.silver);
    this.dude = new THREE.Mesh(dGeo, dMat);
    this.dude.position.set(0, 0.6, 0);
    ctx.scene.add(this.dude);
    ctx.registerTeardown(dGeo);
    ctx.registerTeardown(dMat);

    for (let i = 0; i < 8; i++) {
      const hGeo = new THREE.ConeGeometry(0.5, 0.4, 8);
      const hMat = mat(PALETTE.neonRed);
      const hat = new THREE.Mesh(hGeo, hMat);
      hat.position.set(-7 + Math.random() * 14, 6, -7 + Math.random() * 14);
      ctx.scene.add(hat);
      ctx.registerTeardown(hGeo);
      ctx.registerTeardown(hMat);
      this.hats.push(hat);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.dude) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.dude.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.dude.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.dude.position.x = Math.min(Math.max(this.dude.position.x, -7), 7);
      this.dude.position.z = Math.min(Math.max(this.dude.position.z, -7), 7);
      this.dude.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.dude, dt, 1);
    }

    if (this.dude) {
      const dbox = new THREE.Box3().setFromObject(this.dude);
      for (let i = this.hats.length - 1; i >= 0; i--) {
        const h = this.hats[i];
        h.position.y -= 3 * dt;
        spin(h, dt, 2);
        if (h.position.y < 0.4) {
          h.position.y = 6;
          h.position.x = -7 + Math.random() * 14;
        }
        if (dbox.intersectsBox(new THREE.Box3().setFromObject(h))) {
          this.scene?.remove(h);
          this.hats.splice(i, 1);
          this.score++;
          const hGeo = new THREE.ConeGeometry(0.5, 0.4, 8);
          const hMat = mat(PALETTE.neonRed);
          const nh = new THREE.Mesh(hGeo, hMat);
          nh.position.set(-7 + Math.random() * 14, 6, -7 + Math.random() * 14);
          ctx.scene.add(nh);
          ctx.registerTeardown(hGeo);
          ctx.registerTeardown(hMat);
          this.hats.push(nh);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.dude) { ctx.scene?.remove(this.dude); this.dude = null; }
    for (const h of this.hats) ctx.scene?.remove(h);
    this.hats = [];
  }
}
