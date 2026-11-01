/**
 * 2-systems/minigames/quadrants/q1/jupiter-scope/JupiterScopeGame.ts
 * Game 08 — Jupiter Scope. Shoot targets in a 3D gallery.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const RETICLE_COLOR = 0xff0000;
const TARGET_COLOR = 0x00ff00;

export class JupiterScopeGame implements Minigame {
  readonly id = minigameId('q1_jupiter_scope');

  private scene: THREE.Group | null = null;
  private reticle: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
  private reticleX = 0;
  private reticleY = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const rGeo = new THREE.RingGeometry(0.2, 0.3, 16);
    const rMat = new THREE.MeshLambertMaterial({ color: RETICLE_COLOR, side: THREE.DoubleSide });
    this.reticle = new THREE.Mesh(rGeo, rMat);
    this.reticle.position.set(0, 0, -5);
    ctx.scene.add(this.reticle);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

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
    if (!this.reticle) return;

    this.reticleX += dt * 1.5;
    this.reticleY = Math.sin(this.reticleX) * 2;
    this.reticle.position.set(this.reticleX - 3, this.reticleY, -5);

    const reticleBox = new THREE.Box3().setFromObject(this.reticle);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const target = this.targets[i];
      if (reticleBox.intersectsBox(new THREE.Box3().setFromObject(target))) {
        this.scene?.remove(target);
        this.targets.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.reticle) { ctx.scene?.remove(this.reticle); this.reticle = null; }
    for (const target of this.targets) {
      ctx.scene?.remove(target);
    }
    this.targets = [];
  }
}
