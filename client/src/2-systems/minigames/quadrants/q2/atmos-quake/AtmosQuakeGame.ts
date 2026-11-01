/**
 * 2-systems/minigames/quadrants/q2/atmos-quake/AtmosQuakeGame.ts
 * Game 18 — Atmos Quake. Fly through an atmospheric tunnel.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SHIP_COLOR = 0x00ffff;
const WALL_COLOR = 0x888888;

export class AtmosQuakeGame implements Minigame {
  readonly id = minigameId('q2_atmos_quake');

  private scene: THREE.Group | null = null;
  private ship: THREE.Mesh | null = null;
  private walls: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const sGeo = new THREE.ConeGeometry(0.3, 0.8, 4);
    const sMat = new THREE.MeshLambertMaterial({ color: SHIP_COLOR });
    this.ship = new THREE.Mesh(sGeo, sMat);
    this.ship.position.set(-8, 0, 0);
    this.ship.rotation.z = Math.PI / 2;
    ctx.scene.add(this.ship);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    for (let i = 0; i < 15; i++) {
      const wGeo = new THREE.BoxGeometry(0.5, 0.5, 20);
      const wMat = new THREE.MeshLambertMaterial({ color: WALL_COLOR });
      const wall = new THREE.Mesh(wGeo, wMat);
      wall.position.set((Math.random() - 0.5) * 6, 0, -4 - i * 2);
      ctx.scene.add(wall);
      ctx.registerTeardown(wGeo);
      ctx.registerTeardown(wMat);
      this.walls.push(wall);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.ship) return;

    this.ship.position.x += this.moveX * 5 * dt;
    this.ship.position.z += this.moveZ * 5 * dt;
    this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
    this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);

    const shipBox = new THREE.Box3().setFromObject(this.ship);
    for (const wall of this.walls) {
      if (shipBox.intersectsBox(new THREE.Box3().setFromObject(wall))) {
        this.score++;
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