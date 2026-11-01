/**
 * 2-systems/minigames/quadrants/q3/evil-empire/EvilEmpireGame.ts
 * Game 34 — Evil Empire. Destroy enemy ships before they reach you.
 * Move: arrows/WASD. Fire: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class EvilEmpireGame implements Minigame {
  readonly id = minigameId('q3_evil_empire');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private base: THREE.Mesh | null = null;
  private ships: THREE.Mesh[] = [];
  private shots: THREE.Mesh[] = [];
  private shotTimer = 0;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const bGeo = new THREE.CylinderGeometry(0.6, 0.6, 0.4, 8);
    const bMat = glowMaterial(PALETTE.neonRed, 1.2);
    this.base = new THREE.Mesh(bGeo, bMat);
    this.base.position.set(0, 0.4, 7);
    ctx.scene.add(this.base);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);

    for (let i = 0; i < 6; i++) {
      const sGeo = new THREE.IcosahedronGeometry(0.4, 1);
      const sMat = mat(PALETTE.neonOrange);
      const ship = new THREE.Mesh(sGeo, sMat);
      ship.position.set(-8 + Math.random() * 16, 0.6, -8);
      ctx.scene.add(ship);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.ships.push(ship);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.base) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      this.base.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.base.position.x = Math.min(Math.max(this.base.position.x, -9), 9);
      this.base.position.y = 0.4 + bob(this.time, 2, 0.05);
      spin(this.base, dt, 1);
    }

    this.shotTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.shotTimer > 0.2 && this.base) {
      this.shotTimer = 0;
      const sGeo = new THREE.SphereGeometry(0.1, 6, 6);
      const sMat = glowMaterial(PALETTE.neonYellow, 1);
      const shot = new THREE.Mesh(sGeo, sMat);
      shot.position.copy(this.base.position);
      shot.position.z -= 1;
      ctx.scene.add(shot);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.shots.push(shot);
    }

    for (let i = this.shots.length - 1; i >= 0; i--) {
      const shot = this.shots[i];
      shot.position.z -= 8 * dt;
      if (shot.position.z < -10) {
        ctx.scene?.remove(shot);
        this.shots.splice(i, 1);
        continue;
      }
      const sbox = new THREE.Box3().setFromObject(shot);
      for (let j = this.ships.length - 1; j >= 0; j--) {
        const ship = this.ships[j];
        if (sbox.intersectsBox(new THREE.Box3().setFromObject(ship))) {
          ctx.scene?.remove(shot);
          this.shots.splice(i, 1);
          ship.position.set(-8 + Math.random() * 16, 0.6, -8);
          this.score++;
          break;
        }
      }
    }

    for (const ship of this.ships) {
      spin(ship, dt, 1);
      ship.position.z += 2 * dt;
      if (ship.position.z > 10) ship.position.z = -8;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.base) { ctx.scene?.remove(this.base); this.base = null; }
    for (const s of this.shots) ctx.scene?.remove(s);
    this.shots = [];
    for (const s of this.ships) ctx.scene?.remove(s);
    this.ships = [];
  }
}
