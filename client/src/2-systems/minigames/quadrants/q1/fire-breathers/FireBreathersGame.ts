/**
 * 2-systems/minigames/quadrants/q1/fire-breathers/FireBreathersGame.ts
 * Game 01 — Fire Breathers. A dragon breathes fire at targets.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const FIRE_COLOR = 0xff4500;
const TARGET_COLOR = 0x00ff00;
const DRAGON_COLOR = 0x8b4513;

export class FireBreathersGame implements Minigame {
  readonly id = minigameId('q1_fire_breathers');

  private scene: THREE.Group | null = null;
  private dragon: THREE.Mesh | null = null;
  private fire: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
  private fireActive = false;
  private fireTimer = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const dragonGeo = new THREE.BoxGeometry(1, 1, 2);
    const dragonMat = new THREE.MeshLambertMaterial({ color: DRAGON_COLOR });
    this.dragon = new THREE.Mesh(dragonGeo, dragonMat);
    this.dragon.position.set(-4, 1, 0);
    ctx.scene.add(this.dragon);
    ctx.registerTeardown(dragonGeo);
    ctx.registerTeardown(dragonMat);

    const fireGeo = new THREE.ConeGeometry(0.5, 2, 8);
    const fireMat = new THREE.MeshLambertMaterial({ color: FIRE_COLOR, transparent: true, opacity: 0.8 });
    this.fire = new THREE.Mesh(fireGeo, fireMat);
    this.fire.position.set(-2, 1, 0);
    this.fire.visible = false;
    ctx.scene.add(this.fire);
    ctx.registerTeardown(fireGeo);
    ctx.registerTeardown(fireMat);

    for (let i = 0; i < 5; i++) {
      const tGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
      const tMat = new THREE.MeshLambertMaterial({ color: TARGET_COLOR });
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(2 + i * 2, 1, (Math.random() - 0.5) * 4);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    this.fireTimer += dt;
    if (this.fireTimer > 1.0) {
      this.fireActive = !this.fireActive;
      this.fireTimer = 0;
      if (this.fire) this.fire.visible = this.fireActive;
    }

    if (this.fireActive && this.fire && this.dragon) {
      const fireBox = new THREE.Box3().setFromObject(this.fire);
      for (let i = this.targets.length - 1; i >= 0; i--) {
        const target = this.targets[i];
        const targetBox = new THREE.Box3().setFromObject(target);
        if (fireBox.intersectsBox(targetBox)) {
          this.scene?.remove(target);
          this.targets.splice(i, 1);
          this.score++;
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.dragon) { ctx.scene?.remove(this.dragon); this.dragon = null; }
    if (this.fire) { ctx.scene?.remove(this.fire); this.fire = null; }
    for (const target of this.targets) {
      ctx.scene?.remove(target);
    }
    this.targets = [];
  }
}
