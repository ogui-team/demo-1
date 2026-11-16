/**
 * 2-systems/minigames/quadrants/q3/storm-over-desert/StormOverDesertGame.ts
 * Game 36 — Storm over the Desert. Fly your plane through the storm.
 * Move: arrows/WASD. Avoid lightning bolts.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';
import { HazardPattern } from '../../../../../2-systems/gameplay/systems/simulation/HazardPattern';

export class StormOverDesertGame implements Minigame {
  readonly id = minigameId('q3_storm_over_desert');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private plane: THREE.Mesh | null = null;
  private bolts: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private hazardPattern: HazardPattern | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.floor = null;
    this.plane = null;
    this.bolts = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.hazardPattern = null;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const pGeo = new THREE.ConeGeometry(0.3, 0.9, 4);
    const pMat = mat(PALETTE.neonYellow);
    this.plane = new THREE.Mesh(pGeo, pMat);
    this.plane.position.set(0, 1, 0);
    this.plane.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.plane);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 6; i++) {
      const lGeo = new THREE.BoxGeometry(0.2, 3, 0.2);
      const lMat = glowMaterial(PALETTE.neonYellow, 1);
      const bolt = new THREE.Mesh(lGeo, lMat);
      bolt.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
      ctx.scene.add(bolt);
      ctx.registerTeardown(lGeo);
      ctx.registerTeardown(lMat);
      this.bolts.push(bolt);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.plane) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.plane.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.plane.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.plane.position.x = Math.min(Math.max(this.plane.position.x, -9), 9);
      this.plane.position.z = Math.min(Math.max(this.plane.position.z, -9), 9);
      this.plane.position.y = 1 + bob(this.time, 3, 0.1);
      spin(this.plane, dt, 2);
    }

    if (this.plane) {
      const pbox = new THREE.Box3().setFromObject(this.plane);
      for (const b of this.bolts) {
        b.position.y -= 4 * dt;
        if (b.position.y < -1) {
          b.position.y = 6;
          b.position.x = -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16;
          b.position.z = -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16;
          this.score++;
        }
        spin(b, dt, 1);
        if (pbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
          this.score = Math.max(0, this.score - 2);
          b.position.y = 6;
          b.position.x = -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16;
        }
      }
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.plane) { ctx.scene?.remove(this.plane); this.plane = null; }
    for (const b of this.bolts) ctx.scene?.remove(b);
    this.bolts = [];
  }
}
