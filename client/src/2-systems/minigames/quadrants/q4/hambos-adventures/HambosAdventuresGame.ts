/**
 * 2-systems/minigames/quadrants/q4/hambos-adventures/HambosAdventuresGame.ts
 * Game 47 — Hambo's Adventures. Platform adventure game.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const HAMBO_COLOR = 0xff6600;
const PLATFORM_COLOR = 0x888888;

export class HambosAdventuresGame implements Minigame {
  readonly id = minigameId('q4_hambos_adventures');

  private scene: THREE.Group | null = null;
  private hambo: THREE.Mesh | null = null;
  private platforms: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const hGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
    const hMat = new THREE.MeshLambertMaterial({ color: HAMBO_COLOR });
    this.hambo = new THREE.Mesh(hGeo, hMat);
    this.hambo.position.set(0, 0.4, 0);
    ctx.scene.add(this.hambo);
    ctx.registerTeardown(hGeo);
    ctx.registerTeardown(hMat);

    for (let i = 0; i < 8; i++) {
      const pGeo = new THREE.BoxGeometry(3, 0.5, 3);
      const pMat = new THREE.MeshLambertMaterial({ color: PLATFORM_COLOR });
      const platform = new THREE.Mesh(pGeo, pMat);
      platform.position.set((Math.random() - 0.5) * 8, 0.25, -3 - i * 3);
      ctx.scene.add(platform);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
      this.platforms.push(platform);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.hambo) return;

    this.hambo.position.x += this.moveX * 4 * dt;
    this.hambo.position.z += this.moveZ * 4 * dt;
    this.hambo.position.x = Math.min(Math.max(this.hambo.position.x, -5), 5);
    this.hambo.position.z = Math.min(Math.max(this.hambo.position.z, -5), -2);

    const hamboBox = new THREE.Box3().setFromObject(this.hambo);
    for (const platform of this.platforms) {
      if (hamboBox.intersectsBox(new THREE.Box3().setFromObject(platform))) {
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.hambo) { ctx.scene?.remove(this.hambo); this.hambo = null; }
    for (const platform of this.platforms) {
      ctx.scene?.remove(platform);
    }
    this.platforms = [];
  }
}