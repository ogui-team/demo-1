/**
 * 2-systems/minigames/quadrants/q1/star-evil/StarEvilGame.ts
 * Game 02 — Star Evil. A ship dodges incoming asteroids.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SHIP_COLOR = 0x00aaff;
const ASTEROID_COLOR = 0x888888;

export class StarEvilGame implements Minigame {
  readonly id = minigameId('q1_star_evil');

  private scene: THREE.Group | null = null;
  private ship: THREE.Mesh | null = null;
  private asteroids: THREE.Mesh[] = [];
  private moveX = 0;
  private gameOver = false;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const shipGeo = new THREE.BoxGeometry(0.5, 0.5, 1);
    const shipMat = new THREE.MeshLambertMaterial({ color: SHIP_COLOR });
    this.ship = new THREE.Mesh(shipGeo, shipMat);
    this.ship.position.set(0, 0, 0);
    ctx.scene.add(this.ship);
    ctx.registerTeardown(shipGeo);
    ctx.registerTeardown(shipMat);

    for (let i = 0; i < 8; i++) {
      const aGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7);
      const aMat = new THREE.MeshLambertMaterial({ color: ASTEROID_COLOR });
      const asteroid = new THREE.Mesh(aGeo, aMat);
      asteroid.position.set((Math.random() - 0.5) * 12, 6 + i * 3, 0);
      ctx.scene.add(asteroid);
      ctx.registerTeardown(aGeo);
      ctx.registerTeardown(aMat);
      this.asteroids.push(asteroid);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (this.gameOver || !this.ship) return;

    this.ship.position.x += this.moveX * 6 * dt;
    this.ship.position.x = Math.min(Math.max(this.ship.position.x, -5), 5);

    const shipBox = new THREE.Box3().setFromObject(this.ship);
    for (const asteroid of this.asteroids) {
      asteroid.position.y -= 4 * dt;
      if (asteroid.position.y < -3) {
        asteroid.position.y = 8;
        asteroid.position.x = (Math.random() - 0.5) * 12;
      }
      if (new THREE.Box3().setFromObject(asteroid).intersectsBox(shipBox)) {
        this.gameOver = true;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const asteroid of this.asteroids) {
      ctx.scene?.remove(asteroid);
    }
    this.asteroids = [];
  }
}
