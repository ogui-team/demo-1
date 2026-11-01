/**
 * 2-systems/minigames/quadrants/q4/boss/BossGame.ts
 * Game 45 — Boss. Defeat the final boss.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const BOSS_COLOR = 0xff0000;
const PLAYER_COLOR = 0x00ffff;

export class BossGame implements Minigame {
  readonly id = minigameId('q4_boss');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private boss: THREE.Mesh | null = null;
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.6, 1.2, 0.6);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.6, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    const bGeo = new THREE.SphereGeometry(1.5, 12, 12);
    const bMat = new THREE.MeshLambertMaterial({ color: BOSS_COLOR });
    this.boss = new THREE.Mesh(bGeo, bMat);
    this.boss.position.set(0, 2, -10);
    ctx.scene.add(this.boss);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player || !this.boss) return;

    this.boss.position.z += dt * 1;
    this.boss.position.x += this.moveX * 0.5 * dt;

    const playerBox = new THREE.Box3().setFromObject(this.player!);
    const bossBox = new THREE.Box3().setFromObject(this.boss);
    if (playerBox.intersectsBox(bossBox)) {
      this.score++;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    if (this.boss) { ctx.scene?.remove(this.boss); this.boss = null; }
  }
}