/**
 * 2-systems/minigames/quadrants/q4/billy-bob/BillyBobGame.ts
 * Game 40 — Billy Bob. A cowboy rides across the frontier.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const COWBOY_COLOR = 0xff6600;
const TARGET_COLOR = 0x00ffff;

export class BillyBobGame implements Minigame {
  readonly id = minigameId('q4_billy_bob');

  private scene: THREE.Group | null = null;
  private cowboy: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
  private moveX = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const cGeo = new THREE.BoxGeometry(0.6, 1.2, 0.6);
    const cMat = new THREE.MeshLambertMaterial({ color: COWBOY_COLOR });
    this.cowboy = new THREE.Mesh(cGeo, cMat);
    this.cowboy.position.set(-6, 0.6, 0);
    ctx.scene.add(this.cowboy);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 5; i++) {
      const tGeo = new THREE.SphereGeometry(0.3, 12, 12);
      const tMat = new THREE.MeshLambertMaterial({ color: TARGET_COLOR });
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(2 + i * 3, 0.3, (Math.random() - 0.5) * 4);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.cowboy) return;

    this.cowboy.position.x += this.moveX * 4 * dt;
    this.cowboy.position.x = Math.min(Math.max(this.cowboy.position.x, -8), 8);

    const cowboyBox = new THREE.Box3().setFromObject(this.cowboy);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const target = this.targets[i];
      if (cowboyBox.intersectsBox(new THREE.Box3().setFromObject(target))) {
        this.scene?.remove(target);
        this.targets.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.cowboy) { ctx.scene?.remove(this.cowboy); this.cowboy = null; }
    for (const target of this.targets) {
      ctx.scene?.remove(target);
    }
    this.targets = [];
  }
}