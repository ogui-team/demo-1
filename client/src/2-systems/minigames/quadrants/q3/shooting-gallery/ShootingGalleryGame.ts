/**
 * 2-systems/minigames/quadrants/q3/shooting-gallery/ShootingGalleryGame.ts
 * Game 32 — Shooting Gallery. Shoot targets as they pop up.
 * Aim: arrows/WASD. Shoot: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class ShootingGalleryGame implements Minigame {
  readonly id = minigameId('q3_shooting_gallery');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private aim: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.5);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const aGeo = new THREE.ConeGeometry(0.15, 0.5, 4);
    const aMat = mat(PALETTE.neonCyan);
    this.aim = new THREE.Mesh(aGeo, aMat);
    this.aim.position.set(0, 1, 0);
    ctx.scene.add(this.aim);
    ctx.registerTeardown(aGeo);
    ctx.registerTeardown(aMat);

    for (let i = 0; i < 6; i++) {
      const tGeo = new THREE.SphereGeometry(0.35, 10, 10);
      const tMat = glowMaterial(PALETTE.neonRed, 1);
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(-6 + Math.random() * 12, 1, -4 + Math.random() * 8);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.aim) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.aim.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.aim.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.aim.position.x = Math.min(Math.max(this.aim.position.x, -7), 7);
      this.aim.position.z = Math.min(Math.max(this.aim.position.z, -7), 7);
      this.aim.position.y = 1 + bob(this.time, 3, 0.08);
      spin(this.aim, dt, 2);
    }

    if (this.aim) {
      const abox = new THREE.Box3().setFromObject(this.aim);
      for (let i = this.targets.length - 1; i >= 0; i--) {
        const t = this.targets[i];
        spin(t, dt, 1.5);
        t.position.y = 1 + Math.sin(this.time + i) * 0.15;
        if ((keys.has('Space') || input?.pointerDown === true) && abox.intersectsBox(new THREE.Box3().setFromObject(t))) {
          this.scene?.remove(t);
          this.targets.splice(i, 1);
          this.score++;
          const tGeo = new THREE.SphereGeometry(0.35, 10, 10);
          const tMat = glowMaterial(PALETTE.neonRed, 1);
          const nt = new THREE.Mesh(tGeo, tMat);
          nt.position.set(-6 + Math.random() * 12, 1, -4 + Math.random() * 8);
          ctx.scene.add(nt);
          ctx.registerTeardown(tGeo);
          ctx.registerTeardown(tMat);
          this.targets.push(nt);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.aim) { ctx.scene?.remove(this.aim); this.aim = null; }
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
  }
}
