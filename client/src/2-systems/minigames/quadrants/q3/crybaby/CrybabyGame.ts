/**
 * 2-systems/minigames/quadrants/q3/crybaby/CrybabyGame.ts
 * Game 28 — Crybaby. Catch falling tears as a sad cloud.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const CLOUD_COLOR = 0x88b8ff;
const TEAR_COLOR = 0x00aaff;

export class CrybabyGame implements Minigame {
  readonly id = minigameId('q3_crybaby');

  private scene: THREE.Group | null = null;
  private cloud: THREE.Mesh | null = null;
  private tears: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const cGeo = new THREE.SphereGeometry(0.8, 12, 12);
    const cMat = new THREE.MeshLambertMaterial({ color: CLOUD_COLOR });
    this.cloud = new THREE.Mesh(cGeo, cMat);
    this.cloud.position.set(0, 1, 0);
    ctx.scene.add(this.cloud);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 15; i++) {
      const tGeo = new THREE.SphereGeometry(0.1, 8, 8);
      const tMat = new THREE.MeshLambertMaterial({ color: TEAR_COLOR });
      const tear = new THREE.Mesh(tGeo, tMat);
      tear.position.set((Math.random() - 0.5) * 14, 5 + i * 1.5, 0);
      ctx.scene.add(tear);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.tears.push(tear);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.cloud) return;

    this.cloud.position.x += this.moveX * 4 * dt;
    this.cloud.position.x = Math.min(Math.max(this.cloud.position.x, -7), 7);

    const cloudBox = new THREE.Box3().setFromObject(this.cloud);
    for (let i = this.tears.length - 1; i >= 0; i--) {
      const tear = this.tears[i];
      tear.position.y -= 3 * dt;
      if (tear.position.y < -2) {
        tear.position.y = 8;
        tear.position.x = (Math.random() - 0.5) * 14;
      }
      if (cloudBox.intersectsBox(new THREE.Box3().setFromObject(tear))) {
        this.scene?.remove(tear);
        this.tears.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.cloud) { ctx.scene?.remove(this.cloud); this.cloud = null; }
    for (const tear of this.tears) {
      ctx.scene?.remove(tear);
    }
    this.tears = [];
  }
}