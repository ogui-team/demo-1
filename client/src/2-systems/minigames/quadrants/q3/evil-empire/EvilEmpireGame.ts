/**
 * 2-systems/minigames/quadrants/q3/evil-empire/EvilEmpireGame.ts
 * Game 34 — Evil Empire. Defend against invading ships.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SHIP_COLOR = 0xff6666;
const DEFENSE_COLOR = 0x00ffff;

export class EvilEmpireGame implements Minigame {
  readonly id = minigameId('q1_evil_empire');

  private scene: THREE.Group | null = null;
  private base: THREE.Mesh | null = null;
  private ships: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const bGeo = new THREE.BoxGeometry(2, 1, 2);
    const bMat = new THREE.MeshLambertMaterial({ color: DEFENSE_COLOR });
    this.base = new THREE.Mesh(bGeo, bMat);
    this.base.position.set(0, 0.5, 0);
    ctx.scene.add(this.base);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);

    for (let i = 0; i < 10; i++) {
      const sGeo = new THREE.SphereGeometry(0.6, 12, 12);
      const sMat = new THREE.MeshLambertMaterial({ color: SHIP_COLOR });
      const ship = new THREE.Mesh(sGeo, sMat);
      ship.position.set((Math.random() - 0.5) * 16, 5 + i * 3, 0);
      ctx.scene.add(ship);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.ships.push(ship);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.base) return;

    const baseBox = new THREE.Box3().setFromObject(this.base);
    for (let i = this.ships.length - 1; i >= 0; i--) {
      const ship = this.ships[i];
      ship.position.y -= 2.5 * dt;
      if (ship.position.y < -2) {
        ship.position.y = 10;
        ship.position.x = (Math.random() - 0.5) * 16;
      }
      if (baseBox.intersectsBox(new THREE.Box3().setFromObject(ship))) {
        this.scene?.remove(ship);
        this.ships.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.base) { ctx.scene?.remove(this.base); this.base = null; }
    for (const ship of this.ships) {
      ctx.scene?.remove(ship);
    }
    this.ships = [];
  }
}