/**
 * 2-systems/minigames/quadrants/q2/spread-fire/SpreadFireGame.ts
 * Game 22 — Spread Fire. Contain the spreading fire by isolating burning blocks.
 * Click blocks to isolate. Move cursor: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class SpreadFireGame implements Minigame {
  readonly id = minigameId('q2_spread_fire');

  private scene: THREE.Group | null = null;
  private cursor: THREE.Mesh | null = null;
  private blocks: THREE.Mesh[] = [];
  private time = 0;
  private spreadTimer = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(24, 24);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const cGeo = new THREE.SphereGeometry(0.25, 8, 8);
    const cMat = mat(PALETTE.neonCyan);
    this.cursor = new THREE.Mesh(cGeo, cMat);
    this.cursor.position.set(0, 0.4, 0);
    ctx.scene.add(this.cursor);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 25; i++) {
      const bGeo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
      const bMat = mat(PALETTE.slateGray);
      const block = new THREE.Mesh(bGeo, bMat);
      block.position.set(-6 + Math.random() * 12, 0.45, -6 + Math.random() * 12);
      (block.userData as { burning: boolean }).burning = false;
      ctx.scene.add(block);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.blocks.push(block);
    }
    // Start one burning
    if (this.blocks[0]) {
      (this.blocks[0].userData as { burning: boolean }).burning = true;
      (this.blocks[0].material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonOrange);
      (this.blocks[0].material as THREE.MeshLambertMaterial).emissive = new THREE.Color(PALETTE.neonOrange);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -6), 6);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -6), 6);
      this.cursor.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    this.spreadTimer += dt;
    if (this.spreadTimer > 0.8) {
      this.spreadTimer = 0;
      const burning = this.blocks.filter(b => (b.userData as { burning: boolean }).burning);
      for (const b of burning) {
        for (const t of this.blocks) {
          if ((t.userData as { burning: boolean }).burning) continue;
          if (b.position.distanceTo(t.position) < 1.2 && Math.random() < 0.4) {
            (t.userData as { burning: boolean }).burning = true;
            (t.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonOrange);
            (t.material as THREE.MeshLambertMaterial).emissive = new THREE.Color(PALETTE.neonOrange);
          }
        }
      }
    }

    const cbox = new THREE.Box3().setFromObject(this.cursor!);
    for (const b of this.blocks) {
      if (cbox.intersectsBox(new THREE.Box3().setFromObject(b)) && (keys.has('Space') || input?.pointerDown === true)) {
        (b.userData as { burning: boolean }).burning = false;
        (b.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonGreen);
        this.score++;
      }
      spin(b, dt, 0.5);
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.cursor) { ctx.scene?.remove(this.cursor); this.cursor = null; }
    for (const b of this.blocks) ctx.scene?.remove(b);
    this.blocks = [];
  }
}
