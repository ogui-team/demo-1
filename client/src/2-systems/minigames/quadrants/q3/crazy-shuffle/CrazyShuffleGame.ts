/**
 * 2-systems/minigames/quadrants/q3/crazy-shuffle/CrazyShuffleGame.ts
 * Game 30 — Crazy Shuffle. Match colors as the wheel rotates.
 * Move selector: arrows/WASD. Lock color: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class CrazyShuffleGame implements Minigame {
  readonly id = minigameId('q3_crazy_shuffle');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private wheel: THREE.Group | null = null;
  private segments: THREE.Mesh[] = [];
  private selector: THREE.Mesh | null = null;
  private selAngle = 0;
  private score = 0;
  private time = 0;
  private wheelAngle = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(10, 10);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    this.wheel = new THREE.Group();
    const colors = [PALETTE.neonRed, PALETTE.neonGreen, PALETTE.neonCyan, PALETTE.neonYellow];
    for (let i = 0; i < 4; i++) {
      const geo = new THREE.CylinderGeometry(0.7, 0.7, 0.2, 12);
      const mat = glowMaterial(colors[i], 1);
      const seg = new THREE.Mesh(geo, mat);
      seg.position.set(0, 0, 0);
      seg.rotation.y = (i * Math.PI) / 2;
      seg.position.x = 1.4;
      this.wheel!.add(seg);
      ctx.scene.add(seg);
      ctx.registerTeardown(geo);
      ctx.registerTeardown(mat);
      this.segments.push(seg);
    }
    ctx.scene.add(this.wheel);

    const sGeo = new THREE.ConeGeometry(0.15, 0.5, 4);
    const sMat = mat(PALETTE.neonCyan);
    this.selector = new THREE.Mesh(sGeo, sMat);
    this.selector.position.set(1.6, 0.3, 0);
    this.selector.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.selector);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    if (left) this.selAngle -= dt * 3;
    if (right) this.selAngle += dt * 3;

    this.wheelAngle += dt * 0.8;
    if (this.wheel) this.wheel.rotation.y = this.wheelAngle;

    const sa = this.selAngle;
    if (this.selector) {
      this.selector.position.x = Math.cos(sa) * 1.6;
      this.selector.position.z = Math.sin(sa) * 1.6;
      this.selector.lookAt(0, 0.3, 0);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.selector) {
      // Check if selector points at matching color segment
      const seg = this.segments[Math.floor(((sa / (Math.PI * 2)) * 4 + 4) % 4)];
      if (seg) {
        (seg.material as THREE.MeshPhongMaterial).emissiveIntensity = 3;
        this.score++;
        setTimeout(() => (seg.material as THREE.MeshPhongMaterial).emissiveIntensity = 1, 200);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.wheel) ctx.scene?.remove(this.wheel);
    if (this.selector) { ctx.scene?.remove(this.selector); this.selector = null; }
    for (const s of this.segments) ctx.scene?.remove(s);
    this.segments = [];
  }
}
