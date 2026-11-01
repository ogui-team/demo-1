/**
 * 2-systems/minigames/quadrants/q4/city-of-doom/CityOfDoomGame.ts
 * Game 41 — City of Doom. Defend the city from falling objects.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const CITY_COLOR = 0x808080;
const OBJECT_COLOR = 0xff0000;

export class CityOfDoomGame implements Minigame {
  readonly id = minigameId('q4_city_of_doom');

  private scene: THREE.Group | null = null;
  private city: THREE.Mesh | null = null;
  private objects: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const cityGeo = new THREE.BoxGeometry(10, 2, 10);
    const cityMat = new THREE.MeshLambertMaterial({ color: CITY_COLOR });
    this.city = new THREE.Mesh(cityGeo, cityMat);
    this.city.position.set(0, 0, 0);
    ctx.scene.add(this.city);
    ctx.registerTeardown(cityGeo);
    ctx.registerTeardown(cityMat);

    for (let i = 0; i < 10; i++) {
      const oGeo = new THREE.SphereGeometry(0.5, 12, 12);
      const oMat = new THREE.MeshLambertMaterial({ color: OBJECT_COLOR });
      const obj = new THREE.Mesh(oGeo, oMat);
      obj.position.set((Math.random() - 0.5) * 10, 5 + i * 2, (Math.random() - 0.5) * 10);
      ctx.scene.add(obj);
      ctx.registerTeardown(oGeo);
      ctx.registerTeardown(oMat);
      this.objects.push(obj);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.city) return;

    const cityBox = new THREE.Box3().setFromObject(this.city);
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const obj = this.objects[i];
      obj.position.y -= 3 * dt;
      if (obj.position.y < -2) {
        obj.position.y = 10;
        obj.position.x = (Math.random() - 0.5) * 10;
        obj.position.z = (Math.random() - 0.5) * 10;
      }
      if (cityBox.intersectsBox(new THREE.Box3().setFromObject(obj))) {
        this.scene?.remove(obj);
        this.objects.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.city) { ctx.scene?.remove(this.city); this.city = null; }
    for (const obj of this.objects) {
      ctx.scene?.remove(obj);
    }
    this.objects = [];
  }
}