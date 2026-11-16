/**
 * 2-systems/minigames/quadrants/q4/time-warp-tickers/TimeWarpTickersGame.ts
 * Game 48 — Time Warp Tickers. Collect clocks as time speeds up.
 * Move: arrows/WASD.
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
import { globalTimeScale } from '@engine/1-kernel/core/kernel/TimeScale';

export class TimeWarpTickersGame implements Minigame {
  readonly id = minigameId('q4_time_warp_tickers');

  private scene: THREE.Group | null = null;
  private traveller: THREE.Object3D | null = null;
  private clocks: THREE.Object3D[] = [];
  private speed = 1;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.speed = 1;
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.statusBeacon = null;
    globalTimeScale.reset();
    globalTimeScale.set(1);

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

    // ── Traveller: player avatar model ──
    const travellerModel = createBestAvailableInstance('model_player_avatar');
    if (travellerModel) {
      travellerModel.position.set(0, 0.6, 0);
      travellerModel.scale.setScalar(0.8);
      this.traveller = travellerModel;
      ctx.scene.add(this.traveller);
      ctx.registerTeardown(() => ctx.scene?.remove(this.traveller!));
    } else {
      const tGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
      const tMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.traveller = new THREE.Mesh(tGeo, tMat);
      this.traveller.position.set(0, 0.6, 0);
      ctx.scene.add(this.traveller);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
    }

    // ── Clocks: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const clock = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (clock) {
        clock.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        clock.scale.setScalar(0.4);
        ctx.scene.add(clock);
        ctx.registerTeardown(() => ctx.scene?.remove(clock));
        this.clocks.push(clock);
      } else {
        const cGeo = new THREE.TorusGeometry(0.3, 0.1, 8, 12);
        const cMat = glowMaterial(PALETTE.neonOrange, 1);
        const clock = new THREE.Mesh(cGeo, cMat);
        clock.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(clock);
        ctx.registerTeardown(cGeo);
        ctx.registerTeardown(cMat);
        this.clocks.push(clock);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonOrange, 0.22);
    this.statusBeacon.position.set(0, 2.3, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt * globalTimeScale.get();
    const keys = input?.keys ?? new Set<string>();

    if (this.traveller) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.traveller.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.traveller.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.traveller.position.x = Math.min(Math.max(this.traveller.position.x, -8), 8);
      this.traveller.position.z = Math.min(Math.max(this.traveller.position.z, -8), 8);
      this.traveller.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.traveller, dt * this.speed, 2);
    }

    const tbox = new THREE.Box3().setFromObject(this.traveller!);
    for (let i = this.clocks.length - 1; i >= 0; i--) {
      const c = this.clocks[i];
      spin(c, dt * this.speed, 2);
      c.position.y = 0.4 + Math.sin(this.time + i) * 0.08;
      if (tbox.intersectsBox(new THREE.Box3().setFromObject(c))) {
        this.scene?.remove(c);
        this.clocks.splice(i, 1);
        this.score++;
        this.speed = Math.min(this.speed + 0.15, 3);
        globalTimeScale.set(this.speed);
        // Hit feedback: particle burst
        const burstFn = this.score % 5 === 0 ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(
          ctx.scene,
          c.position.x,
          c.position.y,
          c.position.z,
          this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonOrange,
          this.score % 5 === 0 ? 18 : 10,
        );
        this.burstEntries.push({ meshes, geo });

        const nc = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (nc) {
          nc.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          nc.scale.setScalar(0.4);
          ctx.scene.add(nc);
          ctx.registerTeardown(() => ctx.scene?.remove(nc));
          this.clocks.push(nc);
        } else {
          const cGeo = new THREE.TorusGeometry(0.3, 0.1, 8, 12);
          const cMat = glowMaterial(PALETTE.neonOrange, 1);
          const nc = new THREE.Mesh(cGeo, cMat);
          nc.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ctx.scene.add(nc);
          ctx.registerTeardown(cGeo);
          ctx.registerTeardown(cMat);
          this.clocks.push(nc);
        }
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.3 + bob(this.time, 2.0, 0.1);
      this.statusBeacon.rotation.y += dt * 1.6 * this.speed;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 0.9 + this.speed * 0.15, 0.35, 4);
      const c = this.speed >= 2.5 ? PALETTE.neonRed : (this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonOrange);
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
    globalTimeScale.reset();
    if (this.traveller) { ctx.scene?.remove(this.traveller); this.traveller = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const c of this.clocks) ctx.scene?.remove(c);
    this.clocks = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
