/**
 * 2-systems/minigames/quadrants/q1/haunted-halls/HauntedHallsGame.ts
 * Game 13 — Haunted Halls of Wentworth. Escape the ghosts.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0xffffff;
const GHOST_COLOR = 0x00ffff;

export class HauntedHallsGame implements Minigame {
  readonly id = minigameId('q1_haunted_halls');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private ghosts: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.5, 1, 0.5);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.5, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 6; i++) {
      const gGeo = new THREE.SphereGeometry(0.4, 12, 12);
      const gMat = new THREE.MeshLambertMaterial({ color: GHOST_COLOR });
      const ghost = new THREE.Mesh(gGeo, gMat);
      ghost.position.set((Math.random() - 0.5) * 14, 0.4, (Math.random() - 0.5) * 14);
      ctx.scene.add(ghost);
      ctx.registerTeardown(gGeo);
      ctx.registerTeardown(gMat);
      this.ghosts.push(ghost);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.ghosts.length - 1; i >= 0; i--) {
      const ghost = this.ghosts[i];
      ghost.position.x += (Math.random() - 0.5) * 2 * dt;
      ghost.position.z += (Math.random() - 0.5) * 2 * dt;
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(ghost))) {
        this.scene?.remove(ghost);
        this.ghosts.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const ghost of this.ghosts) {
      ctx.scene?.remove(ghost);
    }
    this.ghosts = [];
  }
}
