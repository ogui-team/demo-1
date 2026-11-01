/**
 * 2-systems/minigames/quadrants/q4/manchester/ManchesterGame.ts
 * Game 44 — Manchester. Kick the ball past the goalie.
 * Aim/kick: arrows/WASD. Shoot: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class ManchesterGame implements Minigame {
  readonly id = minigameId('q4_manchester');

  private scene: THREE.Group | null = null;
  private goalie: THREE.Mesh | null = null;
  private ball: THREE.Mesh | null = null;
  private kickTimer = 0;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(24, 16);
    const floorMat = ghostMat(PALETTE.neonGreen, 0.2);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const gGeo = new THREE.BoxGeometry(1.4, 1.6, 0.4);
    const gMat = glowMaterial(PALETTE.neonCyan, 1);
    this.goalie = new THREE.Mesh(gGeo, gMat);
    this.goalie.position.set(0, 0.8, -7);
    ctx.scene.add(this.goalie);
    ctx.registerTeardown(gGeo);
    ctx.registerTeardown(gMat);

    const bGeo = new THREE.SphereGeometry(0.25, 12, 12);
    const bMat = mat(PALETTE.neonOrange);
    this.ball = new THREE.Mesh(bGeo, bMat);
    this.ball.position.set(0, 0.35, 5);
    ctx.scene.add(this.ball);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.goalie) {
      this.goalie.position.x = Math.sin(this.time * 2) * 2.5;
      spin(this.goalie, dt, 1);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.kickTimer <= 0 && this.ball) {
      this.kickTimer = 1;
    }
    if (this.kickTimer > 0) {
      this.kickTimer -= dt;
      if (this.ball) {
        this.ball.position.z -= 10 * dt;
        this.ball.position.y = 0.35 + Math.sin(this.kickTimer * 8) * 0.4;
        if (this.ball.position.z < -8) {
          this.ball.position.set(0, 0.35, 5);
          this.ball.position.x = 0;
          this.kickTimer = 0;
          this.score++;
        }
      }
    }

    if (this.ball && this.goalie) {
      const gbox = new THREE.Box3().setFromObject(this.goalie);
      const bbox = new THREE.Box3().setFromObject(this.ball);
      if (gbox.intersectsBox(bbox) && this.ball.position.z < -6) {
        this.ball.position.set(0, 0.35, 5);
        this.ball.position.x = 0;
        this.kickTimer = 0;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.goalie) { ctx.scene?.remove(this.goalie); this.goalie = null; }
    if (this.ball) { ctx.scene?.remove(this.ball); this.ball = null; }
  }
}
