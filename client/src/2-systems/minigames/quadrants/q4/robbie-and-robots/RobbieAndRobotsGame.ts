/**
 * 2-systems/minigames/quadrants/q4/robbie-and-robots/RobbieAndRobotsGame.ts
 * Game 51 — Robbie and the Robots. Help Robbie collect batteries.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const ROBBIE_COLOR = 0xff6600;
const BATTERY_COLOR = 0x00ffff;

export class RobbieAndRobotsGame implements Minigame {
  readonly id = minigameId('q4_robbie_and_robots');

  private scene: THREE.Group | null = null;
  private robbie: THREE.Mesh | null = null;
  private batteries: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const rGeo = new THREE.BoxGeometry(0.6, 0.8, 0.6);
    const rMat = new THREE.MeshLambertMaterial({ color: ROBBIE_COLOR });
    this.robbie = new THREE.Mesh(rGeo, rMat);
    this.robbie.position.set(0, 0.4, 0);
    ctx.scene.add(this.robbie);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    for (let i = 0; i < 15; i++) {
      const bGeo = new THREE.SphereGeometry(0.2, 12, 12);
      const bMat = new THREE.MeshLambertMaterial({ color: BATTERY_COLOR });
      const battery = new THREE.Mesh(bGeo, bMat);
      battery.position.set((Math.random() - 0.5) * 12, 0.2, (Math.random() - 0.5) * 12);
      ctx.scene.add(battery);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.batteries.push(battery);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.robbie) return;

    this.robbie.position.x += this.moveX * 4 * dt;
    this.robbie.position.z += this.moveZ * 4 * dt;
    this.robbie.position.x = Math.min(Math.max(this.robbie.position.x, -6), 6);
    this.robbie.position.z = Math.min(Math.max(this.robbie.position.z, -6), 6);

    const robbieBox = new THREE.Box3().setFromObject(this.robbie);
    for (let i = this.batteries.length - 1; i >= 0; i--) {
      const battery = this.batteries[i];
      if (robbieBox.intersectsBox(new THREE.Box3().setFromObject(battery))) {
        this.scene?.remove(battery);
        this.batteries.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.robbie) { ctx.scene?.remove(this.robbie); this.robbie = null; }
    for (const battery of this.batteries) {
      ctx.scene?.remove(battery);
    }
    this.batteries = [];
  }
}