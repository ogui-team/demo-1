/**
 * 2-systems/minigames/quadrants/q3/fuzz-power/FuzzPowerGame.ts
 * Game 31 — Fuzz Power. Zap enemies with electric fuzz.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0x00ffff;
const ENEMY_COLOR = 0xff00ff;

export class FuzzPowerGame implements Minigame {
  readonly id = minigameId('q3_fuzz_power');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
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

    for (let i = 0; i < 8; i++) {
      const eGeo = new THREE.SphereGeometry(0.4, 12, 12);
      const eMat = new THREE.MeshLambertMaterial({ color: ENEMY_COLOR });
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set((Math.random() - 0.5) * 12, 0.5, (Math.random() - 0.5) * 12);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -6), 6);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -6), 6);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(enemy))) {
        this.scene?.remove(enemy);
        this.enemies.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const enemy of this.enemies) {
      ctx.scene?.remove(enemy);
    }
    this.enemies = [];
  }
}