/**
 * 2-systems/minigames/quadrants/q2/meong/MeongGame.ts
 * Game 19 — Meong. Catch falling objects as a cat.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const CAT_COLOR = 0xff6600;
const OBJECT_COLOR = 0xffd700;

export class MeongGame implements Minigame {
  readonly id = minigameId('q1_meong');

  private scene: THREE.Group | null = null;
  private cat: THREE.Mesh | null = null;
  private objects: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const cGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    const cMat = new THREE.MeshLambertMaterial({ color: CAT_COLOR });
    this.cat = new THREE.Mesh(cGeo, cMat);
    this.cat.position.set(0, 0.25, 0);
    ctx.scene.add(this.cat);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 10; i++) {
      const oGeo = new THREE.SphereGeometry(0.3, 12, 12);
      const oMat = new THREE.MeshLambertMaterial({ color: OBJECT_COLOR });
      const obj = new THREE.Mesh(oGeo, oMat);
      obj.position.set((Math.random() - 0.5) * 14, 6 + i * 2, 0);
      ctx.scene.add(obj);
      ctx.registerTeardown(oGeo);
      ctx.registerTeardown(oMat);
      this.objects.push(obj);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.cat) return;

    this.cat.position.x += this.moveX * 5 * dt;
    this.cat.position.x = Math.min(Math.max(this.cat.position.x, -7), 7);

    const catBox = new THREE.Box3().setFromObject(this.cat);
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const obj = this.objects[i];
      obj.position.y -= 3 * dt;
      if (obj.position.y < -2) {
        obj.position.y = 8;
        obj.position.x = (Math.random() - 0.5) * 14;
      }
      if (catBox.intersectsBox(new THREE.Box3().setFromObject(obj))) {
        this.scene?.remove(obj);
        this.objects.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.cat) { ctx.scene?.remove(this.cat); this.cat = null; }
    for (const obj of this.objects) {
      ctx.scene?.remove(obj);
    }
    this.objects = [];
  }
}