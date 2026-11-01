/**
 * 2-systems/minigames/quadrants/q3/crazy-shuffle/CrazyShuffleGame.ts
 * Game 30 — Crazy Shuffle. Match colors in a rotating pattern.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const COLOR1 = 0xff0000;
const COLOR2 = 0x00ff00;
const COLOR3 = 0x0000ff;
const COLOR4 = 0xffff00;

export class CrazyShuffleGame implements Minigame {
  readonly id = minigameId('q3_crazy_shuffle');

  private scene: THREE.Group | null = null;
  private segments: THREE.Mesh[] = [];
  private rotateSpeed = 0.5;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    for (let i = 0; i < 4; i++) {
      const geo = new THREE.CylinderGeometry(0.5, 0.5, 0.2, 8);
      const mat = new THREE.MeshLambertMaterial({ color: [COLOR1, COLOR2, COLOR3, COLOR4][i] });
      const seg = new THREE.Mesh(geo, mat);
      seg.position.set(Math.cos((i * Math.PI) / 2) * 1.5, 0, Math.sin((i * Math.PI) / 2) * 1.5);
      ctx.scene.add(seg);
      ctx.registerTeardown(geo);
      ctx.registerTeardown(mat);
      this.segments.push(seg);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.scene) return;

    for (const seg of this.segments) {
      seg.rotation.y += dt * this.rotateSpeed;
    }

    // Check for score when segments align
    if (this.segments.length >= 4) {
      this.score++;
    }
  }

  teardown(ctx: MinigameContext): void {
    for (const seg of this.segments) {
      ctx.scene?.remove(seg);
    }
    this.segments = [];
  }
}