/**
 * 2-systems/minigames/quadrants/q2/underground/UndergroundGame.ts
 * Game 26 — Underground. Dig through dirt to find gems.
 * Move: arrows/WASD. Dig: move into dirt blocks.
 * Hero visual: digger trail + hit flash on dig/gem collect.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, spin } from '../../../visuals';
import { TrailEffect } from '../../../../../2-systems/render/effects/TrailEffect';
import { HitFlashEffect } from '../../../../../2-systems/render/effects/HitFlashEffect';
import { DestructibleBlockGrid } from '../../../../../2-systems/gameplay/systems/terrain/DestructibleBlockGrid';

export class UndergroundGame implements Minigame {
  readonly id = minigameId('q2_underground');

  private scene: THREE.Group | null = null;
  private digger: THREE.Mesh | null = null;
  private diggerTrail: TrailEffect | null = null;
  private floor: THREE.Mesh | null = null;
  private dirt: THREE.Mesh[] = [];
  private gems: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private hitFlash: HitFlashEffect | null = null;
  private blockGrid: DestructibleBlockGrid | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.digger = null;
    this.diggerTrail = null;
    this.floor = null;
    this.dirt = [];
    this.gems = [];
    this.score = 0;
    this.time = 0;
    this.hitFlash = null;
    this.blockGrid = null;

    const floorGeo = new THREE.PlaneGeometry(24, 24);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.5;
    ctx.scene.add(this.floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const dGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    const dMat = glowMaterial(PALETTE.neonYellow, 1.2);
    this.digger = new THREE.Mesh(dGeo, dMat);
    this.digger.position.set(0, 0.6, 0);
    ctx.scene.add(this.digger);
    ctx.registerTeardown(dGeo);
    ctx.registerTeardown(dMat);

    this.diggerTrail = new TrailEffect(ctx.scene, {
      color: PALETTE.neonYellow,
      countPerFrame: 2,
      maxLife: 0.4,
      speed: 1,
      size: 0.12,
      spread: 0.15,
    });
    this.hitFlash = new HitFlashEffect(dMat as THREE.MeshPhongMaterial, {
      color: PALETTE.neonYellow,
      intensity: 3,
      duration: 0.15,
      fadeSpeed: 8,
    });
    this.blockGrid = new DestructibleBlockGrid({
      width: 12,
      height: 12,
      blockSize: 1.0,
    });

    for (let i = 0; i < 20; i++) {
      const dtGeo = new THREE.BoxGeometry(1, 0.8, 1);
      const dtMat = mat(PALETTE.slateGray);
      const block = new THREE.Mesh(dtGeo, dtMat);
      block.position.set(-6 + Math.random() * 12, 0.4, -6 + Math.random() * 12);
      (block.userData as { solid: boolean }).solid = true;
      ctx.scene.add(block);
      ctx.registerTeardown(dtGeo);
      ctx.registerTeardown(dtMat);
      this.dirt.push(block);
    }
    for (let i = 0; i < 6; i++) {
      const gGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const gMat = glowMaterial(PALETTE.neonGreen, 1);
      const gem = new THREE.Mesh(gGeo, gMat);
      gem.position.set(-6 + Math.random() * 12, 0.4, -6 + Math.random() * 12);
      ctx.scene.add(gem);
      ctx.registerTeardown(gGeo);
      ctx.registerTeardown(gMat);
      this.gems.push(gem);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.digger) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.digger.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.digger.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.digger.position.x = Math.min(Math.max(this.digger.position.x, -6), 6);
      this.digger.position.z = Math.min(Math.max(this.digger.position.z, -6), 6);
      this.digger.position.y = 0.6 + bob(this.time, 2, 0.08);
    }

    if (this.diggerTrail && this.digger) {
      this.diggerTrail.emit(this.digger.position.x, this.digger.position.y, this.digger.position.z);
      this.diggerTrail.update(dt);
    }

    const dbox = new THREE.Box3().setFromObject(this.digger!);
    for (let i = this.dirt.length - 1; i >= 0; i--) {
      const b = this.dirt[i];
      if ((b.userData as { solid: boolean }).solid && dbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
        this.scene?.remove(b);
        this.dirt.splice(i, 1);
        this.score++;
        if (this.hitFlash) this.hitFlash.trigger();
      }
    }
    for (let i = this.gems.length - 1; i >= 0; i--) {
      const g = this.gems[i];
      spin(g, dt, 1.5);
      g.position.y = 0.4 + Math.sin(this.time + i) * 0.08;
      if (dbox.intersectsBox(new THREE.Box3().setFromObject(g))) {
        this.scene?.remove(g);
        this.gems.splice(i, 1);
        this.score += 5;
        if (this.hitFlash) this.hitFlash.trigger();
      }
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.diggerTrail) { this.diggerTrail.destroy(); this.diggerTrail = null; }
    if (this.hitFlash) { this.hitFlash.destroy(); this.hitFlash = null; }
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.digger) { ctx.scene?.remove(this.digger); this.digger = null; }
    for (const b of this.dirt) ctx.scene?.remove(b);
    this.dirt = [];
    for (const g of this.gems) ctx.scene?.remove(g);
    this.gems = [];
  }
}
