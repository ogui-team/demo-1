/**
 * 2-systems/minigames/quadrants/q2/space-dreams/SpaceDreamsGame.ts
 * Game 20 — Space Dreams. Fly through a starfield and collect power-ups.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SHIP_COLOR = 0x00ffff;
const POWERUP_COLOR = 0xffd700;

export class SpaceDreamsGame implements Minigame {
  readonly id = minigameId('q1_space_dreams');

  private scene: THREE.Group | null = null;
  private ship: THREE.Mesh | null = null;
  private powerups: THREE.Mesh[] = [];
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

    for (let i = 0; i < 12; i++) {
      const pGeo = new THREE.SphereGeometry(0.4, 12, 12);
      const pMat = new THREE.MeshLambertMaterial({ color: POWERUP_COLOR });
      const pu = new THREE.Mesh(pGeo, pMat);
      pu.position.set((Math.random() - 0.5) * 16, 0.5, -4 - i * 2);
      ctx.scene.add(pu);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
      this.powerups.push(pu);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.ship) return;

    this.ship.position.x += this.moveX * 5 * dt;
    this.ship.position.z += this.moveZ * 5 * dt;
    this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
    this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);

    const shipBox = new THREE.Box3().setFromObject(this.ship);
    for (let i = this.powerups.length - 1; i >= 0; i--) {
      const pu = this.powerups[i];
      pu.position.z -= 3 * dt;
      if (pu.position.z < -7) {
        this.scene?.remove(pu);
        this.powerups.splice(i, 1);
        this.score++;
      } else if (shipBox.intersectsBox(new THREE.Box3().setFromObject(pu))) {
        this.scene?.remove(pu);
        this.powerups.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const pu of this.powerups) {
      ctx.scene?.remove(pu);
    }
    this.powerups = [];
  }
}