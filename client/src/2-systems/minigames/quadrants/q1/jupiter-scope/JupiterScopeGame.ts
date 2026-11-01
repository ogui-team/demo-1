/**
 * 2-systems/minigames/quadrants/q1/jupiter-scope/JupiterScopeGame.ts
 * Game 08 — Jupiter Scope. Lock onto moving planets with your scope.
 * Move scope: arrows/WASD. Fire lock: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class JupiterScopeGame implements Minigame {
  readonly id = minigameId('q1_jupiter_scope');

  private scene: THREE.Group | null = null;
  private scope: THREE.Mesh | null = null;
  private planets: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const sGeo = new THREE.TorusGeometry(0.6, 0.1, 8, 16);
    const sMat = glowMaterial(PALETTE.neonYellow, 1.5);
    this.scope = new THREE.Mesh(sGeo, sMat);
    this.scope.position.set(0, 1, 0);
    ctx.scene.add(this.scope);
    ctx.registerTeardown(sGeo);
    ctx.registerTeardown(sMat);

    const colors = [PALETTE.neonOrange, PALETTE.neonRed, PALETTE.neonPink, PALETTE.neonCyan];
    for (let i = 0; i < 6; i++) {
      const pGeo = new THREE.SphereGeometry(0.5, 12, 12);
      const pMat = mat(colors[i % colors.length]);
      const planet = new THREE.Mesh(pGeo, pMat);
      planet.position.set(-10 + Math.random() * 20, 0.6, -10 + Math.random() * 20);
      ctx.scene.add(planet);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
      this.planets.push(planet);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.scope) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.scope.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.scope.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.scope.position.x = Math.min(Math.max(this.scope.position.x, -9), 9);
      this.scope.position.z = Math.min(Math.max(this.scope.position.z, -9), 9);
      this.scope.position.y = 1 + bob(this.time, 3, 0.1);
      spin(this.scope, dt, 2);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.scope) {
      const sbox = new THREE.Box3().setFromObject(this.scope);
      for (let i = this.planets.length - 1; i >= 0; i--) {
        const p = this.planets[i];
        if (sbox.intersectsBox(new THREE.Box3().setFromObject(p))) {
          this.scene?.remove(p);
          this.planets.splice(i, 1);
          this.score++;
          const pGeo = new THREE.SphereGeometry(0.5, 12, 12);
          const pMat = mat(PALETTE.neonOrange);
          const np = new THREE.Mesh(pGeo, pMat);
          np.position.set(-10 + Math.random() * 20, 0.6, -10 + Math.random() * 20);
          ctx.scene.add(np);
          ctx.registerTeardown(pGeo);
          ctx.registerTeardown(pMat);
          this.planets.push(np);
          break;
        }
      }
    }

    for (const p of this.planets) {
      spin(p, dt, 0.6);
      p.position.x += Math.sin(this.time + p.position.z) * dt * 0.6;
      p.position.z += Math.cos(this.time + p.position.x) * dt * 0.6;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.scope) { ctx.scene?.remove(this.scope); this.scope = null; }
    for (const p of this.planets) ctx.scene?.remove(p);
    this.planets = [];
  }
}
