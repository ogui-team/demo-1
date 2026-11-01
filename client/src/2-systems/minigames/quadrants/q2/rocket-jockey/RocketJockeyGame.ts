/**
 * 2-systems/minigames/quadrants/q2/rocket-jockey/RocketJockeyGame.ts
 * Game 25 — Rocket Jockey. Ride your rocket, hit targets.
 * Move: arrows/WASD. Boost: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class RocketJockeyGame implements Minigame {
  readonly id = minigameId('q2_rocket_jockey');

  private scene: THREE.Group | null = null;
  private rocket: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const rGeo = new THREE.ConeGeometry(0.3, 1, 4);
    const rMat = glowMaterial(PALETTE.neonOrange, 1.2);
    this.rocket = new THREE.Mesh(rGeo, rMat);
    this.rocket.position.set(0, 0.8, 0);
    this.rocket.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.rocket);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    for (let i = 0; i < 6; i++) {
      const tGeo = new THREE.TorusGeometry(0.5, 0.1, 8, 16);
      const tMat = glowMaterial(PALETTE.neonYellow, 1);
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(-8 + Math.random() * 16, 0.8, -8 + Math.random() * 16);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.rocket) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      const spd = (keys.has('Space') || input?.pointerDown === true) ? 10 : 5;
      this.rocket.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * spd * dt;
      this.rocket.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * spd * dt;
      this.rocket.position.x = Math.min(Math.max(this.rocket.position.x, -9), 9);
      this.rocket.position.z = Math.min(Math.max(this.rocket.position.z, -9), 9);
      this.rocket.position.y = 0.8 + bob(this.time, 3, 0.1);
      spin(this.rocket, dt, 2);
    }

    const rbox = new THREE.Box3().setFromObject(this.rocket!);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      spin(t, dt, 1);
      t.position.y = 0.8 + Math.sin(this.time + i) * 0.1;
      if (rbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
        this.scene?.remove(t);
        this.targets.splice(i, 1);
        this.score++;
        const tGeo = new THREE.TorusGeometry(0.5, 0.1, 8, 16);
        const tMat = glowMaterial(PALETTE.neonYellow, 1);
        const nt = new THREE.Mesh(tGeo, tMat);
        nt.position.set(-8 + Math.random() * 16, 0.8, -8 + Math.random() * 16);
        ctx.scene.add(nt);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.targets.push(nt);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.rocket) { ctx.scene?.remove(this.rocket); this.rocket = null; }
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
  }
}
