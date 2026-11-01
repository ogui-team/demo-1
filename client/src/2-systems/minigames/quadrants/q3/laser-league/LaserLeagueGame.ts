/**
 * 2-systems/minigames/quadrants/q3/laser-league/LaserLeagueGame.ts
 * Game 39 — Laser League. Dodge laser beams in an arena.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const ARENA_COLOR = 0x888888;
const LASER_COLOR = 0xff0000;

export class LaserLeagueGame implements Minigame {
  readonly id = minigameId('q1_laser_league');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private lasers: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const aGeo = new THREE.BoxGeometry(10, 0.5, 10);
    const aMat = new THREE.MeshLambertMaterial({ color: ARENA_COLOR });
    const arena = new THREE.Mesh(aGeo, aMat);
    arena.position.set(0, 0, 0);
    arena.rotation.x = Math.PI / 2;
    ctx.scene.add(arena);
    ctx.registerTeardown(aGeo);
    ctx.registerTeardown(aMat);

    const pGeo = new THREE.SphereGeometry(0.3, 12, 12);
    const pMat = new THREE.MeshLambertMaterial({ color: 0x00ffff });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.3, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 16; i++) {
      const lGeo = new THREE.BoxGeometry(0.1, 5, 0.1);
      const lMat = new THREE.MeshLambertMaterial({ color: LASER_COLOR });
      const laser = new THREE.Mesh(lGeo, lMat);
      laser.position.set((Math.random() - 0.5) * 8, 2.5, -2 - i * 1.5);
      laser.rotation.z = Math.PI / 2;
      ctx.scene.add(laser);
      ctx.registerTeardown(lGeo);
      ctx.registerTeardown(lMat);
      this.lasers.push(laser);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -5), 5);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -5), 5);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.lasers.length - 1; i >= 0; i--) {
      const laser = this.lasers[i];
      if (playerBox.intersectsBox(new THREE.Box3().setFromObject(laser))) {
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const laser of this.lasers) {
      ctx.scene?.remove(laser);
    }
    this.lasers = [];
  }
}