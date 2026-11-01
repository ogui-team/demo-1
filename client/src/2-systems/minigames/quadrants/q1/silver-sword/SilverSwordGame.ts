/**
 * 2-systems/minigames/quadrants/q1/silver-sword/SilverSwordGame.ts
 * Game 06 — Silver Sword. Slash enemies with your sword. Click/Space to swing.
 * Move: arrows/WASD. Swing: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class SilverSwordGame implements Minigame {
  readonly id = minigameId('q1_silver_sword');

  private scene: THREE.Group | null = null;
  private hero: THREE.Mesh | null = null;
  private sword: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
  private swing = 0;
  private score = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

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

    const hGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
    const hMat = mat(PALETTE.silver);
    this.hero = new THREE.Mesh(hGeo, hMat);
    this.hero.position.set(0, 0.8, 0);
    ctx.scene.add(this.hero);
    ctx.registerTeardown(hGeo);
    ctx.registerTeardown(hMat);

    const sGeo = new THREE.BoxGeometry(0.1, 1.2, 0.1);
    const sMat = glowMaterial(PALETTE.neonCyan, 1);
    this.sword = new THREE.Mesh(sGeo, sMat);
    this.sword.position.set(0.5, 0.8, 0);
    ctx.scene.add(this.sword);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    for (let i = 0; i < 8; i++) {
      const eGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
      const eMat = mat(PALETTE.neonRed);
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set(-8 + Math.random() * 16, 0.6, -8 + Math.random() * 16);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.hero) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.hero.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.hero.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.hero.position.x = Math.min(Math.max(this.hero.position.x, -9), 9);
      this.hero.position.z = Math.min(Math.max(this.hero.position.z, -9), 9);
      this.hero.position.y = 0.8 + bob(this.time, 2, 0.08);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.swing <= 0) {
      this.swing = 0.5;
    }
    if (this.swing > 0) {
      this.swing -= dt * 4;
      if (this.sword && this.hero) {
        this.sword.position.copy(this.hero.position);
        this.sword.position.x += 0.6;
        this.sword.rotation.z = Math.sin(this.swing * 10) * 1.5;
        const sbox = new THREE.Box3().setFromObject(this.sword);
        for (let i = this.enemies.length - 1; i >= 0; i--) {
          const e = this.enemies[i];
          if (sbox.intersectsBox(new THREE.Box3().setFromObject(e))) {
            this.scene?.remove(e);
            this.enemies.splice(i, 1);
            this.score++;
            const eGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
            const eMat = mat(PALETTE.neonRed);
            const ne = new THREE.Mesh(eGeo, eMat);
            ne.position.set(-8 + Math.random() * 16, 0.6, -8 + Math.random() * 16);
            ctx.scene.add(ne);
            ctx.registerTeardown(eGeo);
            ctx.registerTeardown(eMat);
            this.enemies.push(ne);
          }
        }
      }
    } else if (this.sword && this.hero) {
      this.sword.position.copy(this.hero.position);
      this.sword.position.x += 0.6;
      this.sword.rotation.z = 0;
    }

    for (const e of this.enemies) {
      spin(e, dt, 1);
      e.position.x += Math.sin(this.time + e.position.z) * dt * 0.5;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.hero) { ctx.scene?.remove(this.hero); this.hero = null; }
    if (this.sword) { ctx.scene?.remove(this.sword); this.sword = null; }
    for (const e of this.enemies) ctx.scene?.remove(e);
    this.enemies = [];
  }
}
