/**
 * 2-systems/minigames/quadrants/q2/micro-mike/MicroMikeGame.ts
 * Game 24 — Micro Mike. Navigate the micro-sub through cells.
 * Move: arrows/WASD. Collect cells.
 * Hero visual: sub trail + hit flash on cell collect.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, spin } from '../../../visuals';
import { TrailEffect } from '../../../../../2-systems/render/effects/TrailEffect';
import { HitFlashEffect } from '../../../../../2-systems/render/effects/HitFlashEffect';
import { FluidDrag } from '../../../../../2-systems/gameplay/systems/physics/FluidDrag';

export class MicroMikeGame implements Minigame {
  readonly id = minigameId('q2_micro_mike');

  private scene: THREE.Group | null = null;
  private sub: THREE.Mesh | null = null;
  private subTrail: TrailEffect | null = null;
  private floor: THREE.Mesh | null = null;
  private cells: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private hitFlash: HitFlashEffect | null = null;
  private fluidDrag: FluidDrag | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.sub = null;
    this.subTrail = null;
    this.floor = null;
    this.cells = [];
    this.score = 0;
    this.time = 0;
    this.hitFlash = null;
    this.fluidDrag = null;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.5;
    ctx.scene.add(this.floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const sGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.8, 8);
    const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.sub = new THREE.Mesh(sGeo, sMat);
    this.sub.position.set(0, 0.5, 0);
    ctx.scene.add(this.sub);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    this.subTrail = new TrailEffect(ctx.scene, {
      color: PALETTE.neonCyan,
      countPerFrame: 2,
      maxLife: 0.4,
      speed: 1,
      size: 0.12,
      spread: 0.15,
    });
    this.hitFlash = new HitFlashEffect(sMat as THREE.MeshPhongMaterial, {
      color: PALETTE.neonCyan,
      intensity: 3,
      duration: 0.15,
      fadeSpeed: 8,
    });
    this.fluidDrag = new FluidDrag({
      drag: 4.0,
      maxSpeed: 6.0,
    });

    for (let i = 0; i < 10; i++) {
      const cGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const cMat = glowMaterial(PALETTE.neonGreen, 1);
      const cell = new THREE.Mesh(cGeo, cMat);
      cell.position.set(-8 + Math.random() * 16, 0.4 + Math.random() * 2, -8 + Math.random() * 16);
      ctx.scene.add(cell);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
      this.cells.push(cell);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.sub) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.sub.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.sub.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.sub.position.x = Math.min(Math.max(this.sub.position.x, -9), 9);
      this.sub.position.z = Math.min(Math.max(this.sub.position.z, -9), 9);
      this.sub.position.y = 0.5 + bob(this.time, 3, 0.1);
      spin(this.sub, dt, 2);
    }

    if (this.subTrail && this.sub) {
      this.subTrail.emit(this.sub.position.x, this.sub.position.y, this.sub.position.z);
      this.subTrail.update(dt);
    }

    const sbox = new THREE.Box3().setFromObject(this.sub!);
    for (let i = this.cells.length - 1; i >= 0; i--) {
      const c = this.cells[i];
      spin(c, dt, 1.5);
      c.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (sbox.intersectsBox(new THREE.Box3().setFromObject(c))) {
        this.scene?.remove(c);
        this.cells.splice(i, 1);
        this.score++;
        if (this.hitFlash) this.hitFlash.trigger();
        const cGeo = new THREE.SphereGeometry(0.2, 8, 8);
        const cMat = glowMaterial(PALETTE.neonGreen, 1);
        const nc = new THREE.Mesh(cGeo, cMat);
        nc.position.set(-8 + Math.random() * 16, 0.4 + Math.random() * 2, -8 + Math.random() * 16);
        ctx.scene.add(nc);
        ctx.registerTeardown(cGeo);
        ctx.registerTeardown(cMat);
        this.cells.push(nc);
      }
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.subTrail) { this.subTrail.destroy(); this.subTrail = null; }
    if (this.hitFlash) { this.hitFlash.destroy(); this.hitFlash = null; }
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.sub) { ctx.scene?.remove(this.sub); this.sub = null; }
    for (const c of this.cells) ctx.scene?.remove(c);
    this.cells = [];
  }
}
