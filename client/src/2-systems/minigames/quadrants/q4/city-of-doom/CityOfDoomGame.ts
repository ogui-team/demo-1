/**
 * 2-systems/minigames/quadrants/q4/city-of-doom/CityOfDoomGame.ts
 * Game 41 — City of Doom. Defend the city from falling debris.
 * Move: arrows/WASD. Smash debris: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class CityOfDoomGame implements Minigame {
  readonly id = minigameId('q4_city_of_doom');

  private scene: THREE.Group | null = null;
  private city: THREE.Mesh | null = null;
  private debris: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const cGeo = new THREE.BoxGeometry(10, 2, 1);
    const cMat = mat(PALETTE.slateGray);
    this.city = new THREE.Mesh(cGeo, cMat);
    this.city.position.set(0, 0.4, -4);
    ctx.scene.add(this.city);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 10; i++) {
      const oGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
      const oMat = glowMaterial(PALETTE.neonRed, 1);
      const obj = new THREE.Mesh(oGeo, oMat);
      obj.position.set((Math.random() - 0.5) * 10, 6 + i * 1.5, -4);
      ctx.scene.add(obj);
      ctx.registerTeardown(oGeo);
      ctx.registerTeardown(oMat);
      this.debris.push(obj);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const cbox = new THREE.Box3().setFromObject(this.city!);
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const obj = this.debris[i];
      obj.position.y -= 4 * dt;
      obj.position.x += Math.sin(this.time + i) * dt * 0.5;
      spin(obj, dt, 2);
      if (obj.position.y < -2) {
        obj.position.y = 10;
        obj.position.x = (Math.random() - 0.5) * 10;
      }
      if ((keys.has('Space') || input?.pointerDown === true) && cbox.intersectsBox(new THREE.Box3().setFromObject(obj))) {
        this.scene?.remove(obj);
        this.debris.splice(i, 1);
        this.score++;
        const oGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
        const oMat = glowMaterial(PALETTE.neonRed, 1);
        const no = new THREE.Mesh(oGeo, oMat);
        no.position.set((Math.random() - 0.5) * 10, 10, -4);
        ctx.scene.add(no);
        ctx.registerTeardown(oGeo);
        ctx.registerTeardown(oMat);
        this.debris.push(no);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.city) { ctx.scene?.remove(this.city); this.city = null; }
    for (const o of this.debris) ctx.scene?.remove(o);
    this.debris = [];
  }
}
