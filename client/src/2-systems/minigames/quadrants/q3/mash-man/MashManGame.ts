/**
 * 2-systems/minigames/quadrants/q3/mash-man/MashManGame.ts
 * Game 37 — Mash Man. Navigate a maze and collect items.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const MAN_COLOR = 0xff6600;
const ITEM_COLOR = 0x00ffff;

export class MashManGame implements Minigame {
  readonly id = minigameId('q3_mash_man');

  private scene: THREE.Group | null = null;
  private man: THREE.Mesh | null = null;
  private items: THREE.Mesh[] = [];
  private walls: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const mGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
    const mMat = new THREE.MeshLambertMaterial({ color: MAN_COLOR });
    this.man = new THREE.Mesh(mGeo, mMat);
    this.man.position.set(0, 0.4, 0);
    ctx.scene.add(this.man);
    ctx.registerTeardown(mGeo);
    ctx.registerTeardown(mMat);

    // Items
    for (let i = 0; i < 10; i++) {
      const iGeo = new THREE.SphereGeometry(0.2, 12, 12);
      const iMat = new THREE.MeshLambertMaterial({ color: ITEM_COLOR });
      const item = new THREE.Mesh(iGeo, iMat);
      item.position.set((Math.random() - 0.5) * 10, 0.3, (Math.random() - 0.5) * 10);
      ctx.scene.add(item);
      ctx.registerTeardown(iGeo);
      ctx.registerTeardown(iMat);
      this.items.push(item);
    }

    // Walls
    for (let i = 0; i < 15; i++) {
      const wGeo = new THREE.BoxGeometry(1, 1, 1);
      const wMat = new THREE.MeshLambertMaterial({ color: 0x888888 });
      const wall = new THREE.Mesh(wGeo, wMat);
      wall.position.set((Math.random() - 0.5) * 8, 0.5, (Math.random() - 0.5) * 8);
      ctx.scene.add(wall);
      ctx.registerTeardown(wGeo);
      ctx.registerTeardown(wMat);
      this.walls.push(wall);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.man) return;

    this.man.position.x += this.moveX * 4 * dt;
    this.man.position.z += this.moveZ * 4 * dt;
    this.man.position.x = Math.min(Math.max(this.man.position.x, -5), 5);
    this.man.position.z = Math.min(Math.max(this.man.position.z, -5), 5);

    const manBox = new THREE.Box3().setFromObject(this.man);

    for (const item of this.items) {
      if (manBox.intersectsBox(new THREE.Box3().setFromObject(item))) {
        this.scene?.remove(item);
        this.items.splice(this.items.indexOf(item), 1);
        this.score++;
      }
    }

    for (const wall of this.walls) {
      if (manBox.intersectsBox(new THREE.Box3().setFromObject(wall))) {
        this.score--;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.man) { ctx.scene?.remove(this.man); this.man = null; }
    for (const item of this.items) {
      ctx.scene?.remove(item);
    }
    this.items = [];
    for (const wall of this.walls) {
      ctx.scene?.remove(wall);
    }
    this.walls = [];
  }
}