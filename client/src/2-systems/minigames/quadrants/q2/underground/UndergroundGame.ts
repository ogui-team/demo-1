/**
 * 2-systems/minigames/quadrants/q2/underground/UndergroundGame.ts
 * Game 25 — Underground. Mine for gems while avoiding rocks.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const MINER_COLOR = 0xff6600;
const GEM_COLOR = 0x00ff00;
const ROCK_COLOR = 0x888888;

export class UndergroundGame implements Minigame {
  readonly id = minigameId('q2_underground');

  private scene: THREE.Group | null = null;
  private miner: THREE.Mesh | null = null;
  private gems: THREE.Mesh[] = [];
  private rocks: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const minerGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
    const minerMat = new THREE.MeshLambertMaterial({ color: MINER_COLOR });
    this.miner = new THREE.Mesh(minerGeo, minerMat);
    this.miner.position.set(0, 0.4, 0);
    ctx.scene.add(this.miner);
    ctx.registerTeardown(minerGeo);
    ctx.registerTeardown(minerMat);

    for (let i = 0; i < 15; i++) {
      const gGeo = new THREE.SphereGeometry(0.2, 12, 12);
      const gMat = new THREE.MeshLambertMaterial({ color: GEM_COLOR });
      const gem = new THREE.Mesh(gGeo, gMat);
      gem.position.set((Math.random() - 0.5) * 12, 0.3, (Math.random() - 0.5) * 12);
      ctx.scene.add(gem);
      ctx.registerTeardown(gGeo);
      ctx.registerTeardown(gMat);
      this.gems.push(gem);
    }

    for (let i = 0; i < 10; i++) {
      const rGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
      const rMat = new THREE.MeshLambertMaterial({ color: ROCK_COLOR });
      const rock = new THREE.Mesh(rGeo, rMat);
      rock.position.set((Math.random() - 0.5) * 12, 0.2, (Math.random() - 0.5) * 12);
      ctx.scene.add(rock);
      ctx.registerTeardown(rGeo);
      ctx.registerTeardown(rMat);
      this.rocks.push(rock);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.miner) return;

    this.miner.position.x += this.moveX * 4 * dt;
    this.miner.position.z += this.moveZ * 4 * dt;
    this.miner.position.x = Math.min(Math.max(this.miner.position.x, -6), 6);
    this.miner.position.z = Math.min(Math.max(this.miner.position.z, -6), 6);

    const minerBox = new THREE.Box3().setFromObject(this.miner);

    for (const gem of this.gems) {
      if (minerBox.intersectsBox(new THREE.Box3().setFromObject(gem))) {
        this.scene?.remove(gem);
        this.gems.splice(this.gems.indexOf(gem), 1);
        this.score++;
      }
    }

    for (const rock of this.rocks) {
      if (minerBox.intersectsBox(new THREE.Box3().setFromObject(rock))) {
        this.scene?.remove(rock);
        this.rocks.splice(this.rocks.indexOf(rock), 1);
        this.score--;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.miner) { ctx.scene?.remove(this.miner); this.miner = null; }
    for (const gem of this.gems) {
      ctx.scene?.remove(gem);
    }
    this.gems = [];
    for (const rock of this.rocks) {
      ctx.scene?.remove(rock);
    }
    this.rocks = [];
  }
}