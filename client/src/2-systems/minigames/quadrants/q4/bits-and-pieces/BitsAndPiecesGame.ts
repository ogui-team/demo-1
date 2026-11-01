/**
 * 2-systems/minigames/quadrants/q4/bits-and-pieces/BitsAndPiecesGame.ts
 * Game 42 — Bits and Pieces. Collect scattered neon pieces.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class BitsAndPiecesGame implements Minigame {
  readonly id = minigameId('q4_bits_and_pieces');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private pieces: THREE.Mesh[] = [];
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

    const pGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    const pMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.4, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 20; i++) {
      const piGeo = new THREE.IcosahedronGeometry(0.18, 1);
      const piMat = glowMaterial(PALETTE.neonYellow, 1);
      const piece = new THREE.Mesh(piGeo, piMat);
      piece.position.set((Math.random() - 0.5) * 14, 0.3, (Math.random() - 0.5) * 14);
      ctx.scene.add(piece);
      ctx.registerTeardown(piGeo);
      ctx.registerTeardown(piMat);
      this.pieces.push(piece);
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
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
      this.player.position.y = 0.4 + bob(this.time, 3, 0.08);
      spin(this.player, dt, 2);
    }

    const pbox = new THREE.Box3().setFromObject(this.player!);
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const piece = this.pieces[i];
      spin(piece, dt, 2);
      piece.position.y = 0.3 + Math.sin(this.time + i) * 0.1;
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(piece))) {
        this.scene?.remove(piece);
        this.pieces.splice(i, 1);
        this.score++;
        const piGeo = new THREE.IcosahedronGeometry(0.18, 1);
        const piMat = glowMaterial(PALETTE.neonYellow, 1);
        const np = new THREE.Mesh(piGeo, piMat);
        np.position.set((Math.random() - 0.5) * 14, 0.3, (Math.random() - 0.5) * 14);
        ctx.scene.add(np);
        ctx.registerTeardown(piGeo);
        ctx.registerTeardown(piMat);
        this.pieces.push(np);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const p of this.pieces) ctx.scene?.remove(p);
    this.pieces = [];
  }
}
