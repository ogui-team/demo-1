/**
 * 2-systems/minigames/quadrants/q2/chill-out/ChillOutGame.ts
 * Game 14 — Chill Out. A relaxing ice-skating game.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SKATER_COLOR = 0x00ffff;
const ICE_COLOR = 0x88ffff;

export class ChillOutGame implements Minigame {
  readonly id = minigameId('q1_chill_out');

  private scene: THREE.Group | null = null;
  private skater: THREE.Mesh | null = null;
  private ice: THREE.Mesh | null = null;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const iceGeo = new THREE.PlaneGeometry(20, 20);
    const iceMat = new THREE.MeshLambertMaterial({ color: ICE_COLOR, side: THREE.DoubleSide });
    this.ice = new THREE.Mesh(iceGeo, iceMat);
    this.ice.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.ice);
    ctx.registerTeardown(iceGeo);
    ctx.registerTeardown(iceMat);

    const skaterGeo = new THREE.BoxGeometry(0.6, 0.4, 0.6);
    const skaterMat = new THREE.MeshLambertMaterial({ color: SKATER_COLOR });
    this.skater = new THREE.Mesh(skaterGeo, skaterMat);
    this.skater.position.set(0, 0.2, 0);
    ctx.scene.add(this.skater);
    ctx.registerTeardown(skaterGeo);
    ctx.registerTeardown(skaterMat);
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.skater) return;

    this.skater.position.x += dt * 3;
    this.skater.position.x = Math.min(Math.max(this.skater.position.x, -9), 9);

    const skaterBox = new THREE.Box3().setFromObject(this.skater);
    // Check for score zones
    if (Math.abs(this.skater.position.x) > 8) {
      this.score++;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.skater) { ctx.scene?.remove(this.skater); this.skater = null; }
    if (this.ice) { ctx.scene?.remove(this.ice); this.ice = null; }
  }
}