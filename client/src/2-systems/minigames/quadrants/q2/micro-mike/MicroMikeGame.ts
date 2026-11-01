/**
 * 2-systems/minigames/quadrants/q2/micro-mike/MicroMikeGame.ts
 * Game 24 — Micro Mike. A tiny adventurer collects coins.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const MIKE_COLOR = 0x00ffff;
const COIN_COLOR = 0xffd700;

export class MicroMikeGame implements Minigame {
  readonly id = minigameId('q1_micro_mike');

  private scene: THREE.Group | null = null;
  private mike: THREE.Mesh | null = null;
  private coins: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const mGeo = new THREE.BoxGeometry(0.4, 0.6, 0.4);
    const mMat = new THREE.MeshLambertMaterial({ color: MIKE_COLOR });
    this.mike = new THREE.Mesh(mGeo, mMat);
    this.mike.position.set(0, 0.3, 0);
    ctx.scene.add(this.mike);
    ctx.registerTeardown(mGeo);
    ctx.registerTeardown(mMat);

    for (let i = 0; i < 20; i++) {
      const cGeo = new THREE.SphereGeometry(0.15, 12, 12);
      const cMat = new THREE.MeshLambertMaterial({ color: COIN_COLOR });
      const coin = new THREE.Mesh(cGeo, cMat);
      coin.position.set((Math.random() - 0.5) * 14, 0.2, (Math.random() - 0.5) * 14);
      ctx.scene.add(coin);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
      this.coins.push(coin);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.mike) return;

    this.mike.position.x += this.moveX * 4 * dt;
    this.mike.position.z += this.moveZ * 4 * dt;
    this.mike.position.x = Math.min(Math.max(this.mike.position.x, -7), 7);
    this.mike.position.z = Math.min(Math.max(this.mike.position.z, -7), 7);

    const mikeBox = new THREE.Box3().setFromObject(this.mike);
    for (let i = this.coins.length - 1; i >= 0; i--) {
      const coin = this.coins[i];
      if (mikeBox.intersectsBox(new THREE.Box3().setFromObject(coin))) {
        this.scene?.remove(coin);
        this.coins.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.mike) { ctx.scene?.remove(this.mike); this.mike = null; }
    for (const coin of this.coins) {
      ctx.scene?.remove(coin);
    }
    this.coins = [];
  }
}