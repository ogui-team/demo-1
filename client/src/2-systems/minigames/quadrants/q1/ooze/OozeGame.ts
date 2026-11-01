/**
 * 2-systems/minigames/quadrants/q1/ooze/OozeGame.ts
 * Game 05 — Ooze. Guide the ooze blob to absorb smaller blobs, avoid big ones.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class OozeGame implements Minigame {
  readonly id = minigameId('q1_ooze');

  private scene: THREE.Group | null = null;
  private ooze: THREE.Mesh | null = null;
  private blobs: THREE.Mesh[] = [];
  private time = 0;
  private moveX = 0;
  private moveZ = 0;
  private size = 1;
  private score = 0;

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

    const oGeo = new THREE.SphereGeometry(0.5, 12, 12);
    const oMat = glowMaterial(PALETTE.neonGreen, 1.2);
    this.ooze = new THREE.Mesh(oGeo, oMat);
    this.ooze.position.set(0, 0.5, 0);
    ctx.scene.add(this.ooze);
    ctx.registerTeardown(oGeo);
    ctx.registerTeardown(oMat);

    for (let i = 0; i < 10; i++) {
      const bGeo = new THREE.SphereGeometry(0.3 + Math.random() * 0.3, 10, 10);
      const bMat = mat(PALETTE.neonPink);
      const blob = new THREE.Mesh(bGeo, bMat);
      blob.position.set(-8 + Math.random() * 16, 0.3, -8 + Math.random() * 16);
      ctx.scene.add(blob);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.blobs.push(blob);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ooze) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ooze.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.ooze.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.ooze.position.x = Math.min(Math.max(this.ooze.position.x, -9), 9);
      this.ooze.position.z = Math.min(Math.max(this.ooze.position.z, -9), 9);
      this.ooze.position.y = 0.5 + bob(this.time, 2, 0.1);
      spin(this.ooze, dt, 1);
    }

    const obox = new THREE.Box3().setFromObject(this.ooze!);
    for (let i = this.blobs.length - 1; i >= 0; i--) {
      const blob = this.blobs[i];
      spin(blob, dt, 0.8);
      if (obox.intersectsBox(new THREE.Box3().setFromObject(blob))) {
        this.scene?.remove(blob);
        this.blobs.splice(i, 1);
        this.size += 0.1;
        this.score++;
        if (this.ooze) this.ooze.scale.setScalar(this.size);
        const bGeo = new THREE.SphereGeometry(0.3 + Math.random() * 0.3, 10, 10);
        const bMat = mat(PALETTE.neonPink);
        const nb = new THREE.Mesh(bGeo, bMat);
        nb.position.set(-8 + Math.random() * 16, 0.3, -8 + Math.random() * 16);
        ctx.scene.add(nb);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.blobs.push(nb);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ooze) { ctx.scene?.remove(this.ooze); this.ooze = null; }
    for (const b of this.blobs) ctx.scene?.remove(b);
    this.blobs = [];
  }
}
