/**
 * 2-systems/minigames/quadrants/q1/operation-full-moon/OperationFullMoonGame.ts
 * Game 10 — Operation Full-Moon. Defend the moon base.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const BASE_COLOR = 0x808080;
const ENEMY_COLOR = 0xff0000;

export class OperationFullMoonGame implements Minigame {
  readonly id = minigameId('q1_operation_full_moon');

  private scene: THREE.Group | null = null;
  private base: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const bGeo = new THREE.BoxGeometry(2, 1, 2);
    const bMat = new THREE.MeshLambertMaterial({ color: BASE_COLOR });
    this.base = new THREE.Mesh(bGeo, bMat);
    this.base.position.set(0, 0.5, 0);
    ctx.scene.add(this.base);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);

    for (let i = 0; i < 8; i++) {
      const eGeo = new THREE.SphereGeometry(0.4, 12, 12);
      const eMat = new THREE.MeshLambertMaterial({ color: ENEMY_COLOR });
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set((Math.random() - 0.5) * 16, 4 + i * 3, 0);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.base) return;

    const baseBox = new THREE.Box3().setFromObject(this.base);
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      enemy.position.y -= 2.5 * dt;
      if (enemy.position.y < -2) {
        enemy.position.y = 10;
        enemy.position.x = (Math.random() - 0.5) * 16;
      }
      if (baseBox.intersectsBox(new THREE.Box3().setFromObject(enemy))) {
        this.scene?.remove(enemy);
        this.enemies.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.base) { ctx.scene?.remove(this.base); this.base = null; }
    for (const enemy of this.enemies) {
      ctx.scene?.remove(enemy);
    }
    this.enemies = [];
  }
}
