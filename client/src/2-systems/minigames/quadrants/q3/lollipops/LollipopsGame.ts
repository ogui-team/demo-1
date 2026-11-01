/**
 * 2-systems/minigames/quadrants/q3/lollipops/LollipopsGame.ts
 * Game 33 — Lollipops. Collect lollipops, avoid broccoli.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class LollipopsGame implements Minigame {
  readonly id = minigameId('q3_lollipops');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private kid: THREE.Mesh | null = null;
  private lollipops: THREE.Mesh[] = [];
  private broccoli: THREE.Mesh[] = [];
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

    const kGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
    const kMat = mat(PALETTE.neonYellow);
    this.kid = new THREE.Mesh(kGeo, kMat);
    this.kid.position.set(0, 0.6, 0);
    ctx.scene.add(this.kid);
    ctx.registerTeardown(kGeo);
    ctx.registerTeardown(kMat);

    for (let i = 0; i < 8; i++) {
      const lGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.6, 8);
      const lMat = glowMaterial(PALETTE.neonPink, 1);
      const lollipop = new THREE.Mesh(lGeo, lMat);
      lollipop.position.set(-7 + Math.random() * 14, 0.5, -7 + Math.random() * 14);
      ctx.scene.add(lollipop);
      ctx.registerTeardown(lGeo);
      ctx.registerTeardown(lMat);
      this.lollipops.push(lollipop);
    }
    for (let i = 0; i < 6; i++) {
      const bGeo = new THREE.ConeGeometry(0.4, 0.8, 4);
      const bMat = mat(PALETTE.neonGreen);
      const broc = new THREE.Mesh(bGeo, bMat);
      broc.position.set(-7 + Math.random() * 14, 0.5, -7 + Math.random() * 14);
      ctx.scene.add(broc);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.broccoli.push(broc);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.kid) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.kid.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.kid.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.kid.position.x = Math.min(Math.max(this.kid.position.x, -7), 7);
      this.kid.position.z = Math.min(Math.max(this.kid.position.z, -7), 7);
      this.kid.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.kid, dt, 1.5);
    }

    if (this.kid) {
      const kbox = new THREE.Box3().setFromObject(this.kid);
      for (let i = this.lollipops.length - 1; i >= 0; i--) {
        const l = this.lollipops[i];
        spin(l, dt, 1.5);
        if (kbox.intersectsBox(new THREE.Box3().setFromObject(l))) {
          this.scene?.remove(l);
          this.lollipops.splice(i, 1);
          this.score += 2;
          const lGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.6, 8);
          const lMat = glowMaterial(PALETTE.neonPink, 1);
          const nl = new THREE.Mesh(lGeo, lMat);
          nl.position.set(-7 + Math.random() * 14, 0.5, -7 + Math.random() * 14);
          ctx.scene.add(nl);
          ctx.registerTeardown(lGeo);
          ctx.registerTeardown(lMat);
          this.lollipops.push(nl);
        }
      }
      for (const b of this.broccoli) {
        spin(b, dt, 0.8);
        if (kbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
          this.score = Math.max(0, this.score - 1);
          b.position.set(-7 + Math.random() * 14, 0.5, -7 + Math.random() * 14);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.kid) { ctx.scene?.remove(this.kid); this.kid = null; }
    for (const l of this.lollipops) ctx.scene?.remove(l);
    for (const b of this.broccoli) ctx.scene?.remove(b);
    this.lollipops = [];
    this.broccoli = [];
  }
}
