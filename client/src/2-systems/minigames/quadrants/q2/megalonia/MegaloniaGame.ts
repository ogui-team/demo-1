/**
 * 2-systems/minigames/quadrants/q2/megalonia/MegaloniaGame.ts
 * Game 16 — Megalonia. Battle monsters in a fantasy arena. Move: arrows/WASD.
 * Touch monsters to defeat them.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class MegaloniaGame implements Minigame {
  readonly id = minigameId('q2_megalonia');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private monsters: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;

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

    const pGeo = new THREE.CapsuleGeometry(0.35, 1, 4, 8);
    const pMat = glowMaterial(PALETTE.neonOrange, 1.2);
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.8, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 8; i++) {
      const mGeo = new THREE.IcosahedronGeometry(0.5, 1);
      const mMat = mat(PALETTE.neonPink);
      const monster = new THREE.Mesh(mGeo, mMat);
      monster.position.set((Math.random() - 0.5) * 14, 0.5, (Math.random() - 0.5) * 14);
      ctx.scene.add(monster);
      ctx.registerTeardown(mGeo);
      ctx.registerTeardown(mMat);
      this.monsters.push(monster);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
      this.player.position.y = 0.8 + bob(this.time, 2, 0.08);
      spin(this.player, dt, 1.5);
    }

    const pbox = new THREE.Box3().setFromObject(this.player!);
    const playerBox = new THREE.Box3().setFromObject(this.player!);
    for (let i = this.monsters.length - 1; i >= 0; i--) {
      const monster = this.monsters[i];
      spin(monster, dt, 1);
      monster.position.x += (Math.random() - 0.5) * 2 * dt;
      monster.position.z += (Math.random() - 0.5) * 2 * dt;
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(monster))) {
        this.scene?.remove(monster);
        this.monsters.splice(i, 1);
        this.score++;
        const mGeo = new THREE.IcosahedronGeometry(0.5, 1);
        const mMat = mat(PALETTE.neonPink);
        const nm = new THREE.Mesh(mGeo, mMat);
        nm.position.set((Math.random() - 0.5) * 14, 0.5, (Math.random() - 0.5) * 14);
        ctx.scene.add(nm);
        ctx.registerTeardown(mGeo);
        ctx.registerTeardown(mMat);
        this.monsters.push(nm);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const m of this.monsters) ctx.scene?.remove(m);
    this.monsters = [];
  }
}
