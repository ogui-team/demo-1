/**
 * 2-systems/minigames/quadrants/q2/sharks/SharksGame.ts
 * Game 15 — Sharks. Avoid sharks in the ocean.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const SHARK_COLOR = 0xff6666;
const PLAYER_COLOR = 0x0066ff;

export class SharksGame implements Minigame {
  readonly id = minigameId('q2_sharks');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private sharks: THREE.Mesh[] = [];
  private moveX = 0;
  private gameOver = false;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 6; i++) {
      const sGeo = new THREE.SphereGeometry(0.5, 12, 12);
      const sMat = new THREE.MeshLambertMaterial({ color: SHARK_COLOR });
      const shark = new THREE.Mesh(sGeo, sMat);
      shark.position.set((Math.random() - 0.5) * 12, 0, (Math.random() - 0.5) * 10 - 5);
      ctx.scene.add(shark);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.sharks.push(shark);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (this.gameOver || !this.player) return;

    this.player.position.x += this.moveX * 5 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -6), 6);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (const shark of this.sharks) {
      shark.position.z -= 3 * dt;
      if (shark.position.z < -6) {
        shark.position.z = 6;
        shark.position.x = (Math.random() - 0.5) * 12;
      }
      if (new THREE.Box3().setFromObject(shark).intersectsBox(playerBox)) {
        this.gameOver = true;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const shark of this.sharks) {
      ctx.scene?.remove(shark);
    }
    this.sharks = [];
  }
}