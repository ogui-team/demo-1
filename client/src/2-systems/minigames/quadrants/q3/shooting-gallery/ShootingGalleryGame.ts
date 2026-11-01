/**
 * 2-systems/minigames/quadrants/q3/shooting-gallery/ShootingGalleryGame.ts
 * Game 32 — Shooting Gallery. Shoot targets with a crosshair.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const CROSSHAIR_COLOR = 0xff0000;
const TARGET_COLOR = 0x00ff00;

export class ShootingGalleryGame implements Minigame {
  readonly id = minigameId('q3_shooting_gallery');

  private scene: THREE.Group | null = null;
  private crosshair: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const cGeo = new THREE.CircleGeometry(0.2, 8);
    const cMat = new THREE.MeshLambertMaterial({ color: CROSSHAIR_COLOR, side: THREE.DoubleSide });
    this.crosshair = new THREE.Mesh(cGeo, cMat);
    this.crosshair.position.set(0, 0, -5);
    ctx.scene.add(this.crosshair);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 10; i++) {
      const tGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
      const tMat = new THREE.MeshLambertMaterial({ color: TARGET_COLOR });
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6, -5);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.crosshair) return;

    this.crosshair.position.set(
      (Math.random() - 0.5) * 2,
      (Math.random() - 0.5) * 2,
      -5
    );

    const crosshairBox = new THREE.Box3().setFromObject(this.crosshair);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const target = this.targets[i];
      if (crosshairBox.intersectsBox(new THREE.Box3().setFromObject(target))) {
        this.scene?.remove(target);
        this.targets.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.crosshair) { ctx.scene?.remove(this.crosshair); this.crosshair = null; }
    for (const target of this.targets) {
      ctx.scene?.remove(target);
    }
    this.targets = [];
  }
}