/**
 * 2-systems/minigames/quadrants/q1/jupiter-scope/JupiterScopeGame.ts
 * Game 08 — Jupiter Scope. Lock onto moving planets with your scope.
 * Move scope: arrows/WASD. Fire lock: Space/pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { LockOnSelector } from '@engine/2-systems/gameplay/systems/targeting/LockOnSelector';

export class JupiterScopeGame implements Minigame {
  readonly id = minigameId('q1_jupiter_scope');

    private _lockOn: LockOnSelector | null = null;
private scene: THREE.Group | null = null;
  private scope: THREE.Object3D | null = null;
  private planets: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this._lockOn = null;
    this.scope = null;
    this.planets = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];

    // ── Environment: trees around the arena ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Rocks ──
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28, 0.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28);
        rock.scale.setScalar(0.5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // ── Scope: player avatar model ──
    const scopeModel = createBestAvailableInstance('model_player_avatar');
    if (scopeModel) {
      scopeModel.position.set(0, 1, 0);
      scopeModel.rotation.x = -Math.PI / 2;
      this.scope = scopeModel;
      ctx.scene.add(this.scope);
      ctx.registerTeardown(() => ctx.scene?.remove(this.scope!));
    } else {
      const sGeo = new THREE.TorusGeometry(0.6, 0.1, 8, 16);
      const sMat = glowMaterial(PALETTE.neonYellow, 1.5);
      this.scope = new THREE.Mesh(sGeo, sMat);
      this.scope.position.set(0, 1, 0);
      ctx.scene.add(this.scope);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }

    // ── Planets: tiki witchdoctor models ──
    const colors = [PALETTE.neonOrange, PALETTE.neonRed, PALETTE.neonPink, PALETTE.neonCyan];
    for (let i = 0; i < 6; i++) {
      const planet = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (planet) {
        planet.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 0.6, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
        planet.scale.setScalar(0.5);
        ctx.scene.add(planet);
        ctx.registerTeardown(() => ctx.scene?.remove(planet));
        this.planets.push(planet);
      } else {
        const pGeo = new THREE.SphereGeometry(0.5, 12, 12);
        const pMat = mat(colors[i % colors.length]);
        const planet = new THREE.Mesh(pGeo, pMat);
        planet.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 0.6, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
        ctx.scene.add(planet);
        ctx.registerTeardown(pGeo);
        ctx.registerTeardown(pMat);
        this.planets.push(planet);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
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
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            p.position.x,
            p.position.y,
            p.position.z,
            PALETTE.neonYellow,
            10,
          );
          this.burstEntries.push({ meshes, geo });

          const np = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
          if (np) {
            np.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 0.6, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
            np.scale.setScalar(0.5);
            ctx.scene.add(np);
            ctx.registerTeardown(() => ctx.scene?.remove(np));
            this.planets.push(np);
          } else {
            const pGeo = new THREE.SphereGeometry(0.5, 12, 12);
            const pMat = mat(PALETTE.neonOrange);
            const np = new THREE.Mesh(pGeo, pMat);
            np.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 0.6, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
            ctx.scene.add(np);
            ctx.registerTeardown(pGeo);
            ctx.registerTeardown(pMat);
            this.planets.push(np);
          }
          break;
        }
      }
    }

    for (const p of this.planets) {
      spin(p, dt, 0.6);
      p.position.x += Math.sin(this.time + p.position.z) * dt * 0.6;
      p.position.z += Math.cos(this.time + p.position.x) * dt * 0.6;
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.scope) { ctx.scene?.remove(this.scope); this.scope = null; }
    for (const p of this.planets) ctx.scene?.remove(p);
    this.planets = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
