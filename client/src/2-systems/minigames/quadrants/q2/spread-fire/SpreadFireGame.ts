/**
 * 2-systems/minigames/quadrants/q2/spread-fire/SpreadFireGame.ts
 * Game 22 — Spread Fire. A fire spreads and you must avoid it.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const FIRE_COLOR = 0xff6600;
const SAFE_COLOR = 0x00ff00;

export class SpreadFireGame implements Minigame {
  readonly id = minigameId('q1_spread_fire');

  private scene: THREE.Group | null = null;
  private fire: THREE.Mesh | null = null;
  safeZone: THREE.Mesh | null = null;
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const fGeo = new THREE.BoxGeometry(1, 1, 1);
    const fMat = new THREE.MeshLambertMaterial({ color: FIRE_COLOR });
    this.fire = new THREE.Mesh(fGeo, fMat);
    this.fire.position.set(0, 0.5, 0);
    ctx.scene.add(this.fire);
    ctx.registerTeardown(fGeo);
    ctx.registerTeardown(fMat);

    const sGeo = new THREE.BoxGeometry(3, 0.2, 3);
    const sMat = new THREE.MeshLambertMaterial({ color: SAFE_COLOR });
    this.safeZone = new THREE.Mesh(sGeo, sMat);
    this.safeZone.position.set(0, 0, 0);
    this.safeZone.rotation.x = Math.PI / 2;
    ctx.scene.add(this.safeZone);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.fire) return;

    this.fire.position.x += this.moveX * 3 * dt;
    this.fire.position.z += this.moveZ * 3 * dt;
    this.fire.position.x = Math.min(Math.max(this.fire.position.x, -8), 8);
    this.fire.position.z = Math.min(Math.max(this.fire.position.z, -8), 8);

    const fireBox = new THREE.Box3().setFromObject(this.fire);
    if (this.safeZone) {
      const safeBox = new THREE.Box3().setFromObject(this.safeZone);
      if (!safeBox.intersectsBox(fireBox)) {
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.fire) { ctx.scene?.remove(this.fire); this.fire = null; }
    if (this.safeZone) { ctx.scene?.remove(this.safeZone); this.safeZone = null; }
  }
}