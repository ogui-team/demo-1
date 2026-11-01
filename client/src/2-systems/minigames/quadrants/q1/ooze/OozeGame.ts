/**
 * 2-systems/minigames/quadrants/q1/ooze/OozeGame.ts
 * Game 05 — Ooze. A blob absorbs smaller blobs to grow.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0x00ff00;
const FOOD_COLOR = 0x0000ff;

export class OozeGame implements Minigame {
  readonly id = minigameId('q1_ooze');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private food: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private size = 0.8;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const playerGeo = new THREE.SphereGeometry(this.size, 16, 16);
    const playerMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(playerGeo, playerMat);
    this.player.position.set(0, this.size, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(playerGeo);
    ctx.registerTeardown(playerMat);

    for (let i = 0; i < 12; i++) {
      const fGeo = new THREE.SphereGeometry(0.3, 12, 12);
      const fMat = new THREE.MeshLambertMaterial({ color: FOOD_COLOR });
      const f = new THREE.Mesh(fGeo, fMat);
      f.position.set((Math.random() - 0.5) * 14, 0.3, (Math.random() - 0.5) * 14);
      ctx.scene.add(f);
      ctx.registerTeardown(fGeo);
      ctx.registerTeardown(fMat);
      this.food.push(f);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 5 * dt;
    this.player.position.z += this.moveZ * 5 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.food.length - 1; i >= 0; i--) {
      const f = this.food[i];
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(f))) {
        this.scene?.remove(f);
        this.food.splice(i, 1);
        this.size += 0.05;
        if (this.player) {
          this.player.scale.setScalar(1 + this.size * 0.2);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const f of this.food) {
      ctx.scene?.remove(f);
    }
    this.food = [];
  }
}
