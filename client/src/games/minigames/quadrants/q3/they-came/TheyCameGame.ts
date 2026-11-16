/**
 * 2-systems/minigames/quadrants/q3/they-came/TheyCameGame.ts
 * Game 38 — They Came… Defend against the invaders.
 * Move: arrows/WASD. Fire: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';
import { SpawnSystem } from '../../../../../2-systems/gameplay/systems/spawning/SpawnSystem';

export class TheyCameGame implements Minigame {
  readonly id = minigameId('q3_they_came');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private turret: THREE.Mesh | null = null;
  private invaders: THREE.Mesh[] = [];
  private shots: THREE.Mesh[] = [];
  private shotTimer = 0;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.floor = null;
    this.turret = null;
    this.invaders = [];
    this.shots = [];
    this.shotTimer = 0;
    this.score = 0;
    this.time = 0;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const tGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.3, 8);
    const tMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.turret = new THREE.Mesh(tGeo, tMat);
    this.turret.position.set(0, 0.3, 7);
    ctx.scene.add(this.turret);
    ctx.registerTeardown(tGeo);
    ctx.registerTeardown(tMat);

    for (let i = 0; i < 8; i++) {
      const iGeo = new THREE.IcosahedronGeometry(0.4, 1);
      const iMat = mat(PALETTE.neonPink);
      const invader = new THREE.Mesh(iGeo, iMat);
      invader.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8);
      ctx.scene.add(invader);
      ctx.registerTeardown(iGeo);
      ctx.registerTeardown(iMat);
      this.invaders.push(invader);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.turret) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      this.turret.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.turret.position.x = Math.min(Math.max(this.turret.position.x, -9), 9);
      this.turret.position.y = 0.3 + bob(this.time, 2, 0.05);
      spin(this.turret, dt, 1);
    }

    this.shotTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.shotTimer > 0.2 && this.turret) {
      this.shotTimer = 0;
      const sGeo = new THREE.SphereGeometry(0.1, 6, 6);
      const sMat = glowMaterial(PALETTE.neonYellow, 1);
      const shot = new THREE.Mesh(sGeo, sMat);
      shot.position.copy(this.turret.position);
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
      for (let j = this.invaders.length - 1; j >= 0; j--) {
        const inv = this.invaders[j];
        if (sbox.intersectsBox(new THREE.Box3().setFromObject(inv))) {
          ctx.scene?.remove(shot);
          this.shots.splice(i, 1);
          inv.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.6, -8);
          this.score++;
          break;
        }
      }
    }

    for (const inv of this.invaders) {
      spin(inv, dt, 1);
      inv.position.z += 2 * dt;
      if (inv.position.z > 10) inv.position.z = -8;
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.turret) { ctx.scene?.remove(this.turret); this.turret = null; }
    for (const s of this.shots) ctx.scene?.remove(s);
    this.shots = [];
    for (const inv of this.invaders) ctx.scene?.remove(inv);
    this.invaders = [];
  }
}
