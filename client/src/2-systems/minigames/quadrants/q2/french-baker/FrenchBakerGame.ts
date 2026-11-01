/**
 * 2-systems/minigames/quadrants/q2/french-baker/FrenchBakerGame.ts
 * Game 17 — French Baker. Catch falling baguettes in your tray.
 * Move tray: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class FrenchBakerGame implements Minigame {
  readonly id = minigameId('q2_french_baker');

  private scene: THREE.Group | null = null;
  private tray: THREE.Mesh | null = null;
  private baguettes: THREE.Mesh[] = [];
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
    const tMat = mat(PALETTE.silver);
    this.tray = new THREE.Mesh(tGeo, tMat);
    this.tray.position.set(0, 0.3, 0);
    ctx.scene.add(this.tray);
    ctx.registerTeardown(tGeo);
    ctx.registerTeardown(tMat);

    for (let i = 0; i < 5; i++) {
      const bGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.9, 8);
      const bMat = mat(PALETTE.neonOrange);
      const baguette = new THREE.Mesh(bGeo, bMat);
      baguette.position.set(-8 + Math.random() * 16, 6, -4 + Math.random() * 8);
      ctx.scene.add(baguette);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.baguettes.push(baguette);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.tray) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      this.tray.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 7 * dt;
      this.tray.position.x = Math.min(Math.max(this.tray.position.x, -9), 9);
      this.tray.position.z = Math.sin(this.time) * 2;
    }

    const tbox = new THREE.Box3().setFromObject(this.tray!);
    for (let i = this.baguettes.length - 1; i >= 0; i--) {
      const b = this.baguettes[i];
      b.position.y -= 4 * dt;
      if (b.position.y < 0.2) {
        b.position.y = 6;
        b.position.x = -8 + Math.random() * 16;
        b.position.z = -4 + Math.random() * 8;
      }
      spin(b, dt, 2);
      if (tbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
        this.score++;
        b.position.y = 6;
        b.position.x = -8 + Math.random() * 16;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.tray) { ctx.scene?.remove(this.tray); this.tray = null; }
    for (const b of this.baguettes) ctx.scene?.remove(b);
    this.baguettes = [];
  }
}
