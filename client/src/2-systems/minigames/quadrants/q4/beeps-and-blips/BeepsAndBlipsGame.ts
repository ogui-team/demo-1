/**
 * 2-systems/minigames/quadrants/q4/beeps-and-blips/BeepsAndBlipsGame.ts
 * Game 43 — Beeps and Blips. Catch falling electronic items.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0xff6600;
const ITEM_COLOR = 0x00ffff;

export class BeepsAndBlipsGame implements Minigame {
  readonly id = minigameId('q4_beeps_and_blips');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private items: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.25, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 15; i++) {
      const iGeo = new THREE.SphereGeometry(0.2, 12, 12);
      const iMat = new THREE.MeshLambertMaterial({ color: ITEM_COLOR });
      const item = new THREE.Mesh(iGeo, iMat);
      item.position.set((Math.random() - 0.5) * 14, 5 + i * 1.5, 0);
      ctx.scene.add(item);
      ctx.registerTeardown(iGeo);
      ctx.registerTeardown(iMat);
      this.items.push(item);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      item.position.y -= 3 * dt;
      if (item.position.y < -2) {
        item.position.y = 8;
        item.position.x = (Math.random() - 0.5) * 14;
      }
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(item))) {
        this.scene?.remove(item);
        this.items.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const item of this.items) {
      ctx.scene?.remove(item);
    }
    this.items = [];
  }
}