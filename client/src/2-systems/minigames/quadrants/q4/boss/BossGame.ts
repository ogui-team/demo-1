/**
 * 2-systems/minigames/quadrants/q4/boss/BossGame.ts
 * Game 45 — Boss. Dodge the boss and strike its core.
 * Move: arrows/WASD. Strike: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class BossGame implements Minigame {
  readonly id = minigameId('q4_boss');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private boss: THREE.Mesh | null = null;
  private core: THREE.Mesh | null = null;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const pGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
    const pMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.8, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    const bGeo = new THREE.SphereGeometry(1.2, 16, 16);
    const bMat = mat(PALETTE.neonRed);
    this.boss = new THREE.Mesh(bGeo, bMat);
    this.boss.position.set(0, 1.5, -8);
    ctx.scene.add(this.boss);
    ctx.registerTeardown(bGeo);
    ctx.registerTeardown(bMat);

    const cGeo = new THREE.SphereGeometry(0.4, 12, 12);
    const cMat = glowMaterial(PALETTE.neonYellow, 1.5);
    this.core = new THREE.Mesh(cGeo, cMat);
    this.core.position.set(0, 1.5, -8);
    ctx.scene.add(this.core);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
      this.player.position.y = 0.8 + bob(this.time, 3, 0.08);
      spin(this.player, dt, 2);
    }

    if (this.boss) {
      this.boss.position.z = -8 + Math.sin(this.time) * 2;
      this.boss.position.x = Math.cos(this.time * 0.7) * 2;
      this.boss.position.y = 1.5 + bob(this.time, 2, 0.1);
      spin(this.boss, dt, 0.8);
      (this.boss.material as THREE.MeshLambertMaterial).emissive = new THREE.Color(PALETTE.neonRed);
    }

    if (this.core) {
      this.core.position.copy(this.boss!.position);
      this.core.position.y += 0.4;
      (this.core.material as THREE.MeshPhongMaterial).emissiveIntensity = pulse(this.time, 4, 1, 3);
    }

    if (this.player && this.core) {
      const pbox = new THREE.Box3().setFromObject(this.player);
      const cbox = new THREE.Box3().setFromObject(this.core);
      if ((keys.has('Space') || input?.pointerDown === true) && pbox.intersectsBox(cbox)) {
        this.score++;
        this.core.position.set(Math.random() * 4 - 2, 1.5 + Math.random() * 2, -8 + Math.random() * 2);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    if (this.boss) { ctx.scene?.remove(this.boss); this.boss = null; }
    if (this.core) { ctx.scene?.remove(this.core); this.core = null; }
  }
}
