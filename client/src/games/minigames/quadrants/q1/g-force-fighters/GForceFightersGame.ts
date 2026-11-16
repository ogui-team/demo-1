/**
 * 2-systems/minigames/quadrants/q1/g-force-fighters/GForceFightersGame.ts
 * Game 04 — G-Force Fighters. Jet combat — chase and lock onto enemy fighters.
 * Move: arrows/WASD. Lock: Space/pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import { SpatialHashGrid } from '@engine/2-systems/gameplay/systems/world/SpatialHashGrid';


export class GForceFightersGame implements Minigame {
  readonly id = minigameId('q1_g_force_fighters');

    private _grid: SpatialHashGrid<number> | null = null;
private scene: THREE.Group | null = null;
  private jet: THREE.Object3D | null = null;
  private enemies: THREE.Object3D[] = [];
  private locked: THREE.Object3D | null = null;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private statusBeacon: THREE.Mesh | null = null;


  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this._grid = null;
    this.jet = null;
    this.enemies = [];
    this.locked = null;
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.statusBeacon = null;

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

    // ── Jet: player avatar model ──
    const jetModel = createBestAvailableInstance('model_player_avatar');
    if (jetModel) {
      jetModel.position.set(0, 1, 0);
      jetModel.rotation.x = -Math.PI / 2;
      this.jet = jetModel;
      ctx.scene.add(this.jet);
      ctx.registerTeardown(() => ctx.scene?.remove(this.jet!));
    } else {
      const jetGeo = new THREE.ConeGeometry(0.35, 1, 4);
      const jetMat = glowMaterial(PALETTE.neonRed, 1.2);
      this.jet = new THREE.Mesh(jetGeo, jetMat);
      this.jet.position.set(0, 1, 0);
      this.jet.rotation.x = -Math.PI / 2;
      ctx.scene.add(this.jet);
      ctx.registerTeardown(jetGeo);
      ctx.registerTeardown(jetMat);
    }



    // ── Enemies: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const enemy = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (enemy) {
        enemy.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 1 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
        enemy.scale.setScalar(0.6);
        ctx.scene.add(enemy);
        ctx.registerTeardown(() => ctx.scene?.remove(enemy));
        this.enemies.push(enemy);
      } else {
        const eGeo = new THREE.ConeGeometry(0.3, 0.9, 4);
        const eMat = mat(PALETTE.neonOrange);
        const enemy = new THREE.Mesh(eGeo, eMat);
        enemy.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 1 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
        ctx.scene.add(enemy);
        ctx.registerTeardown(eGeo);
        ctx.registerTeardown(eMat);
        this.enemies.push(enemy);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonRed, 0.22);
    this.statusBeacon.position.set(0, 2.4, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.jet) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.jet.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.jet.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.jet.position.x = Math.min(Math.max(this.jet.position.x, -9), 9);
      this.jet.position.z = Math.min(Math.max(this.jet.position.z, -9), 9);
      this.jet.position.y = 1 + bob(this.time, 3, 0.1);
      spin(this.jet, dt, 2);
    }

    if ((keys.has('Space') || input?.pointerDown === true) && this.jet && !this.locked) {
      const nearby = this.enemies;
      let nearest: THREE.Object3D | null = null;
      let nearestDist = 999;
      for (const e of nearby) {
        const d = this.jet.position.distanceTo(e.position);
        if (d < nearestDist) { nearestDist = d; nearest = e; }
      }
      if (nearest && nearestDist < 4) {
        this.locked = nearest;
      }
    }

    if (this.locked) {
      this.locked.position.x += (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * dt;
      this.locked.position.z += (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * dt;
      if (this.jet && this.jet.position.distanceTo(this.locked.position) < 1) {
        this.scene?.remove(this.locked);
        this.score++;
        this.locked = null;
        // Hit feedback: particle burst at destroyed enemy
        const burstFn = this.score % 5 === 0 ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(
          ctx.scene,
          this.jet.position.x,
          this.jet.position.y,
          this.jet.position.z,
          this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonOrange,
          this.score % 5 === 0 ? 18 : 10,
        );
        this.burstEntries.push({ meshes, geo });

        const enemy = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (enemy) {
          enemy.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 1 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
          enemy.scale.setScalar(0.6);
          ctx.scene.add(enemy);
          ctx.registerTeardown(() => ctx.scene?.remove(enemy));
          this.enemies.push(enemy);
        } else {
          const eGeo = new THREE.ConeGeometry(0.3, 0.9, 4);
          const eMat = mat(PALETTE.neonOrange);
          const enemy = new THREE.Mesh(eGeo, eMat);
          enemy.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 1 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
          ctx.scene.add(enemy);
          ctx.registerTeardown(eGeo);
          ctx.registerTeardown(eMat);
          this.enemies.push(enemy);
        }
      }
    }

    for (const e of this.enemies) {
      spin(e, dt, 1);
      e.position.y = 1 + Math.sin(this.time + e.position.x) * 0.3;
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.4 + bob(this.time, 2.2, 0.1);
      this.statusBeacon.rotation.y += dt * 1.6;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.4, 4);
      const c = this.locked ? PALETTE.neonYellow : (this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonRed);
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.jet) { ctx.scene?.remove(this.jet); this.jet = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const e of this.enemies) ctx.scene?.remove(e);
    this.enemies = [];
    this.locked = null;
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
