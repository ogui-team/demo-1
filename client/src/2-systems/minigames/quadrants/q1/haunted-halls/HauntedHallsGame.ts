/**
 * 2-systems/minigames/quadrants/q1/haunted-halls/HauntedHallsGame.ts
 * Game 13 — Haunted Halls of Wentworth. Avoid ghosts, collect souls.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class HauntedHallsGame implements Minigame {
  readonly id = minigameId('q1_haunted_halls');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private ghosts: THREE.Mesh[] = [];
  private souls: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.7);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const pGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
    const pMat = mat(PALETTE.silver);
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.8, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 6; i++) {
      const gGeo = new THREE.SphereGeometry(0.4, 10, 10);
      const gMat = glowMaterial(PALETTE.neonGreen, 1);
      const ghost = new THREE.Mesh(gGeo, gMat);
      ghost.position.set(-8 + Math.random() * 16, 0.6, -8 + Math.random() * 16);
      ctx.scene.add(ghost);
      ctx.registerTeardown(gGeo);
      ctx.registerTeardown(gMat);
      this.ghosts.push(ghost);
    }
    for (let i = 0; i < 8; i++) {
      const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const sMat = glowMaterial(PALETTE.neonYellow, 1);
      const soul = new THREE.Mesh(sGeo, sMat);
      soul.position.set(-8 + Math.random() * 16, 0.4, -8 + Math.random() * 16);
      ctx.scene.add(soul);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.souls.push(soul);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -9), 9);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -9), 9);
      this.player.position.y = 0.8 + bob(this.time, 2, 0.08);
    }

    const pbox = new THREE.Box3().setFromObject(this.player!);
    for (const g of this.ghosts) {
      spin(g, dt, 0.7);
      g.position.x += Math.sin(this.time + g.position.z) * dt * 0.6;
      g.position.z += Math.cos(this.time + g.position.x) * dt * 0.6;
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(g))) {
        this.score = Math.max(0, this.score - 1);
        g.position.set(-8 + Math.random() * 16, 0.6, -8 + Math.random() * 16);
      }
    }
    for (let i = this.souls.length - 1; i >= 0; i--) {
      const s = this.souls[i];
      spin(s, dt, 1.5);
      s.position.y = 0.4 + Math.sin(this.time + i) * 0.1;
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(s))) {
        this.scene?.remove(s);
        this.souls.splice(i, 1);
        this.score++;
        const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
        const sMat = glowMaterial(PALETTE.neonYellow, 1);
        const ns = new THREE.Mesh(sGeo, sMat);
        ns.position.set(-8 + Math.random() * 16, 0.4, -8 + Math.random() * 16);
        ctx.scene.add(ns);
        ctx.registerTeardown(sGeo);
        ctx.registerTeardown(sMat);
        this.souls.push(ns);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const g of this.ghosts) ctx.scene?.remove(g);
    this.ghosts = [];
    for (const s of this.souls) ctx.scene?.remove(s);
    this.souls = [];
  }
}
