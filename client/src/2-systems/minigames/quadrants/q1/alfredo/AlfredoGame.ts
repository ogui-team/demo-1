/**
 * 2-systems/minigames/quadrants/q1/alfredo/AlfredoGame.ts
 * Game 09 — Alfredo and the Fettucini. Catch falling pasta.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0xffa500;
const PASTA_COLOR = 0xffe4b5;

export class AlfredoGame implements Minigame {
  readonly id = minigameId('q1_alfredo');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private pasta: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.8, 0.4, 0.8);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.2, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 10; i++) {
      const fGeo = new THREE.CylinderGeometry(0.2, 0.2, 1, 8);
      const fMat = new THREE.MeshLambertMaterial({ color: PASTA_COLOR });
      const f = new THREE.Mesh(fGeo, fMat);
      f.position.set((Math.random() - 0.5) * 14, 6 + i * 2, 0);
      ctx.scene.add(f);
      ctx.registerTeardown(fGeo);
      ctx.registerTeardown(fMat);
      this.pasta.push(f);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 5 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.pasta.length - 1; i >= 0; i--) {
      const f = this.pasta[i];
      f.position.y -= 3 * dt;
      if (f.position.y < -2) {
        f.position.y = 8;
        f.position.x = (Math.random() - 0.5) * 14;
      }
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(f))) {
        this.scene?.remove(f);
        this.pasta.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const f of this.pasta) {
      ctx.scene?.remove(f);
    }
    this.pasta = [];
  }
}
