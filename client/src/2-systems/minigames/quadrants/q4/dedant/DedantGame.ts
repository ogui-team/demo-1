/**
 * 2-systems/minigames/quadrants/q4/dedant/DedantGame.ts
 * Game 46 — Dedant. Puzzle game - match shapes.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0x00ffff;
const SHAPE_COLOR = 0xff6600;

export class DedantGame implements Minigame {
  readonly id = minigameId('q4_dedant');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private shapes: THREE.Mesh[] = [];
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

    for (let i = 0; i < 10; i++) {
      const sGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
      const sMat = new THREE.MeshLambertMaterial({ color: SHAPE_COLOR });
      const shape = new THREE.Mesh(sGeo, sMat);
      shape.position.set((Math.random() - 0.5) * 12, 0.2, (Math.random() - 0.5) * 12);
      ctx.scene.add(shape);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.shapes.push(shape);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
        this.player.position.z += this.moveX * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -6), 6);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -6), 6);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.shapes.length - 1; i >= 0; i--) {
      const shape = this.shapes[i];
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(shape))) {
        this.scene?.remove(shape);
        this.shapes.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const shape of this.shapes) {
      ctx.scene?.remove(shape);
    }
    this.shapes = [];
  }
}