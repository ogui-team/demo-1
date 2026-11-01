/**
 * 2-systems/minigames/quadrants/q1/alfredo/AlfredoGame.ts
 * Game 09 — Alfredo and the Fettucini. Toss pasta at hungry customers.
 * Aim: arrows/WASD. Toss: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class AlfredoGame implements Minigame {
  readonly id = minigameId('q1_alfredo');

  private scene: THREE.Group | null = null;
  private chef: THREE.Mesh | null = null;
  private pasta: THREE.Mesh | null = null;
  private customers: THREE.Mesh[] = [];
  private tossing = 0;
  private score = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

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

    const cGeo = new THREE.CapsuleGeometry(0.35, 1, 4, 8);
    const cMat = mat(PALETTE.neonYellow);
    this.chef = new THREE.Mesh(cGeo, cMat);
    this.chef.position.set(-4, 0.8, 0);
    ctx.scene.add(this.chef);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    const pGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.5, 8);
    const pMat = mat(PALETTE.neonOrange);
    this.pasta = new THREE.Mesh(pGeo, pMat);
    this.pasta.position.set(-4, 0.8, 0);
    this.pasta.visible = false;
    ctx.scene.add(this.pasta);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 5; i++) {
      const cuGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
      const cuMat = glowMaterial(PALETTE.neonPink, 1);
      const customer = new THREE.Mesh(cuGeo, cuMat);
      customer.position.set(3 + i * 2.5, 0.7, (Math.random() - 0.5) * 5);
      ctx.scene.add(customer);
      ctx.registerTeardown(cuGeo);
      ctx.registerTeardown(cuMat);
      this.customers.push(customer);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.chef) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.chef.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.chef.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.chef.position.x = Math.min(Math.max(this.chef.position.x, -7), 7);
      this.chef.position.z = Math.min(Math.max(this.chef.position.z, -7), 7);
      this.chef.position.y = 0.8 + bob(this.time, 2, 0.08);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.tossing <= 0 && this.pasta && this.chef) {
      this.tossing = 1;
      this.pasta.visible = true;
      this.pasta.position.copy(this.chef.position);
      this.pasta.position.y = 0.8;
    }

    if (this.tossing > 0 && this.pasta) {
      this.tossing -= dt;
      this.pasta.position.z += 8 * dt;
      this.pasta.position.y = 0.8 + Math.sin(this.tossing * 5) * 0.5;
      if (this.pasta.position.z > 8) {
        this.pasta.visible = false;
        this.pasta.position.z = 0;
        this.tossing = 0;
      }
      const pbox = new THREE.Box3().setFromObject(this.pasta);
      for (let i = this.customers.length - 1; i >= 0; i--) {
        const c = this.customers[i];
        if (pbox.intersectsBox(new THREE.Box3().setFromObject(c))) {
          this.pasta.visible = false;
          this.pasta.position.z = 0;
          this.tossing = 0;
          c.position.set(3 + Math.random() * 8, 0.7, (Math.random() - 0.5) * 6);
          this.score++;
          break;
        }
      }
    }

    for (const c of this.customers) {
      spin(c, dt, 0.5);
      c.position.y = 0.7 + Math.sin(this.time) * 0.05;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.chef) { ctx.scene?.remove(this.chef); this.chef = null; }
    if (this.pasta) { ctx.scene?.remove(this.pasta); this.pasta = null; }
    for (const c of this.customers) ctx.scene?.remove(c);
    this.customers = [];
  }
}
