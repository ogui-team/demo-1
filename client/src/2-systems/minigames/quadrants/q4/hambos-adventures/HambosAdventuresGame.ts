/**
 * 2-systems/minigames/quadrants/q4/hambos-adventures/HambosAdventuresGame.ts
 * Game 47 — Hambo's Adventures. Hambo collects bananas.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class HambosAdventuresGame implements Minigame {
  readonly id = minigameId('q4_hambos_adventures');

  private scene: THREE.Group | null = null;
  private hambo: THREE.Mesh | null = null;
  private bananas: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.neonGreen, 0.2);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const hGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
    const hMat = mat(PALETTE.neonOrange);
    this.hambo = new THREE.Mesh(hGeo, hMat);
    this.hambo.position.set(0, 0.6, 0);
    ctx.scene.add(this.hambo);
    ctx.registerTeardown(hGeo);
    ctx.registerTeardown(hMat);

    for (let i = 0; i < 10; i++) {
      const bGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const bMat = glowMaterial(PALETTE.neonYellow, 1);
      const banana = new THREE.Mesh(bGeo, bMat);
      banana.position.set(-8 + Math.random() * 16, 0.4, -8 + Math.random() * 16);
      ctx.scene.add(banana);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.bananas.push(banana);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.hambo) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.hambo.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.hambo.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.hambo.position.x = Math.min(Math.max(this.hambo.position.x, -8), 8);
      this.hambo.position.z = Math.min(Math.max(this.hambo.position.z, -8), 8);
      this.hambo.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.hambo, dt, 2);
    }

    const hbox = new THREE.Box3().setFromObject(this.hambo!);
    for (let i = this.bananas.length - 1; i >= 0; i--) {
      const b = this.bananas[i];
      spin(b, dt, 2);
      b.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (hbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
        this.scene?.remove(b);
        this.bananas.splice(i, 1);
        this.score++;
        const bGeo = new THREE.SphereGeometry(0.2, 8, 8);
        const bMat = glowMaterial(PALETTE.neonYellow, 1);
        const nb = new THREE.Mesh(bGeo, bMat);
        nb.position.set(-8 + Math.random() * 16, 0.4, -8 + Math.random() * 16);
        ctx.scene.add(nb);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.bananas.push(nb);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.hambo) { ctx.scene?.remove(this.hambo); this.hambo = null; }
    for (const b of this.bananas) ctx.scene?.remove(b);
    this.bananas = [];
  }
}
