/**
 * 2-systems/minigames/quadrants/q2/megalonia/MegaloniaGame.ts
 * Game 16 — Megalonia. Battle monsters in a fantasy arena.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0xff6600;
const MONSTER_COLOR = 0xff00ff;

export class MegaloniaGame implements Minigame {
  readonly id = minigameId('q1_megalonia');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private monsters: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.35, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 8; i++) {
      const mGeo = new THREE.SphereGeometry(0.5, 12, 12);
      const mMat = new THREE.MeshLambertMaterial({ color: MONSTER_COLOR });
      const monster = new THREE.Mesh(mGeo, mMat);
      monster.position.set((Math.random() - 0.5) * 14, 0.5, (Math.random() - 0.5) * 14);
      ctx.scene.add(monster);
      ctx.registerTeardown(mGeo);
      ctx.registerTeardown(mMat);
      this.monsters.push(monster);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.monsters.length - 1; i >= 0; i--) {
      const monster = this.monsters[i];
      monster.position.x += (Math.random() - 0.5) * 2 * dt;
      monster.position.z += (Math.random() - 0.5) * 2 * dt;
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(monster))) {
        this.scene?.remove(monster);
        this.monsters.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const monster of this.monsters) {
      ctx.scene?.remove(monster);
    }
    this.monsters = [];
  }
}