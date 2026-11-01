/**
 * 2-systems/minigames/quadrants/q4/robbie-and-robots/RobbieAndRobotsGame.ts
 * Game 51 — Robbie and the Robots. Collect batteries, avoid robots.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class RobbieAndRobotsGame implements Minigame {
  readonly id = minigameId('q4_robbie_and_robots');

  private scene: THREE.Group | null = null;
  private robbie: THREE.Mesh | null = null;
  private batteries: THREE.Mesh[] = [];
  private robots: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const rGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
    const rMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.robbie = new THREE.Mesh(rGeo, rMat);
    this.robbie.position.set(0, 0.6, 0);
    ctx.scene.add(this.robbie);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    for (let i = 0; i < 8; i++) {
      const bGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.5, 8);
      const bMat = glowMaterial(PALETTE.neonYellow, 1);
      const battery = new THREE.Mesh(bGeo, bMat);
      battery.position.set(-8 + Math.random() * 16, 0.3, -8 + Math.random() * 16);
      ctx.scene.add(battery);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.batteries.push(battery);
    }
    for (let i = 0; i < 5; i++) {
      const roGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
      const roMat = mat(PALETTE.neonRed);
      const robot = new THREE.Mesh(roGeo, roMat);
      robot.position.set(-8 + Math.random() * 16, 0.5, -8 + Math.random() * 16);
      ctx.scene.add(robot);
      ctx.registerTeardown(roGeo);
      ctx.registerTeardown(roMat);
      this.robots.push(robot);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.robbie) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.robbie.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.robbie.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.robbie.position.x = Math.min(Math.max(this.robbie.position.x, -8), 8);
      this.robbie.position.z = Math.min(Math.max(this.robbie.position.z, -8), 8);
      this.robbie.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.robbie, dt, 1.5);
    }

    const rbox = new THREE.Box3().setFromObject(this.robbie!);
    for (let i = this.batteries.length - 1; i >= 0; i--) {
      const b = this.batteries[i];
      spin(b, dt, 2);
      b.position.y = 0.3 + Math.sin(this.time + i) * 0.1;
      if (rbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
        this.scene?.remove(b);
        this.batteries.splice(i, 1);
        this.score += 2;
        const bGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.5, 8);
        const bMat = glowMaterial(PALETTE.neonYellow, 1);
        const nb = new THREE.Mesh(bGeo, bMat);
        nb.position.set(-8 + Math.random() * 16, 0.3, -8 + Math.random() * 16);
        ctx.scene.add(nb);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.batteries.push(nb);
      }
    }
    for (const ro of this.robots) {
      spin(ro, dt, 0.8);
      ro.position.x += (Math.random() - 0.5) * dt;
      ro.position.z += (Math.random() - 0.5) * dt;
      if (rbox.intersectsBox(new THREE.Box3().setFromObject(ro))) {
        this.score = Math.max(0, this.score - 1);
        ro.position.set(-8 + Math.random() * 16, 0.5, -8 + Math.random() * 16);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.robbie) { ctx.scene?.remove(this.robbie); this.robbie = null; }
    for (const b of this.batteries) ctx.scene?.remove(b);
    for (const ro of this.robots) ctx.scene?.remove(ro);
    this.batteries = [];
    this.robots = [];
  }
}
