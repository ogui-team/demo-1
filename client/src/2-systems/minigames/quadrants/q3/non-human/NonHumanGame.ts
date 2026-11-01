/**
 * 2-systems/minigames/quadrants/q3/non-human/NonHumanGame.ts
 * Game 27 — Non-Human. Robot navigates a maze. Move: arrows/WASD.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class NonHumanGame implements Minigame {
  readonly id = minigameId('q3_non_human');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private robot: THREE.Mesh | null = null;
  private walls: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const rGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
    const rMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.robot = new THREE.Mesh(rGeo, rMat);
    this.robot.position.set(0, 0.4, 0);
    ctx.scene.add(this.robot);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    for (let i = 0; i < 20; i++) {
      const wGeo = new THREE.BoxGeometry(1, 1, 1);
      const wMat = mat(PALETTE.slateGray);
      const wall = new THREE.Mesh(wGeo, wMat);
      wall.position.set((Math.random() - 0.5) * 10, 0.5, (Math.random() - 0.5) * 10);
      ctx.scene.add(wall);
      ctx.registerTeardown(wGeo);
      ctx.registerTeardown(wMat);
      this.walls.push(wall);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.robot) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.robot.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 4 * dt;
      this.robot.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 4 * dt;
      this.robot.position.x = Math.min(Math.max(this.robot.position.x, -5), 5);
      this.robot.position.z = Math.min(Math.max(this.robot.position.z, -5), 5);
      this.robot.position.y = 0.4 + bob(this.time, 2, 0.05);
      spin(this.robot, dt, 1);
    }

    if (this.robot) {
      const robotBox = new THREE.Box3().setFromObject(this.robot);
      for (const wall of this.walls) {
        if (robotBox.intersectsBox(new THREE.Box3().setFromObject(wall))) {
          this.score++;
          wall.position.set((Math.random() - 0.5) * 10, 0.5, (Math.random() - 0.5) * 10);
        }
        spin(wall, dt, 0.5);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.robot) { ctx.scene?.remove(this.robot); this.robot = null; }
    for (const wall of this.walls) ctx.scene?.remove(wall);
    this.walls = [];
  }
}
