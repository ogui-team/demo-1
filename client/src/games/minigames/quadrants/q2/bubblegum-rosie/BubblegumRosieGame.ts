/**
 * 2-systems/minigames/quadrants/q2/bubblegum-rosie/BubblegumRosieGame.ts
 * Game 23 — Bubblegum Rosie. Blow bubbles, pop them before they hit the ceiling.
 * Move: arrows/WASD. Blow: Space/pointer.
 * Hero visual: bubble trail behind Rosie + hit flash on pop.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, spin } from '../../../visuals';
import { TrailEffect } from '../../../../../2-systems/render/effects/TrailEffect';
import { HitFlashEffect } from '../../../../../2-systems/render/effects/HitFlashEffect';
import { Buoyancy } from '../../../../../2-systems/gameplay/systems/physics/Buoyancy';

export class BubblegumRosieGame implements Minigame {
  readonly id = minigameId('q2_bubblegum_rosie');

  private scene: THREE.Group | null = null;
  private rosie: THREE.Mesh | null = null;
  private rosieTrail: TrailEffect | null = null;
  private floor: THREE.Mesh | null = null;
  private bubbles: THREE.Mesh[] = [];
  private blowTimer = 0;
  private score = 0;
  private time = 0;
  private hitFlash: HitFlashEffect | null = null;
  private buoyancy: Buoyancy | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.5;
    ctx.scene.add(this.floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const rGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    const rMat = glowMaterial(PALETTE.neonPink, 1.2);
    this.rosie = new THREE.Mesh(rGeo, rMat);
    this.rosie.position.set(0, 0.6, 0);
    ctx.scene.add(this.rosie);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);

    this.rosieTrail = new TrailEffect(ctx.scene, {
      color: PALETTE.neonPink,
      countPerFrame: 2,
      maxLife: 0.4,
      speed: 1,
      size: 0.12,
      spread: 0.15,
    });
    this.hitFlash = new HitFlashEffect(rMat as THREE.MeshPhongMaterial, {
      color: PALETTE.neonPink,
      intensity: 3,
      duration: 0.15,
      fadeSpeed: 8,
    });
    this.buoyancy = new Buoyancy({
      buoyancy: 3.0,
      gravity: 9.81,
      surfaceY: 0.6,
    });
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.rosie) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.rosie.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.rosie.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.rosie.position.x = Math.min(Math.max(this.rosie.position.x, -8), 8);
      this.rosie.position.z = Math.min(Math.max(this.rosie.position.z, -8), 8);
      this.rosie.position.y = 0.6 + bob(this.time, 2, 0.08);
      spin(this.rosie, dt, 1);
    }

    if (this.rosieTrail && this.rosie) {
      this.rosieTrail.emit(this.rosie.position.x, this.rosie.position.y, this.rosie.position.z);
      this.rosieTrail.update(dt);
    }

    this.blowTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.blowTimer > 0.3 && this.rosie) {
      this.blowTimer = 0;
      const bGeo = new THREE.SphereGeometry(0.25, 8, 8);
      const bMat = mat(PALETTE.neonPink);
      const bubble = new THREE.Mesh(bGeo, bMat);
      bubble.position.copy(this.rosie.position);
      bubble.position.y = 0.6;
      (bubble.userData as { vy: number }).vy = 1.5 + Math.random();
      ctx.scene.add(bubble);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.bubbles.push(bubble);
    }

    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const b = this.bubbles[i];
      b.position.y += (b.userData as { vy: number }).vy * dt;
      b.position.x += Math.sin(this.time + i) * dt * 0.5;
      spin(b, dt, 2);
      if (b.position.y > 4) {
        ctx.scene?.remove(b);
        this.bubbles.splice(i, 1);
      }
      if (this.rosie && b.position.distanceTo(this.rosie.position) < 0.5 && b.position.y < this.rosie.position.y + 1) {
        ctx.scene?.remove(b);
        this.bubbles.splice(i, 1);
        this.score++;
        if (this.hitFlash) this.hitFlash.trigger();
      }
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.rosieTrail) { this.rosieTrail.destroy(); this.rosieTrail = null; }
    if (this.hitFlash) { this.hitFlash.destroy(); this.hitFlash = null; }
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.rosie) { ctx.scene?.remove(this.rosie); this.rosie = null; }
    for (const b of this.bubbles) ctx.scene?.remove(b);
    this.bubbles = [];
  }
}
