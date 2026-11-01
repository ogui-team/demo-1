/**
 * 2-systems/minigames/quadrants/q2/bubblegum-rosie/BubblegumRosieGame.ts
 * Game 23 — Bubblegum Rosie. Catch bubbles as they float by.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const ROSIE_COLOR = 0xff69b4;
const BUBBLE_COLOR = 0x00bfff;

export class BubblegumRosieGame implements Minigame {
  readonly id = minigameId('q2_bubblegum_rosie');

  private scene: THREE.Group | null = null;
  private rosie: THREE.Mesh | null = null;
  private bubbles: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const rGeo = new THREE.BoxGeometry(0.6, 0.8, 0.6);
    const rMat = new THREE.MeshLambertMaterial({ color: ROSIE_COLOR });
    this.rosie = new THREE.Mesh(rGeo, rMat);
    this.rosie.position.set(0, 0.4, 0);
    ctx.scene.add(this.rosie);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    for (let i = 0; i < 15; i++) {
      const bGeo = new THREE.SphereGeometry(0.2, 12, 12);
      const bMat = new THREE.MeshLambertMaterial({ color: BUBBLE_COLOR });
      const bubble = new THREE.Mesh(bGeo, bMat);
      bubble.position.set((Math.random() - 0.5) * 14, 6 + i * 1.5, 0);
      ctx.scene.add(bubble);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.bubbles.push(bubble);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.rosie) return;

    this.rosie.position.x += this.moveX * 4 * dt;
    this.rosie.position.x = Math.min(Math.max(this.rosie.position.x, -7), 7);

    const rosieBox = new THREE.Box3().setFromObject(this.rosie);
    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const bubble = this.bubbles[i];
      bubble.position.y -= 2.5 * dt;
      if (bubble.position.y < -2) {
        bubble.position.y = 8;
        bubble.position.x = (Math.random() - 0.5) * 14;
      }
      if (rosieBox.intersectsBox(new THREE.Box3().setFromObject(bubble))) {
        this.scene?.remove(bubble);
        this.bubbles.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.rosie) { ctx.scene?.remove(this.rosie); this.rosie = null; }
    for (const bubble of this.bubbles) {
      ctx.scene?.remove(bubble);
    }
    this.bubbles = [];
  }
}