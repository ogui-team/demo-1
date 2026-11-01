/**
 * 2-systems/minigames/quadrants/q1/dam-busters/DamBustersGame.ts
 * Game 11 — Dam Busters. Drop bombs on the dam targets.
 * Move plane: arrows/WASD. Drop bomb: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class DamBustersGame implements Minigame {
  readonly id = minigameId('q1_dam_busters');

  private scene: THREE.Group | null = null;
  private plane: THREE.Mesh | null = null;
  private bombs: THREE.Mesh[] = [];
  private targets: THREE.Mesh[] = [];
  private dropTimer = 0;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const pGeo = new THREE.ConeGeometry(0.4, 0.8, 4);
    const pMat = mat(PALETTE.neonOrange);
    this.plane = new THREE.Mesh(pGeo, pMat);
    this.plane.position.set(-8, 2, 0);
    ctx.scene.add(this.plane);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 6; i++) {
      const tGeo = new THREE.BoxGeometry(0.8, 0.3, 1.5);
      const tMat = glowMaterial(PALETTE.neonRed, 1);
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(-2 + i * 2, 0.4, (Math.random() - 0.5) * 6);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.plane) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.plane.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.plane.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.plane.position.x = Math.min(Math.max(this.plane.position.x, -9), 9);
      this.plane.position.z = Math.min(Math.max(this.plane.position.z, -9), 9);
      this.plane.position.y = 2 + bob(this.time, 2, 0.15);
      spin(this.plane, dt, 1);
    }

    this.dropTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.dropTimer > 0.4) {
      this.dropTimer = 0;
      if (this.plane) {
        const bGeo = new THREE.SphereGeometry(0.15, 8, 8);
        const bMat = mat(PALETTE.neonRed);
        const bomb = new THREE.Mesh(bGeo, bMat);
        bomb.position.copy(this.plane.position);
        bomb.position.y = 1.5;
        ctx.scene.add(bomb);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.bombs.push(bomb);
      }
    }

    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const bomb = this.bombs[i];
      bomb.position.y -= 6 * dt;
      bomb.position.x += Math.sin(this.time) * dt * 0.5;
      if (bomb.position.y < 0.2) {
        ctx.scene?.remove(bomb);
        this.bombs.splice(i, 1);
        const bbox = new THREE.Box3().setFromObject(bomb);
        for (let j = this.targets.length - 1; j >= 0; j--) {
          const t = this.targets[j];
          if (bbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
            this.scene?.remove(t);
            this.targets.splice(j, 1);
            this.score++;
            const tGeo = new THREE.BoxGeometry(0.8, 0.3, 1.5);
            const tMat = glowMaterial(PALETTE.neonRed, 1);
            const nt = new THREE.Mesh(tGeo, tMat);
            nt.position.set(-2 + Math.random() * 12, 0.4, (Math.random() - 0.5) * 6);
            ctx.scene.add(nt);
            ctx.registerTeardown(tGeo);
            ctx.registerTeardown(tMat);
            this.targets.push(nt);
            break;
          }
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.plane) { ctx.scene?.remove(this.plane); this.plane = null; }
    for (const b of this.bombs) ctx.scene?.remove(b);
    this.bombs = [];
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
  }
}
