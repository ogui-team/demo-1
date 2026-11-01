/**
 * 2-systems/minigames/quadrants/q2/space-dreams/SpaceDreamsGame.ts
 * Game 20 — Space Dreams. Collect stars as you drift through space.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class SpaceDreamsGame implements Minigame {
  readonly id = minigameId('q2_space_dreams');

  private scene: THREE.Group | null = null;
  private ship: THREE.Mesh | null = null;
  private stars: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.7);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const sGeo = new THREE.ConeGeometry(0.3, 0.8, 4);
    const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.ship = new THREE.Mesh(sGeo, sMat);
    this.ship.position.set(0, 0.8, 0);
    this.ship.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.ship);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    for (let i = 0; i < 12; i++) {
      const stGeo = new THREE.SphereGeometry(0.25, 8, 8);
      const stMat = glowMaterial(PALETTE.neonYellow, 1);
      const star = new THREE.Mesh(stGeo, stMat);
      star.position.set(-10 + Math.random() * 20, 0.4 + Math.random() * 2, -10 + Math.random() * 20);
      ctx.scene.add(star);
      ctx.registerTeardown(stGeo);
      ctx.registerTeardown(stMat);
      this.stars.push(star);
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
      this.ship.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.ship.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
      this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);
      this.ship.position.y = 0.8 + bob(this.time, 3, 0.1);
      spin(this.ship, dt, 2);
    }

    const sbox = new THREE.Box3().setFromObject(this.ship!);
    for (let i = this.stars.length - 1; i >= 0; i--) {
      const st = this.stars[i];
      spin(st, dt, 1.5);
      st.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (sbox.intersectsBox(new THREE.Box3().setFromObject(st))) {
        this.scene?.remove(st);
        this.stars.splice(i, 1);
        this.score++;
        const stGeo = new THREE.SphereGeometry(0.25, 8, 8);
        const stMat = glowMaterial(PALETTE.neonYellow, 1);
        const ns = new THREE.Mesh(stGeo, stMat);
        ns.position.set(-10 + Math.random() * 20, 0.4 + Math.random() * 2, -10 + Math.random() * 20);
        ctx.scene.add(ns);
        ctx.registerTeardown(stGeo);
        ctx.registerTeardown(stMat);
        this.stars.push(ns);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const s of this.stars) ctx.scene?.remove(s);
    this.stars = [];
  }
}
