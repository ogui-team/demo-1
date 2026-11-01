/**
 * 2-systems/minigames/quadrants/q4/dedant/DedantGame.ts
 * Game 46 — Dedant. Guide the ant to sugar cubes.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class DedantGame implements Minigame {
  readonly id = minigameId('q4_dedant');

  private scene: THREE.Group | null = null;
  private ant: THREE.Mesh | null = null;
  private sugars: THREE.Mesh[] = [];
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

    const aGeo = new THREE.CapsuleGeometry(0.25, 0.7, 4, 8);
    const aMat = mat(PALETTE.slateGray);
    this.ant = new THREE.Mesh(aGeo, aMat);
    this.ant.position.set(0, 0.4, 0);
    ctx.scene.add(this.ant);
    ctx.registerTeardown(aGeo);
    ctx.registerTeardown(aMat);

    for (let i = 0; i < 8; i++) {
      const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const sMat = glowMaterial(PALETTE.neonYellow, 1);
      const sugar = new THREE.Mesh(sGeo, sMat);
      sugar.position.set(-8 + Math.random() * 16, 0.25, -8 + Math.random() * 16);
      ctx.scene.add(sugar);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.sugars.push(sugar);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ant) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ant.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.ant.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.ant.position.x = Math.min(Math.max(this.ant.position.x, -8), 8);
      this.ant.position.z = Math.min(Math.max(this.ant.position.z, -8), 8);
      this.ant.position.y = 0.4 + bob(this.time, 4, 0.06);
      spin(this.ant, dt, 3);
    }

    const abox = new THREE.Box3().setFromObject(this.ant!);
    for (let i = this.sugars.length - 1; i >= 0; i--) {
      const s = this.sugars[i];
      spin(s, dt, 2);
      s.position.y = 0.25 + Math.sin(this.time + i) * 0.08;
      if (abox.intersectsBox(new THREE.Box3().setFromObject(s))) {
        this.scene?.remove(s);
        this.sugars.splice(i, 1);
        this.score++;
        const sGeo = new THREE.SphereGeometry(0.2, 8, 8);
        const sMat = glowMaterial(PALETTE.neonYellow, 1);
        const ns = new THREE.Mesh(sGeo, sMat);
        ns.position.set(-8 + Math.random() * 16, 0.25, -8 + Math.random() * 16);
        ctx.scene.add(ns);
        ctx.registerTeardown(sGeo);
        ctx.registerTeardown(sMat);
        this.sugars.push(ns);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ant) { ctx.scene?.remove(this.ant); this.ant = null; }
    for (const s of this.sugars) ctx.scene?.remove(s);
    this.sugars = [];
  }
}
