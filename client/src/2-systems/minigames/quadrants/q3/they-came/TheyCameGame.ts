/**
 * 2-systems/minigames/quadrants/q3/they-came/TheyCameGame.ts
 * Game 38 — They Came… Aliens invade!
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const ALIEN_COLOR = 0x00ffff;
const INVADER_COLOR = 0xff00ff;

export class TheyCameGame implements Minigame {
  readonly id = minigameId('q3_they_came');

  private scene: THREE.Group | null = null;
  private invader: THREE.Mesh | null = null;
  private aliens: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const iGeo = new THREE.SphereGeometry(0.5, 12, 12);
    const iMat = new THREE.MeshLambertMaterial({ color: INVADER_COLOR });
    this.invader = new THREE.Mesh(iGeo, iMat);
    this.invader.position.set(0, 0.5, -8);
    ctx.scene.add(this.invader);
    ctx.registerTeardown(iGeo);
    ctx.registerTeardown(iMat);

    for (let i = 0; i < 12; i++) {
      const aGeo = new THREE.SphereGeometry(0.3, 12, 12);
      const aMat = new THREE.MeshLambertMaterial({ color: ALIEN_COLOR });
      const alien = new THREE.Mesh(aGeo, aMat);
      alien.position.set((Math.random() - 0.5) * 12, 0.3, -4 - i * 2);
      ctx.scene.add(alien);
      ctx.registerTeardown(aGeo);
      ctx.registerTeardown(aMat);
      this.aliens.push(alien);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.invader) return;

    this.invader.position.z += dt * 3;
    this.invader.position.x += (Math.random() - 0.5) * 2 * dt;
    this.invader.position.z = Math.min(Math.max(this.invader.position.z, -12), -4);

    const invaderBox = new THREE.Box3().setFromObject(this.invader);
    for (let i = this.aliens.length - 1; i >= 0; i--) {
      const alien = this.aliens[i];
      alien.position.z += dt * 3;
      if (alien.position.z > 1) {
        this.scene?.remove(alien);
        this.aliens.splice(i, 1);
        this.score++;
      } else if (invaderBox.intersectsBox(new THREE.Box3().setFromObject(alien))) {
        this.scene?.remove(alien);
        this.aliens.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.invader) { ctx.scene?.remove(this.invader); this.invader = null; }
    for (const alien of this.aliens) {
      ctx.scene?.remove(alien);
    }
    this.aliens = [];
  }
}