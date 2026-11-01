/**
 * 2-systems/minigames/quadrants/q4/time-warp-tickers/TimeWarpTickersGame.ts
 * Game 48 — Time Warp Tickers. Navigate through time portals.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0x00ffff;
const PORTAL_COLOR = 0xff00ff;

export class TimeWarpTickersGame implements Minigame {
  readonly id = minigameId('q4_time_warp_tickers');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private portals: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.SphereGeometry(0.3, 12, 12);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.3, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 8; i++) {
      const poGeo = new THREE.TorusGeometry(1, 0.3, 8, 16);
      const poMat = new THREE.MeshLambertMaterial({ color: PORTAL_COLOR });
      const portal = new THREE.Mesh(poGeo, poMat);
      portal.position.set((Math.random() - 0.5) * 8, 0.5, -3 - i * 2);
      portal.rotation.x = Math.PI / 2;
      ctx.scene.add(portal);
      ctx.registerTeardown(poGeo);
      ctx.registerTeardown(poMat);
      this.portals.push(portal);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -5), 5);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -5), -2);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (const portal of this.portals) {
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(portal))) {
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const portal of this.portals) {
      ctx.scene?.remove(portal);
    }
    this.portals = [];
  }
}