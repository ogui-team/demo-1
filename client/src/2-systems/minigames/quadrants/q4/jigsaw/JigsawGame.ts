/**
 * 2-systems/minigames/quadrants/q4/jigsaw/JigsawGame.ts
 * Game 49 — Jigsaw. Arrange pieces into the glowing zone.
 * Move cursor: arrows/WASD. Grab/release: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class JigsawGame implements Minigame {
  readonly id = minigameId('q4_jigsaw');

  private scene: THREE.Group | null = null;
  private cursor: THREE.Mesh | null = null;
  private pieces: THREE.Mesh[] = [];
  private held: THREE.Mesh | null = null;
  private zone: THREE.Mesh | null = null;
  private placed = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(20, 20);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const cGeo = new THREE.CircleGeometry(1.2, 12);
    const cMat = glowMaterial(PALETTE.neonCyan, 1);
    this.zone = new THREE.Mesh(cGeo, cMat);
    this.zone.rotation.x = -Math.PI / 2;
    this.zone.position.set(0, 0.06, 0);
    ctx.scene.add(this.zone);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    const cuGeo = new THREE.SphereGeometry(0.2, 8, 8);
    const cuMat = mat(PALETTE.neonYellow);
    this.cursor = new THREE.Mesh(cuGeo, cuMat);
    this.cursor.position.set(0, 0.4, 0);
    ctx.scene.add(this.cursor);
    ctx.registerTeardown(cuGeo);
    ctx.registerTeardown(cuMat);

    for (let i = 0; i < 6; i++) {
      const pGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
      const pMat = mat(PALETTE.slateGray);
      const piece = new THREE.Mesh(pGeo, pMat);
      piece.position.set(-2 + i * 1.5, 0.4, 0);
      ctx.scene.add(piece);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
      this.pieces.push(piece);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -3), 3);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -3), 3);
      this.cursor.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && !this.held) {
      for (const p of this.pieces) {
        if (this.cursor && this.cursor.position.distanceTo(p.position) < 0.8) {
          this.held = p;
          (p.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonCyan);
          break;
        }
      }
    }
    if (!(keys.has('Space') || input?.pointerDown === true) && this.held) {
      (this.held.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.slateGray);
      this.held = null;
    }

    if (this.held && this.cursor) {
      this.held.position.x = this.cursor.position.x;
      this.held.position.z = this.cursor.position.z;
      this.held.position.y = 0.4;
      if (this.zone && this.held.position.distanceTo(this.zone.position) < 1) {
        this.scene?.remove(this.held);
        this.pieces = this.pieces.filter(p => p !== this.held);
        this.placed++;
        this.held = null;
      }
    }
    if (this.cursor) spin(this.cursor, dt, 2);
    for (const p of this.pieces) spin(p, dt, 1);
  }

  teardown(ctx: MinigameContext): void {
    if (this.cursor) { ctx.scene?.remove(this.cursor); this.cursor = null; }
    if (this.zone) { ctx.scene?.remove(this.zone); this.zone = null; }
    for (const p of this.pieces) ctx.scene?.remove(p);
    this.pieces = [];
  }
}
