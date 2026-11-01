/**
 * 2-systems/minigames/quadrants/q4/manchester/ManchesterGame.ts
 * Game 44 — Manchester. Football game - score goals.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const GOALIE_COLOR = 0x00ffff;
const BALL_COLOR = 0xff6600;

export class ManchesterGame implements Minigame {
  readonly id = minigameId('q4_manchester');

  private scene: THREE.Group | null = null;
  private goalie: THREE.Mesh | null = null;
  private ball: THREE.Mesh | null = null;
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const gGeo = new THREE.BoxGeometry(1, 1.5, 1);
    const gMat = new THREE.MeshLambertMaterial({ color: GOALIE_COLOR });
    this.goalie = new THREE.Mesh(gGeo, gMat);
    this.goalie.position.set(0, 0.75, -8);
    ctx.scene.add(this.goalie);
    ctx.registerTeardown(gGeo);
    ctx.registerTeardown(gMat);

    const bGeo = new THREE.SphereGeometry(0.3, 12, 12);
    const bMat = new THREE.MeshLambertMaterial({ color: BALL_COLOR });
    this.ball = new THREE.Mesh(bGeo, bMat);
    this.ball.position.set(0, 0.3, -5);
    ctx.scene.add(this.ball);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.goalie) return;
    if (!this.ball) return;

    this.ball.position.z -= dt * 3;
    this.ball.position.x += this.moveX * 2 * dt;
    this.ball.position.z = Math.max(this.ball.position.z, -12);

    const goalieBox = new THREE.Box3().setFromObject(this.goalie);
    const ballBox = this.ball ? new THREE.Box3().setFromObject(this.ball) : new THREE.Box3();
    if (goalieBox.intersectsBox(ballBox)) {
      this.score++;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.goalie) { ctx.scene?.remove(this.goalie); this.goalie = null; }
    if (this.ball) { ctx.scene?.remove(this.ball); this.ball = null; }
  }
}