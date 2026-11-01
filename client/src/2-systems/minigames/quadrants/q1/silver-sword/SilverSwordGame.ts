/**
 * 2-systems/minigames/quadrants/q1/silver-sword/SilverSwordGame.ts
 * Game 06 — Silver Sword. A knight slashes enemies.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const KNIGHT_COLOR = 0xc0c0c0;
const ENEMY_COLOR = 0xff0000;

export class SilverSwordGame implements Minigame {
  readonly id = minigameId('q1_silver_sword');

  private scene: THREE.Group | null = null;
  private knight: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const kGeo = new THREE.BoxGeometry(0.6, 1.2, 0.6);
    const kMat = new THREE.MeshLambertMaterial({ color: KNIGHT_COLOR });
    this.knight = new THREE.Mesh(kGeo, kMat);
    this.knight.position.set(0, 0.6, 0);
    ctx.scene.add(this.knight);
    ctx.registerTeardown(kGeo);
    ctx.registerTeardown(kMat);

    for (let i = 0; i < 8; i++) {
      const eGeo = new THREE.BoxGeometry(0.5, 1, 0.5);
      const eMat = new THREE.MeshLambertMaterial({ color: ENEMY_COLOR });
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set((Math.random() - 0.5) * 14, 0.5, (Math.random() - 0.5) * 14);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.knight) return;

    this.knight.position.x += this.moveX * 5 * dt;
    this.knight.position.z += this.moveZ * 5 * dt;
    this.knight.position.x = Math.min(Math.max(this.knight.position.x, -7), 7);
    this.knight.position.z = Math.min(Math.max(this.knight.position.z, -7), 7);

    const knightBox = new THREE.Box3().setFromObject(this.knight);
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (knightBox.intersectsBox(new THREE.Box3().setFromObject(enemy))) {
        this.scene?.remove(enemy);
        this.enemies.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.knight) { ctx.scene?.remove(this.knight); this.knight = null; }
    for (const enemy of this.enemies) {
      ctx.scene?.remove(enemy);
    }
    this.enemies = [];
  }
}
