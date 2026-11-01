/**
 * 2-systems/minigames/quadrants/q3/storm-over-desert/StormOverDesertGame.ts
 * Game 36 — Storm Over The Desert. Fly a plane through desert storms.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLANE_COLOR = 0x00ffff;
const STORM_COLOR = 0xff6600;

export class StormOverDesertGame implements Minigame {
  readonly id = minigameId('q3_storm_over_desert');

  private scene: THREE.Group | null = null;
  private plane: THREE.Mesh | null = null;
  private storms: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.ConeGeometry(0.4, 0.8, 4);
    const pMat = new THREE.MeshLambertMaterial({ color: PLANE_COLOR });
    this.plane = new THREE.Mesh(pGeo, pMat);
    this.plane.position.set(-8, 0, 0);
    this.plane.rotation.z = Math.PI / 2;
    ctx.scene.add(this.plane);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 12; i++) {
      const sGeo = new THREE.SphereGeometry(0.5, 12, 12);
      const sMat = new THREE.MeshLambertMaterial({ color: STORM_COLOR });
      const storm = new THREE.Mesh(sGeo, sMat);
      storm.position.set((Math.random() - 0.5) * 10, 0, -4 - i * 2);
      ctx.scene.add(storm);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.storms.push(storm);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.plane) return;

    this.plane.position.x += this.moveX * 5 * dt;
    this.plane.position.z += this.moveZ * 5 * dt;
    this.plane.position.x = Math.min(Math.max(this.plane.position.x, -9), 9);
    this.plane.position.z = Math.min(Math.max(this.plane.position.z, -9), -4);

    const planeBox = new THREE.Box3().setFromObject(this.plane);
    for (const storm of this.storms) {
      if (planeBox.intersectsBox(new THREE.Box3().setFromObject(storm))) {
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.plane) { ctx.scene?.remove(this.plane); this.plane = null; }
    for (const storm of this.storms) {
      ctx.scene?.remove(storm);
    }
    this.storms = [];
  }
}