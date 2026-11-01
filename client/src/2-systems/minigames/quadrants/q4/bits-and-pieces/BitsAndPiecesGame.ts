/**
 * 2-systems/minigames/quadrants/q4/bits-and-pieces/BitsAndPiecesGame.ts
 * Game 42 — Bits and Pieces. Collect scattered pieces.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0x00ffff;
const PIECE_COLOR = 0xffd700;

export class BitsAndPiecesGame implements Minigame {
  readonly id = minigameId('q4_bits_and_pieces');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private pieces: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.25, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 20; i++) {
      const piGeo = new THREE.SphereGeometry(0.15, 12, 12);
      const piMat = new THREE.MeshLambertMaterial({ color: PIECE_COLOR });
      const piece = new THREE.Mesh(piGeo, piMat);
      piece.position.set((Math.random() - 0.5) * 14, 0.2, (Math.random() - 0.5) * 14);
      ctx.scene.add(piece);
      ctx.registerTeardown(piGeo);
      ctx.registerTeardown(piMat);
      this.pieces.push(piece);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const piece = this.pieces[i];
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(piece))) {
        this.scene?.remove(piece);
        this.pieces.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const piece of this.pieces) {
      ctx.scene?.remove(piece);
    }
    this.pieces = [];
  }
}