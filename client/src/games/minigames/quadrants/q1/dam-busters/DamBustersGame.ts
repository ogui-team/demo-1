/**
 * 2-systems/minigames/quadrants/q1/dam-busters/DamBustersGame.ts
 * Game 11 — Dam Busters. Drop bombs on the dam targets.
 * Move plane: arrows/WASD. Drop bomb: Space/pointer.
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
import { AbilitySystem } from '@engine/2-systems/gameplay/systems/gas/AbilitySystem';

export class DamBustersGame implements Minigame {
  readonly id = minigameId('q1_dam_busters');

    private _abilitySystem: AbilitySystem | null = null;
private scene: THREE.Group | null = null;
  private plane: THREE.Object3D | null = null;
  private bombs: THREE.Mesh[] = [];
  private targets: THREE.Object3D[] = [];
  private dropTimer = 0;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this._abilitySystem = null;
    this.plane = null;
    this.bombs = [];
    this.targets = [];
    this.dropTimer = 0;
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

    // ── Plane: player avatar model ──
    const planeModel = createBestAvailableInstance('model_player_avatar');
    if (planeModel) {
      planeModel.position.set(-8, 2, 0);
      planeModel.rotation.x = -Math.PI / 2;
      this.plane = planeModel;
      ctx.scene.add(this.plane);
      ctx.registerTeardown(() => ctx.scene?.remove(this.plane!));
    } else {
      const pGeo = new THREE.ConeGeometry(0.4, 0.8, 4);
      const pMat = mat(PALETTE.neonOrange);
      this.plane = new THREE.Mesh(pGeo, pMat);
      this.plane.position.set(-8, 2, 0);
      ctx.scene.add(this.plane);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    // ── Targets: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const target = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (target) {
        target.position.set(-2 + i * 2, 0.4, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
        target.scale.setScalar(0.6);
        ctx.scene.add(target);
        ctx.registerTeardown(() => ctx.scene?.remove(target));
        this.targets.push(target);
      } else {
        const tGeo = new THREE.BoxGeometry(0.8, 0.3, 1.5);
        const tMat = glowMaterial(PALETTE.neonRed, 1);
        const target = new THREE.Mesh(tGeo, tMat);
        target.position.set(-2 + i * 2, 0.4, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
        ctx.scene.add(target);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.targets.push(target);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonRed, 0.22);
    this.statusBeacon.position.set(0, 3.0, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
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
            // Hit feedback: particle burst (AoE/ability demo context) with milestone emphasis
            const burstFn = this.score % 3 === 0 ? spawnBigBurst : spawnBurst;
            const { meshes, geo } = burstFn(
              ctx.scene,
              t.position.x,
              t.position.y,
              t.position.z,
              this.score % 3 === 0 ? PALETTE.neonOrange : PALETTE.neonRed,
              this.score % 3 === 0 ? 18 : 10,
            );
            this.burstEntries.push({ meshes, geo });

            const nt = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
            if (nt) {
              nt.position.set(-2 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.4, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
              nt.scale.setScalar(0.6);
              ctx.scene.add(nt);
              ctx.registerTeardown(() => ctx.scene?.remove(nt));
              this.targets.push(nt);
            } else {
              const tGeo = new THREE.BoxGeometry(0.8, 0.3, 1.5);
              const tMat = glowMaterial(PALETTE.neonRed, 1);
              const nt = new THREE.Mesh(tGeo, tMat);
              nt.position.set(-2 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.4, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
              ctx.scene.add(nt);
              ctx.registerTeardown(tGeo);
              ctx.registerTeardown(tMat);
              this.targets.push(nt);
            }
            break;
          }
        }
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 3.0 + bob(this.time, 2.0, 0.12);
      this.statusBeacon.rotation.y += dt * 1.4;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.4, 4);
      const c = this.bombs.length > 0 ? PALETTE.neonYellow : (this.score > 0 && this.score % 3 === 0 ? PALETTE.neonOrange : PALETTE.neonRed);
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
    if (this.plane) { ctx.scene?.remove(this.plane); this.plane = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const b of this.bombs) ctx.scene?.remove(b);
    this.bombs = [];
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
