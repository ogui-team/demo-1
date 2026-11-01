/**
 * 2-systems/minigames/quadrants/q2/rocket-jockey/RocketJockeyGame.ts
 * Game 26 — Rocket Jockey. Fly a rocket through hoops.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const ROCKET_COLOR = 0xff6600;
const HOOP_COLOR = 0x00ffff;

export class RocketJockeyGame implements Minigame {
  readonly id = minigameId('q1_rocket_jockey');

  private scene: THREE.Group | null = null;
  private rocket: THREE.Mesh | null = null;
  private hoops: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const rGeo = new THREE.ConeGeometry(0.4, 1, 4);
    const rMat = new THREE.MeshLambertMaterial({ color: ROCKET_COLOR });
    this.rocket = new THREE.Mesh(rGeo, rMat);
    this.rocket.position.set(-8, 0, 0);
    this.rocket.rotation.z = Math.PI / 2;
    ctx.scene.add(this.rocket);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    for (let i = 0; i < 8; i++) {
      const hGeo = new THREE.TorusGeometry(1, 0.3, 8, 16);
      const hMat = new THREE.MeshLambertMaterial({ color: HOOP_COLOR });
      const hoop = new THREE.Mesh(hGeo, hMat);
      hoop.position.set((Math.random() - 0.5) * 10, 0.5, -4 - i * 3);
      hoop.rotation.x = Math.PI / 2;
      ctx.scene.add(hoop);
      ctx.registerTeardown(hGeo);
      ctx.registerTeardown(hMat);
      this.hoops.push(hoop);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.rocket) return;

    this.rocket.position.x += this.moveX * 5 * dt;
    this.rocket.position.z += this.moveZ * 5 * dt;
    this.rocket.position.x = Math.min(Math.max(this.rocket.position.x, -9), 9);
    this.rocket.position.z = Math.min(Math.max(this.rocket.position.z, -9), -4);

    const rocketBox = new THREE.Box3().setFromObject(this.rocket);
    for (let i = this.hoops.length - 1; i >= 0; i--) {
      const hoop = this.hoops[i];
      if (rocketBox.intersectsBox(new THREE.Box3().setFromObject(hoop))) {
        this.scene?.remove(hoop);
        this.hoops.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.rocket) { ctx.scene?.remove(this.rocket); this.rocket = null; }
    for (const hoop of this.hoops) {
      ctx.scene?.remove(hoop);
    }
    this.hoops = [];
  }
}