/**
 * 2-systems/minigames/quadrants/q4/ninja-assault/NinjaAssaultGame.ts
 * Game 50 — Ninja Assault. Slice approaching enemies.
 * Move: arrows/WASD. Slash: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class NinjaAssaultGame implements Minigame {
  readonly id = minigameId('q4_ninja_assault');

  private scene: THREE.Group | null = null;
  private ninja: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private slash = 0;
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

    const nGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
    const nMat = mat(PALETTE.slateGray);
    this.ninja = new THREE.Mesh(nGeo, nMat);
    this.ninja.position.set(0, 0.6, 0);
    ctx.scene.add(this.ninja);
    ctx.registerTeardown(nGeo);
    ctx.registerTeardown(nMat);

    for (let i = 0; i < 6; i++) {
      const eGeo = new THREE.IcosahedronGeometry(0.4, 1);
      const eMat = mat(PALETTE.neonRed);
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set(-8 + Math.random() * 16, 0.6, -8);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ninja) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ninja.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.ninja.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.ninja.position.x = Math.min(Math.max(this.ninja.position.x, -8), 8);
      this.ninja.position.z = Math.min(Math.max(this.ninja.position.z, -8), 8);
      this.ninja.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.ninja, dt, 2);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.slash <= 0) {
      this.slash = 0.4;
    }
    if (this.slash > 0) {
      this.slash -= dt * 4;
      const nbox = new THREE.Box3().setFromObject(this.ninja!);
      nbox.expandByScalar(1.2);
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (nbox.intersectsBox(new THREE.Box3().setFromObject(e))) {
          this.scene?.remove(e);
          this.enemies.splice(i, 1);
          this.score++;
          const eGeo = new THREE.IcosahedronGeometry(0.4, 1);
          const eMat = mat(PALETTE.neonRed);
          const ne = new THREE.Mesh(eGeo, eMat);
          ne.position.set(-8 + Math.random() * 16, 0.6, -8);
          ctx.scene.add(ne);
          ctx.registerTeardown(eGeo);
          ctx.registerTeardown(eMat);
          this.enemies.push(ne);
        }
      }
    }

    for (const e of this.enemies) {
      spin(e, dt, 1);
      e.position.z += 3 * dt;
      if (e.position.z > 10) e.position.z = -8;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ninja) { ctx.scene?.remove(this.ninja); this.ninja = null; }
    for (const e of this.enemies) ctx.scene?.remove(e);
    this.enemies = [];
  }
}
