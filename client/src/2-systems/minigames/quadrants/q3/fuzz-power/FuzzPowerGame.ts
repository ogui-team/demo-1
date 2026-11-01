/**
 * 2-systems/minigames/quadrants/q3/fuzz-power/FuzzPowerGame.ts
 * Game 31 — Fuzz Power. Guide the fuzzy ball through obstacles.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class FuzzPowerGame implements Minigame {
  readonly id = minigameId('q3_fuzz_power');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private fuzzy: THREE.Mesh | null = null;
  private obstacles: THREE.Mesh[] = [];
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

    const fGeo = new THREE.SphereGeometry(0.4, 14, 14);
    const fMat = glowMaterial(PALETTE.neonPink, 1.2);
    this.fuzzy = new THREE.Mesh(fGeo, fMat);
    this.fuzzy.position.set(0, 0.5, 0);
    ctx.scene.add(this.fuzzy);
    ctx.registerTeardown(fGeo);
    ctx.registerTeardown(fMat);

    for (let i = 0; i < 12; i++) {
      const oGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
      const oMat = mat(PALETTE.neonOrange);
      const obs = new THREE.Mesh(oGeo, oMat);
      obs.position.set(-7 + Math.random() * 14, 0.6, -7 + Math.random() * 14);
      ctx.scene.add(obs);
      ctx.registerTeardown(oGeo);
      ctx.registerTeardown(oMat);
      this.obstacles.push(obs);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.fuzzy) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.fuzzy.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.fuzzy.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.fuzzy.position.x = Math.min(Math.max(this.fuzzy.position.x, -7), 7);
      this.fuzzy.position.z = Math.min(Math.max(this.fuzzy.position.z, -7), 7);
      this.fuzzy.position.y = 0.5 + bob(this.time, 4, 0.12);
      spin(this.fuzzy, dt, 2);
    }

    if (this.fuzzy) {
      const fbox = new THREE.Box3().setFromObject(this.fuzzy);
      for (let i = this.obstacles.length - 1; i >= 0; i--) {
        const o = this.obstacles[i];
        spin(o, dt, 0.8);
        o.position.y = 0.6 + Math.sin(this.time + i) * 0.1;
        if (fbox.intersectsBox(new THREE.Box3().setFromObject(o))) {
          this.score++;
          o.position.set(-7 + Math.random() * 14, 0.6, -7 + Math.random() * 14);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.fuzzy) { ctx.scene?.remove(this.fuzzy); this.fuzzy = null; }
    for (const o of this.obstacles) ctx.scene?.remove(o);
    this.obstacles = [];
  }
}
