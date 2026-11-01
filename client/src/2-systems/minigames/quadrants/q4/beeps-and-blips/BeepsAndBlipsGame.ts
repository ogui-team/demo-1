/**
 * 2-systems/minigames/quadrants/q4/beeps-and-blips/BeepsAndBlipsGame.ts
 * Game 43 — Beeps and Blips. Catch falling items in your tray.
 * Move tray: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class BeepsAndBlipsGame implements Minigame {
  readonly id = minigameId('q4_beeps_and_blips');

  private scene: THREE.Group | null = null;
  private tray: THREE.Mesh | null = null;
  private items: THREE.Mesh[] = [];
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

    const tGeo = new THREE.BoxGeometry(1.2, 0.2, 0.6);
    const tMat = glowMaterial(PALETTE.neonOrange, 1.2);
    this.tray = new THREE.Mesh(tGeo, tMat);
    this.tray.position.set(0, 0.3, 0);
    ctx.scene.add(this.tray);
    ctx.registerTeardown(tGeo);
    ctx.registerTeardown(tMat);

    for (let i = 0; i < 15; i++) {
      const iGeo = new THREE.SphereGeometry(0.22, 8, 8);
      const iMat = glowMaterial(PALETTE.neonCyan, 1);
      const item = new THREE.Mesh(iGeo, iMat);
      item.position.set((Math.random() - 0.5) * 14, 5 + i * 1.2, (Math.random() - 0.5) * 6);
      ctx.scene.add(item);
      ctx.registerTeardown(iGeo);
      ctx.registerTeardown(iMat);
      this.items.push(item);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.tray) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      this.tray.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 7 * dt;
      this.tray.position.x = Math.min(Math.max(this.tray.position.x, -7), 7);
      this.tray.position.z = Math.sin(this.time) * 2;
    }

    const tbox = new THREE.Box3().setFromObject(this.tray!);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      item.position.y -= 4 * dt;
      item.position.x += Math.sin(this.time + i) * dt * 0.4;
      spin(item, dt, 2);
      if (item.position.y < 0.2) {
        item.position.y = 8;
        item.position.x = (Math.random() - 0.5) * 14;
        item.position.z = (Math.random() - 0.5) * 6;
      }
      if (tbox.intersectsBox(new THREE.Box3().setFromObject(item))) {
        this.scene?.remove(item);
        this.items.splice(i, 1);
        this.score++;
        const iGeo = new THREE.SphereGeometry(0.22, 8, 8);
        const iMat = glowMaterial(PALETTE.neonCyan, 1);
        const ni = new THREE.Mesh(iGeo, iMat);
        ni.position.set((Math.random() - 0.5) * 14, 8, (Math.random() - 0.5) * 6);
        ctx.scene.add(ni);
        ctx.registerTeardown(iGeo);
        ctx.registerTeardown(iMat);
        this.items.push(ni);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.tray) { ctx.scene?.remove(this.tray); this.tray = null; }
    for (const i of this.items) ctx.scene?.remove(i);
    this.items = [];
  }
}
