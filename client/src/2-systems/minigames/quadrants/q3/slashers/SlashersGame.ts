/**
 * 2-systems/minigames/quadrants/q3/slashers/SlashersGame.ts
 * Game 29 — Slashers. Hack enemies with a glowing sword. Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class SlashersGame implements Minigame {
  readonly id = minigameId('q3_slashers');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private sword: THREE.Mesh | null = null;
  private enemies: THREE.Mesh[] = [];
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

    const swGeo = new THREE.BoxGeometry(0.15, 1.2, 0.15);
    const swMat = glowMaterial(PALETTE.neonCyan, 1.5);
    this.sword = new THREE.Mesh(swGeo, swMat);
    this.sword.position.set(0, 0.8, 0);
    ctx.scene.add(this.sword);
    ctx.registerTeardown(swGeo);
    ctx.registerTeardown(swMat);

    for (let i = 0; i < 10; i++) {
      const eGeo = new THREE.IcosahedronGeometry(0.5, 1);
      const eMat = mat(PALETTE.neonRed);
      const enemy = new THREE.Mesh(eGeo, eMat);
      enemy.position.set((Math.random() - 0.5) * 14, 0.6, (Math.random() - 0.5) * 14);
      ctx.scene.add(enemy);
      ctx.registerTeardown(eGeo);
      ctx.registerTeardown(eMat);
      this.enemies.push(enemy);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.sword) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.sword.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.sword.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.sword.position.x = Math.min(Math.max(this.sword.position.x, -7), 7);
      this.sword.position.z = Math.min(Math.max(this.sword.position.z, -7), 7);
      this.sword.position.y = 0.8 + bob(this.time, 3, 0.08);
      spin(this.sword, dt, 2);
    }

    if (this.sword) {
      const swordBox = new THREE.Box3().setFromObject(this.sword);
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const enemy = this.enemies[i];
        spin(enemy, dt, 1);
        enemy.position.x += (Math.random() - 0.5) * dt;
        enemy.position.z += (Math.random() - 0.5) * dt;
        if (swordBox.intersectsBox(new THREE.Box3().setFromObject(enemy))) {
          this.scene?.remove(enemy);
          this.enemies.splice(i, 1);
          this.score++;
          const eGeo = new THREE.IcosahedronGeometry(0.5, 1);
          const eMat = mat(PALETTE.neonRed);
          const ne = new THREE.Mesh(eGeo, eMat);
          ne.position.set((Math.random() - 0.5) * 14, 0.6, (Math.random() - 0.5) * 14);
          ctx.scene.add(ne);
          ctx.registerTeardown(eGeo);
          ctx.registerTeardown(eMat);
          this.enemies.push(ne);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.sword) { ctx.scene?.remove(this.sword); this.sword = null; }
    for (const enemy of this.enemies) ctx.scene?.remove(enemy);
    this.enemies = [];
  }
}
