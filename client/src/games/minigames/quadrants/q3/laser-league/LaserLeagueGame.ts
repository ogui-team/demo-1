/**
 * 2-systems/minigames/quadrants/q3/laser-league/LaserLeagueGame.ts
 * Game 39 — Laser League. Dodge laser beams in an arena.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';
import { RotatingSweep } from '../../../../../2-systems/gameplay/systems/hazard/RotatingSweep';

export class LaserLeagueGame implements Minigame {
  readonly id = minigameId('q3_laser_league');

  private scene: THREE.Group | null = null;
  private arena: THREE.Mesh | null = null;
  private player: THREE.Mesh | null = null;
  private lasers: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private rotatingSweep: RotatingSweep | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const aGeo = new THREE.BoxGeometry(10, 0.5, 10);
    const aMat = mat(PALETTE.slateGray);
    this.arena = new THREE.Mesh(aGeo, aMat);
    this.arena.position.set(0, 0, 0);
    this.arena.rotation.x = Math.PI / 2;
    ctx.scene.add(this.arena);
    ctx.registerTeardown(aGeo);
    ctx.registerTeardown(aMat);

    this.rotatingSweep = new RotatingSweep({
      centre: { x: 0, z: 0 },
      length: 5,
      width: 0.3,
      angularSpeed: 2,
      startAngle: 0,
    });

    const pGeo = new THREE.SphereGeometry(0.3, 12, 12);
    const pMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.3, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 16; i++) {
      const lGeo = new THREE.BoxGeometry(0.1, 5, 0.1);
      const lMat = mat(PALETTE.neonRed);
      const laser = new THREE.Mesh(lGeo, lMat);
      laser.position.set((Engine.random.next() - 0.5) * 8, 2.5, -2 - i * 1.5);
      laser.rotation.z = Math.PI / 2;
      ctx.scene.add(laser);
      ctx.registerTeardown(lGeo);
      ctx.registerTeardown(lMat);
      this.lasers.push(laser);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -5), 5);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -5), 5);
      this.player.position.y = 0.3 + bob(this.time, 3, 0.05);
      spin(this.player, dt, 2);
    }

    if (this.player) {
      const pbox = new THREE.Box3().setFromObject(this.player);
      for (let i = this.lasers.length - 1; i >= 0; i--) {
        const laser = this.lasers[i];
        laser.rotation.z += dt * 2;
        if (pbox.intersectsBox(new THREE.Box3().setFromObject(laser))) {
          this.score = Math.max(0, this.score - 1);
          laser.position.set((Engine.random.next() - 0.5) * 8, 2.5, -2 - i * 1.5);
        }
        this.score += dt * 0.1;
      }
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.arena) { ctx.scene?.remove(this.arena); this.arena = null; }
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const l of this.lasers) ctx.scene?.remove(l);
    this.lasers = [];
  }
}
