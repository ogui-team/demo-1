/**
 * 2-systems/minigames/quadrants/q4/billy-bob/BillyBobGame.ts
 * Game 40 — Billy Bob. Cowboy rides the frontier, lasso targets.
 * Move: arrows/WASD. Lasso: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class BillyBobGame implements Minigame {
  readonly id = minigameId('q4_billy_bob');

  private scene: THREE.Group | null = null;
  private cowboy: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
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

    const cGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
    const cMat = glowMaterial(PALETTE.neonOrange, 1.2);
    this.cowboy = new THREE.Mesh(cGeo, cMat);
    this.cowboy.position.set(-6, 0.6, 0);
    ctx.scene.add(this.cowboy);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 6; i++) {
      const tGeo = new THREE.SphereGeometry(0.35, 12, 12);
      const tMat = glowMaterial(PALETTE.neonCyan, 1);
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(2 + i * 3, 0.4, (Math.random() - 0.5) * 6);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cowboy) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cowboy.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.cowboy.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.cowboy.position.x = Math.min(Math.max(this.cowboy.position.x, -8), 8);
      this.cowboy.position.z = Math.min(Math.max(this.cowboy.position.z, -8), 8);
      this.cowboy.position.y = 0.6 + bob(this.time, 2, 0.08);
      spin(this.cowboy, dt, 1);
    }

    const cbox = new THREE.Box3().setFromObject(this.cowboy!);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      spin(t, dt, 2);
      t.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (cbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
        this.scene?.remove(t);
        this.targets.splice(i, 1);
        this.score++;
        const tGeo = new THREE.SphereGeometry(0.35, 12, 12);
        const tMat = glowMaterial(PALETTE.neonCyan, 1);
        const nt = new THREE.Mesh(tGeo, tMat);
        nt.position.set(2 + Math.random() * 12, 0.4, (Math.random() - 0.5) * 6);
        ctx.scene.add(nt);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.targets.push(nt);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.cowboy) { ctx.scene?.remove(this.cowboy); this.cowboy = null; }
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
  }
}
