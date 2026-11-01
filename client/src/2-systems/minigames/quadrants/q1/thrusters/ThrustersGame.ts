/**
 * 2-systems/minigames/quadrants/q1/thrusters/ThrustersGame.ts
 * Game 12 — Thrusters. A ship thrusts through a cave.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SHIP_COLOR = 0x00ff00;
const WALL_COLOR = 0x888888;

export class ThrustersGame implements Minigame {
  readonly id = minigameId('q1_thrusters');

  private scene: THREE.Group | null = null;
  private ship: THREE.Mesh | null = null;
  private walls: THREE.Mesh[] = [];
  private thrust = 0;
  private velocityY = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const sGeo = new THREE.ConeGeometry(0.3, 0.8, 4);
    const sMat = new THREE.MeshLambertMaterial({ color: SHIP_COLOR });
    this.ship = new THREE.Mesh(sGeo, sMat);
    this.ship.position.set(-6, 0, 0);
    this.ship.rotation.z = Math.PI / 2;
    ctx.scene.add(this.ship);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    for (let i = 0; i < 10; i++) {
      const wGeo = new THREE.BoxGeometry(0.4, 2, 0.4);
      const wMat = new THREE.MeshLambertMaterial({ color: WALL_COLOR });
      const wall = new THREE.Mesh(wGeo, wMat);
      wall.position.set(-4 + i * 2, (Math.random() - 0.5) * 4, 0);
      ctx.scene.add(wall);
      ctx.registerTeardown(wGeo);
      ctx.registerTeardown(wMat);
      this.walls.push(wall);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.ship) return;

    this.velocityY -= 9.8 * dt;
    if (this.thrust > 0) this.velocityY += 12 * dt;
    this.ship.position.y += this.velocityY * dt;
    this.ship.position.x += dt * 3;

    const shipBox = new THREE.Box3().setFromObject(this.ship);
    for (const wall of this.walls) {
      if (shipBox.intersectsBox(new THREE.Box3().setFromObject(wall))) {
        this.velocityY = 0;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const wall of this.walls) {
      ctx.scene?.remove(wall);
    }
    this.walls = [];
  }
}
