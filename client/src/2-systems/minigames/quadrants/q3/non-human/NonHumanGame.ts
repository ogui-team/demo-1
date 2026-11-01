/**
 * 2-systems/minigames/quadrants/q3/non-human/NonHumanGame.ts
 * Game 27 — Non-Human. A robot navigates a maze.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const ROBOT_COLOR = 0x00ffff;
const WALL_COLOR = 0x888888;

export class NonHumanGame implements Minigame {
  readonly id = minigameId('q3_non_human');

  private scene: THREE.Group | null = null;
  private robot: THREE.Mesh | null = null;
  private walls: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const rGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
    const rMat = new THREE.MeshLambertMaterial({ color: ROBOT_COLOR });
    this.robot = new THREE.Mesh(rGeo, rMat);
    this.robot.position.set(0, 0.4, 0);
    ctx.scene.add(this.robot);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    for (let i = 0; i < 20; i++) {
      const wGeo = new THREE.BoxGeometry(1, 1, 1);
      const wMat = new THREE.MeshLambertMaterial({ color: WALL_COLOR });
      const wall = new THREE.Mesh(wGeo, wMat);
      wall.position.set((Math.random() - 0.5) * 10, 0.5, (Math.random() - 0.5) * 10);
      ctx.scene.add(wall);
      ctx.registerTeardown(wGeo);
      ctx.registerTeardown(wMat);
      this.walls.push(wall);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.robot) return;

    this.robot.position.x += this.moveX * 4 * dt;
    this.robot.position.z += this.moveZ * 4 * dt;
    this.robot.position.x = Math.min(Math.max(this.robot.position.x, -5), 5);
    this.robot.position.z = Math.min(Math.max(this.robot.position.z, -5), 5);

    const robotBox = new THREE.Box3().setFromObject(this.robot);
    for (const wall of this.walls) {
      if (robotBox.intersectsBox(new THREE.Box3().setFromObject(wall))) {
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.robot) { ctx.scene?.remove(this.robot); this.robot = null; }
    for (const wall of this.walls) {
      ctx.scene?.remove(wall);
    }
    this.walls = [];
  }
}