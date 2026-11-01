/**
 * 2-systems/minigames/quadrants/q2/meong/MeongGame.ts
 * Game 19 — Meong. Eat dots, grow longer. Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class MeongGame implements Minigame {
  readonly id = minigameId('q2_meong');

  private scene: THREE.Group | null = null;
  private head: THREE.Mesh | null = null;
  private body: THREE.Mesh[] = [];
  private food: THREE.Mesh | null = null;
  private dirX = 0;
  private dirZ = 1;
  private moveTimer = 0;
  private score = 0;
  private time = 0;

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

    const hGeo = new THREE.SphereGeometry(0.35, 10, 10);
    const hMat = glowMaterial(PALETTE.neonGreen, 1.2);
    this.head = new THREE.Mesh(hGeo, hMat);
    this.head.position.set(0, 0.4, 0);
    ctx.scene.add(this.head);
    ctx.registerTeardown(hGeo);
    ctx.registerTeardown(hMat);

    const fGeo = new THREE.SphereGeometry(0.2, 8, 8);
    const fMat = mat(PALETTE.neonPink);
    this.food = new THREE.Mesh(fGeo, fMat);
    this.food.position.set(3, 0.4, 3);
    ctx.scene.add(this.food);
    ctx.registerTeardown(fGeo);
    ctx.registerTeardown(fMat);
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (keys.has('ArrowLeft') || keys.has('KeyA')) { this.dirX = -1; this.dirZ = 0; }
    if (keys.has('ArrowRight') || keys.has('KeyD')) { this.dirX = 1; this.dirZ = 0; }
    if (keys.has('ArrowUp') || keys.has('KeyW')) { this.dirX = 0; this.dirZ = -1; }
    if (keys.has('ArrowDown') || keys.has('KeyS')) { this.dirX = 0; this.dirZ = 1; }

    this.moveTimer += dt;
    if (this.moveTimer > 0.15 && this.head) {
      this.moveTimer = 0;
      this.head.position.x += this.dirX * 0.7;
      this.head.position.z += this.dirZ * 0.7;
      this.head.position.x = Math.min(Math.max(this.head.position.x, -5.5), 5.5);
      this.head.position.z = Math.min(Math.max(this.head.position.z, -5.5), 5.5);
      for (let i = this.body.length - 1; i >= 0; i--) {
        const prev = i === 0 ? this.head! : this.body[i - 1];
        this.body[i].position.copy(prev.position);
      }
    }
    if (this.head) {
      spin(this.head, dt, 2);
      this.head.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    if (this.food && this.head) {
      if (this.head.position.distanceTo(this.food.position) < 0.5) {
        this.score++;
        const segGeo = new THREE.SphereGeometry(0.3, 8, 8);
        const segMat = mat(PALETTE.neonGreen);
        const seg = new THREE.Mesh(segGeo, segMat);
        seg.position.copy(this.body.length > 0 ? this.body[this.body.length - 1].position : this.head.position);
        ctx.scene.add(seg);
        ctx.registerTeardown(segGeo);
        ctx.registerTeardown(segMat);
        this.body.push(seg);
        this.food.position.set(-5 + Math.random() * 10, 0.4, -5 + Math.random() * 10);
      }
    }
    for (const seg of this.body) spin(seg, dt, 1);
  }

  teardown(ctx: MinigameContext): void {
    if (this.head) { ctx.scene?.remove(this.head); this.head = null; }
    if (this.food) { ctx.scene?.remove(this.food); this.food = null; }
    for (const b of this.body) ctx.scene?.remove(b);
    this.body = [];
  }
}
