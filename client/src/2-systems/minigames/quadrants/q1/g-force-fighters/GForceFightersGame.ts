/**
 * 2-systems/minigames/quadrants/q1/g-force-fighters/GForceFightersGame.ts
 * Game 04 — G-Force Fighters. A jet fights enemy planes.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const JET_COLOR = 0x0000ff;
const ENEMY_COLOR = 0xff0000;

export class GForceFightersGame implements Minigame {
  readonly id = minigameId('q1_g_force_fighters');

  private scene: THREE.Group | null = null;
  private jet: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const jetGeo = new THREE.ConeGeometry(0.4, 1, 4);
    const jetMat = new THREE.MeshLambertMaterial({ color: JET_COLOR });
    this.jet = new THREE.Mesh(jetGeo, jetMat);
    this.jet.position.set(0, 1, 0);
    this.jet.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.jet);
    ctx.registerTeardown(jetGeo);
    ctx.registerTeardown(jetMat);

    for (let i = 0; i < 6; i++) {
      const eGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
      const eMat = new THREE.MeshLambertMaterial({ color: ENEMY_COLOR });
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set((Math.random() - 0.5) * 14, 2 + i * 3, 0);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.jet) return;

    this.jet.position.x += this.moveX * 7 * dt;
    this.jet.position.x = Math.min(Math.max(this.jet.position.x, -6), 6);

    const jetBox = new THREE.Box3().setFromObject(this.jet);
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      enemy.position.y -= 3 * dt;
      if (enemy.position.y < -2) {
        enemy.position.y = 10;
        enemy.position.x = (Math.random() - 0.5) * 14;
      }
      if (new THREE.Box3().setFromObject(enemy).intersectsBox(jetBox)) {
        this.scene?.remove(enemy);
        this.enemies.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.jet) { ctx.scene?.remove(this.jet); this.jet = null; }
    for (const enemy of this.enemies) {
      ctx.scene?.remove(enemy);
    }
    this.enemies = [];
  }
}
