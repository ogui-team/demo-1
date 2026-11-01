/**
 * 2-systems/minigames/quadrants/q1/dam-busters/DamBustersGame.ts
 * Game 11 — Dam Busters. Drop bombs on a dam.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLANE_COLOR = 0x0000ff;
const BOMB_COLOR = 0x000000;
const DAM_COLOR = 0x0000ff;

export class DamBustersGame implements Minigame {
  readonly id = minigameId('q1_dam_busters');

  private scene: THREE.Group | null = null;
  private plane: THREE.Mesh | null = null;
  private bombs: THREE.Mesh[] = [];
  private dam: THREE.Mesh | null = null;
  private planeX = -8;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.8, 0.4, 1.2);
    const pMat = new THREE.MeshLambertMaterial({ color: PLANE_COLOR });
    this.plane = new THREE.Mesh(pGeo, pMat);
    this.plane.position.set(-8, 3, 0);
    ctx.scene.add(this.plane);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    const dGeo = new THREE.BoxGeometry(12, 2, 0.4);
    const dMat = new THREE.MeshLambertMaterial({ color: DAM_COLOR });
    this.dam = new THREE.Mesh(dGeo, dMat);
    this.dam.position.set(0, 0, 0);
    ctx.scene.add(this.dam);
    ctx.registerTeardown(dGeo);
    ctx.registerTeardown(dMat);
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.plane) return;

    this.planeX += dt * 4;
    if (this.planeX > 8) this.planeX = -8;
    this.plane.position.set(this.planeX, 3, 0);

    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const bomb = this.bombs[i];
      bomb.position.y -= 6 * dt;
      if (bomb.position.y < 0) {
        this.scene?.remove(bomb);
        this.bombs.splice(i, 1);
        if (this.dam) {
          const damBox = new THREE.Box3().setFromObject(this.dam);
          const bombBox = new THREE.Box3().setFromObject(bomb);
          if (damBox.intersectsBox(bombBox)) {
            this.score++;
          }
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.plane) { ctx.scene?.remove(this.plane); this.plane = null; }
    if (this.dam) { ctx.scene?.remove(this.dam); this.dam = null; }
    for (const bomb of this.bombs) {
      ctx.scene?.remove(bomb);
    }
    this.bombs = [];
  }
}
