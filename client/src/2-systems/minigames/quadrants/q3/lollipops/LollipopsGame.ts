/**
 * 2-systems/minigames/quadrants/q3/lollipops/LollipopsGame.ts
 * Game 33 — Lollipops. Catch lollipops as they fall.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0xff6600;
const LOLLIPOP_COLOR = 0xff00ff;

export class LollipopsGame implements Minigame {
  readonly id = minigameId('q1_lollipops');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private lollipops: THREE.Mesh[] = [];
  private moveX = 0;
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

    for (let i = 0; i < 12; i++) {
      const lGeo = new THREE.SphereGeometry(0.2, 12, 12);
      const lMat = new THREE.MeshLambertMaterial({ color: LOLLIPOP_COLOR });
      const lolli = new THREE.Mesh(lGeo, lMat);
      lolli.position.set((Math.random() - 0.5) * 14, 6 + i * 2, 0);
      ctx.scene.add(lolli);
      ctx.registerTeardown(lGeo);
      ctx.registerTeardown(lMat);
      this.lollipops.push(lolli);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.lollipops.length - 1; i >= 0; i--) {
      const l = this.lollipops[i];
      l.position.y -= 3 * dt;
      if (l.position.y < -2) {
        l.position.y = 8;
        l.position.x = (Math.random() - 0.5) * 14;
      }
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(l))) {
        this.scene?.remove(l);
        this.lollipops.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const l of this.lollipops) {
      ctx.scene?.remove(l);
    }
    this.lollipops = [];
  }
}