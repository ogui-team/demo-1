/**
 * 2-systems/minigames/quadrants/q2/sharks/SharksGame.ts
 * Game 15 — Sharks. Avoid sharks in the ocean. Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class SharksGame implements Minigame {
  readonly id = minigameId('q2_sharks');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private sharks: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private gameOver = false;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.5);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const pGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    const pMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.5, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 6; i++) {
      const sGeo = new THREE.ConeGeometry(0.4, 0.9, 4);
      const sMat = mat(PALETTE.neonRed);
      const shark = new THREE.Mesh(sGeo, sMat);
      shark.position.set((Math.random() - 0.5) * 14, 0.5, (Math.random() - 0.5) * 12 - 4);
      ctx.scene.add(shark);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.sharks.push(shark);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    if (this.gameOver || !this.player) return;
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const up = keys.has('ArrowUp') || keys.has('KeyW');
    const down = keys.has('ArrowDown') || keys.has('KeyS');
    this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
    this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
    this.player.position.y = 0.5 + bob(this.time, 3, 0.1);
    spin(this.player, dt, 1);

    const pbox = new THREE.Box3().setFromObject(this.player);
    for (const shark of this.sharks) {
      shark.position.z -= 4 * dt;
      if (shark.position.z < -7) {
        shark.position.z = 8;
        shark.position.x = (Math.random() - 0.5) * 14;
        this.score++;
      }
      spin(shark, dt, 1);
      if (new THREE.Box3().setFromObject(shark).intersectsBox(pbox)) {
        this.gameOver = true;
        (shark.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonYellow);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const shark of this.sharks) ctx.scene?.remove(shark);
    this.sharks = [];
  }
}
