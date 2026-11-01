/**
 * 2-systems/minigames/quadrants/q3/sombreros/SombrerosGame.ts
 * Game 35 — Sombreros. Collect falling sombreros.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0xffa500;
const SOMBRERO_COLOR = 0xff6600;

export class SombrerosGame implements Minigame {
  readonly id = minigameId('q3_sombreros');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private sombreros: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.6, 0.4, 0.6);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.2, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 15; i++) {
      const sGeo = new THREE.SphereGeometry(0.3, 12, 12);
      const sMat = new THREE.MeshLambertMaterial({ color: SOMBRERO_COLOR });
      const sombrero = new THREE.Mesh(sGeo, sMat);
      sombrero.position.set((Math.random() - 0.5) * 14, 6 + i * 1.5, 0);
      ctx.scene.add(sombrero);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.sombreros.push(sombrero);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.sombreros.length - 1; i >= 0; i--) {
      const s = this.sombreros[i];
      s.position.y -= 2.5 * dt;
      if (s.position.y < -2) {
        s.position.y = 8;
        s.position.x = (Math.random() - 0.5) * 14;
      }
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(s))) {
        this.scene?.remove(s);
        this.sombreros.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const s of this.sombreros) {
      ctx.scene?.remove(s);
    }
    this.sombreros = [];
  }
}