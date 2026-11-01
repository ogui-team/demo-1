/**
 * 2-systems/minigames/quadrants/q1/illuminator/IlluminatorGame.ts
 * Game 03 — Illuminator. A light moves across a dark scene revealing objects.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

export class IlluminatorGame implements Minigame {
  readonly id = minigameId('q1_illuminator');

  private scene: THREE.Group | null = null;
  private light: THREE.PointLight | null = null;
  private objects: THREE.Mesh[] = [];
  private lightX = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const ambient = new THREE.AmbientLight(0x404040, 0.2);
    ctx.scene.add(ambient);
    ctx.registerTeardown(ambient);

    this.light = new THREE.PointLight(0xffff00, 2, 10);
    this.light.position.set(0, 2, 0);
    ctx.scene.add(this.light);
    ctx.registerTeardown(this.light);

    for (let i = 0; i < 10; i++) {
      const geo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
      const mat = new THREE.MeshLambertMaterial({ color: 0x00ff00 });
      const obj = new THREE.Mesh(geo, mat);
      obj.position.set((Math.random() - 0.5) * 16, 1, (Math.random() - 0.5) * 16);
      ctx.scene.add(obj);
      ctx.registerTeardown(geo);
      ctx.registerTeardown(mat);
      this.objects.push(obj);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    this.lightX += dt * 2;
    if (this.lightX > 16) this.lightX = -16;
    if (this.light) this.light.position.set(this.lightX, 2, 0);
  }

  teardown(ctx: MinigameContext): void {
    if (this.light) { ctx.scene?.remove(this.light); this.light = null; }
    for (const obj of this.objects) {
      ctx.scene?.remove(obj);
    }
    this.objects = [];
  }
}
