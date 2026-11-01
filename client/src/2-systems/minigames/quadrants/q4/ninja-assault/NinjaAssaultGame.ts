/**
 * 2-systems/minigames/quadrants/q4/ninja-assault/NinjaAssaultGame.ts
 * Game 50 — Ninja Assault. Fight ninjas in a dojo.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const NINJA_COLOR = 0xff0000;
const PLAYER_COLOR = 0x00ffff;

export class NinjaAssaultGame implements Minigame {
  readonly id = minigameId('q4_ninja_assault');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private ninjas: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.4, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 12; i++) {
      const nGeo = new THREE.SphereGeometry(0.4, 12, 12);
      const nMat = new THREE.MeshLambertMaterial({ color: NINJA_COLOR });
      const ninja = new THREE.Mesh(nGeo, nMat);
      ninja.position.set((Math.random() - 0.5) * 10, 0.5, (Math.random() - 0.5) * 10);
      ctx.scene.add(ninja);
      ctx.registerTeardown(nGeo);
      ctx.registerTeardown(nMat);
      this.ninjas.push(ninja);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -5), 5);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -5), 5);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.ninjas.length - 1; i >= 0; i--) {
      const ninja = this.ninjas[i];
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(ninja))) {
        this.scene?.remove(ninja);
        this.ninjas.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const ninja of this.ninjas) {
      ctx.scene?.remove(ninja);
    }
    this.ninjas = [];
  }
}