/**
 * 2-systems/minigames/quadrants/q4/jigsaw/JigsawGame.ts
 * Game 49 — Jigsaw. Solve a jigsaw puzzle.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0xff6600;
const PIECE_COLOR = 0x00ffff;

export class JigsawGame implements Minigame {
  readonly id = minigameId('q4_jigsaw');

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

    for (let i = 0; i < 30; i++) {
      const piGeo = new THREE.BoxGeometry(0.3, 0.3, 0.3);
      const piMat = new THREE.MeshLambertMaterial({ color: PIECE_COLOR });
      const piece = new THREE.Mesh(piGeo, piMat);
      piece.position.set((Math.random() - 0.5) * 10, 0.15, (Math.random() - 0.5) * 10);
      ctx.scene.add(piece);
      ctx.registerTeardown(piGeo);
      ctx.registerTeardown(piMat);
      this.pieces.push(piece);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 3 * dt;
    this.player.position.z += this.moveZ * 3 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -5), 5);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -5), 5);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (const piece of this.pieces) {
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(piece))) {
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