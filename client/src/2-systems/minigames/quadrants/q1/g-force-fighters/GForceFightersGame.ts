/**
 * 2-systems/minigames/quadrants/q1/g-force-fighters/GForceFightersGame.ts
 * Game 04 — G-Force Fighters. Jet combat — chase and lock onto enemy fighters.
 * Move: arrows/WASD. Lock: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class GForceFightersGame implements Minigame {
  readonly id = minigameId('q1_g_force_fighters');

  private scene: THREE.Group | null = null;
  private jet: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private locked: THREE.Mesh | null = null;
  private score = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.5);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const jetGeo = new THREE.ConeGeometry(0.35, 1, 4);
    const jetMat = glowMaterial(PALETTE.neonRed, 1.2);
    this.jet = new THREE.Mesh(jetGeo, jetMat);
    this.jet.position.set(0, 1, 0);
    this.jet.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.jet);
    ctx.registerTeardown(jetGeo);
    ctx.registerTeardown(jetMat);

    for (let i = 0; i < 8; i++) {
      const eGeo = new THREE.ConeGeometry(0.3, 0.9, 4);
      const eMat = mat(PALETTE.neonOrange);
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set(-10 + Math.random() * 20, 1 + Math.random() * 2, -10 + Math.random() * 20);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.jet) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.jet.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.jet.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.jet.position.x = Math.min(Math.max(this.jet.position.x, -9), 9);
      this.jet.position.z = Math.min(Math.max(this.jet.position.z, -9), 9);
      this.jet.position.y = 1 + bob(this.time, 3, 0.1);
      spin(this.jet, dt, 2);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.jet && !this.locked) {
      let nearest: THREE.Mesh | null = null;
      let nearestDist = 999;
      for (const e of this.enemies) {
        const d = this.jet.position.distanceTo(e.position);
        if (d < nearestDist) { nearestDist = d; nearest = e; }
      }
      if (nearest && nearestDist < 4) {
        this.locked = nearest;
        (nearest.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonYellow);
      }
    }

    if (this.locked) {
      this.locked.position.x += (Math.random() - 0.5) * dt;
      this.locked.position.z += (Math.random() - 0.5) * dt;
      if (this.jet && this.jet.position.distanceTo(this.locked.position) < 1) {
        this.scene?.remove(this.locked);
        this.score++;
        this.locked = null;
        const eGeo = new THREE.ConeGeometry(0.3, 0.9, 4);
        const eMat = mat(PALETTE.neonOrange);
        const enemy = new THREE.Mesh(eGeo, eMat);
        enemy.position.set(-10 + Math.random() * 20, 1 + Math.random() * 2, -10 + Math.random() * 20);
        ctx.scene.add(enemy);
        ctx.registerTeardown(eGeo);
        ctx.registerTeardown(eMat);
        this.enemies.push(enemy);
      }
    }

    for (const e of this.enemies) {
      spin(e, dt, 1);
      e.position.y = 1 + Math.sin(this.time + e.position.x) * 0.3;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.jet) { ctx.scene?.remove(this.jet); this.jet = null; }
    for (const e of this.enemies) ctx.scene?.remove(e);
    this.enemies = [];
    this.locked = null;
  }
}
