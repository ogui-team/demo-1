/**
 * 2-systems/minigames/quadrants/q2/chill-out/ChillOutGame.ts
 * Game 14 — Chill Out. Ice-skate across the rink, hit score zones.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class ChillOutGame implements Minigame {
  readonly id = minigameId('q2_chill_out');

  private scene: THREE.Group | null = null;
  private skater: THREE.Mesh | null = null;
  private ice: THREE.Mesh | null = null;
  private zones: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const iceGeo = new THREE.PlaneGeometry(24, 24);
    const iceMat = ghostMat(PALETTE.neonCyan, 0.3);
    this.ice = new THREE.Mesh(iceGeo, iceMat);
    this.ice.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.ice);
    ctx.registerTeardown(iceGeo);
    ctx.registerTeardown(iceMat);

    const sGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.skater = new THREE.Mesh(sGeo, sMat);
    this.skater.position.set(0, 0.4, 0);
    ctx.scene.add(this.skater);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    for (let i = 0; i < 6; i++) {
      const zGeo = new THREE.CircleGeometry(0.7, 10);
      const zMat = glowMaterial(PALETTE.neonPink, 1);
      const zone = new THREE.Mesh(zGeo, zMat);
      zone.rotation.x = -Math.PI / 2;
      zone.position.set(-8 + Math.random() * 16, 0.06, -8 + Math.random() * 16);
      ctx.scene.add(zone);
      ctx.registerTeardown(zGeo);
      ctx.registerTeardown(zMat);
      this.zones.push(zone);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.skater) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.skater.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.skater.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.skater.position.x = Math.min(Math.max(this.skater.position.x, -10), 10);
      this.skater.position.z = Math.min(Math.max(this.skater.position.z, -10), 10);
      this.skater.position.y = 0.4 + bob(this.time, 4, 0.08);
      spin(this.skater, dt, 2);
    }

    const pbox = new THREE.Box3().setFromObject(this.skater!);
    for (const z of this.zones) {
      spin(z, dt, 1);
      z.position.y = 0.06 + bob(this.time, 2, 0.05);
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(z))) {
        (z.material as THREE.MeshPhongMaterial).emissiveIntensity = 3;
        this.score++;
        z.position.set(-8 + Math.random() * 16, 0.06, -8 + Math.random() * 16);
      } else {
        (z.material as THREE.MeshPhongMaterial).emissiveIntensity = 1;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.skater) { ctx.scene?.remove(this.skater); this.skater = null; }
    if (this.ice) { ctx.scene?.remove(this.ice); this.ice = null; }
    for (const z of this.zones) ctx.scene?.remove(z);
    this.zones = [];
  }
}
