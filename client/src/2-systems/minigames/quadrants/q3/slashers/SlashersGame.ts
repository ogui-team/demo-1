/**
 * 2-systems/minigames/quadrants/q3/slashers/SlashersGame.ts
 * Game 29 — Slashers. Hack enemies with a sword.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SWORD_COLOR = 0xc0c0c0;
const ENEMY_COLOR = 0xff0000;

export class SlashersGame implements Minigame {
  readonly id = minigameId('q3_slashers');

  private scene: THREE.Group | null = null;
  private sword: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const swGeo = new THREE.BoxGeometry(0.3, 1.5, 0.3);
    const swMat = new THREE.MeshLambertMaterial({ color: SWORD_COLOR });
    this.sword = new THREE.Mesh(swGeo, swMat);
    this.sword.position.set(0, 0.75, 0);
    ctx.scene.add(this.sword);
    ctx.registerTeardown(swGeo);
    ctx.registerTeardown(swMat);

    for (let i = 0; i < 10; i++) {
      const eGeo = new THREE.SphereGeometry(0.5, 12, 12);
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
    if (!this.sword) return;

    this.sword.position.x += this.moveX * 5 * dt;
    this.sword.position.z += this.moveZ * 5 * dt;
    this.sword.position.x = Math.min(Math.max(this.sword.position.x, -7), 7);
    this.sword.position.z = Math.min(Math.max(this.sword.position.z, -7), 7);

    const swordBox = new THREE.Box3().setFromObject(this.sword);
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (swordBox.intersectsBox(new THREE.Box3().setFromObject(enemy))) {
        this.scene?.remove(enemy);
        this.enemies.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.sword) { ctx.scene?.remove(this.sword); this.sword = null; }
    for (const enemy of this.enemies) {
      ctx.scene?.remove(enemy);
    }
    this.enemies = [];
  }
}