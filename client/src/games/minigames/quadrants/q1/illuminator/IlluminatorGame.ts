/**
 * 2-systems/minigames/quadrants/q1/illuminator/IlluminatorGame.ts
 * Game 03 — Illuminator. Light up dark orbs by moving your light over them.
 * Move: arrows/WASD. Your glow reveals and activates orbs.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 *
 * ENGINE FEATURE: `dynamic-point-light-pool` (wave 1) — the revealing light is
 * a real `PointLight` promoted by the engine's `AccentLightPool`, never an
 * emissive fake. Orbs inside the reveal radius compete for the pool's strict
 * cap of four; the rest are drawn by their own geometry alone.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import {
  AccentLightPool,
  type AccentLightCandidate,
} from '@engine/2-systems/render/AccentLightPool';

/** Orbs within this many metres of the player's light are revealed at all. */
const REVEAL_RADIUS = 6;

export class IlluminatorGame implements Minigame {
  readonly id = minigameId('q1_illuminator');

  private scene: THREE.Group | null = null;
  private light: THREE.Object3D | null = null;
  private orbs: THREE.Object3D[] = [];
  private activated = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private lightPool: AccentLightPool | null = null;
  /** Every candidate that COULD be lit — built once in setup, never per tick. */
  private allCandidates: AccentLightCandidate[] = [];
  /** The revealed subset handed to the pool each tick; reused, never reallocated. */
  private revealedCandidates: AccentLightCandidate[] = [];
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.light = null;
    this.orbs = [];
    this.activated = 0;
    this.time = 0;
    this.burstEntries = [];
    this.lightPool = null;
    this.allCandidates = [];
    this.revealedCandidates = [];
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

    // ── Light: player avatar model ──
    const lightModel = createBestAvailableInstance('model_player_avatar');
    if (lightModel) {
      lightModel.position.set(0, 0.8, 0);
      this.light = lightModel;
      ctx.scene.add(this.light);
      ctx.registerTeardown(() => ctx.scene?.remove(this.light!));
    } else {
      const lightGeo = new THREE.SphereGeometry(0.35, 12, 12);
      const lightMat = glowMaterial(PALETTE.neonYellow, 2);
      this.light = new THREE.Mesh(lightGeo, lightMat);
      this.light.position.set(0, 0.8, 0);
      ctx.scene.add(this.light);
      ctx.registerTeardown(lightGeo);
      ctx.registerTeardown(lightMat);
    }

    // ── Orbs: tiki witchdoctor models ──
    for (let i = 0; i < 10; i++) {
      const orb = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (orb) {
        orb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        orb.scale.setScalar(0.4);
        ctx.scene.add(orb);
        ctx.registerTeardown(() => ctx.scene?.remove(orb));
        this.orbs.push(orb);
      } else {
        const oGeo = new THREE.SphereGeometry(0.4, 10, 10);
        const oMat = mat(PALETTE.slateGray);
        const orb = new THREE.Mesh(oGeo, oMat);
        orb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(orb);
        ctx.registerTeardown(oGeo);
        ctx.registerTeardown(oMat);
        this.orbs.push(orb);
      }
    }

    // ── Dynamic point light pool ──
    // Candidates and their position references are built ONCE: the pool reads
    // `position` live every frame, so the tick loop allocates neither candidate
    // objects nor vectors.
    this.lightPool = new AccentLightPool(ctx.scene);
    if (this.light) {
      const playerPosition = this.light.position;
      this.allCandidates = [
        {
          id: 'illuminator_light',
          position: playerPosition,
          color: PALETTE.neonYellow,
          intensity: 3,
          distance: 10,
        },
        ...this.orbs.map((orb, index) => ({
          id: `illuminator_orb_${index}`,
          position: orb.position,
          color: PALETTE.neonCyan,
          intensity: 1.6,
          distance: 5,
        })),
      ];
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonYellow, 0.22);
    this.statusBeacon.position.set(0, 2.4, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.light) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      const moveSpeed = 5 + Math.min(this.activated * 0.05, 3);
      this.light.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * moveSpeed * dt;
      this.light.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * moveSpeed * dt;
      this.light.position.x = Math.min(Math.max(this.light.position.x, -9), 9);
      this.light.position.z = Math.min(Math.max(this.light.position.z, -9), 9);
      this.light.position.y = 0.8 + bob(this.time, 2, 0.1);
    }


    const lightBox = this.light ? new THREE.Box3().setFromObject(this.light) : null;
    for (const orb of this.orbs) {
      const ob = new THREE.Box3().setFromObject(orb);
      if (lightBox?.intersectsBox(ob)) {
        // Hit feedback: particle burst at orb
        const burstFn = (this.activated + 1) % 10 === 0 ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(
          ctx.scene,
          orb.position.x,
          orb.position.y,
          orb.position.z,
          (this.activated + 1) % 10 === 0 ? PALETTE.gold : PALETTE.neonYellow,
          (this.activated + 1) % 10 === 0 ? 16 : 6,
        );
        this.burstEntries.push({ meshes, geo });

        orb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.4, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        this.activated++;
        if (this.activated % 10 === 0 && this.light) {
          const { meshes: m2, geo: g2 } = spawnBurst(ctx.scene, this.light.position.x, this.light.position.y, this.light.position.z, PALETTE.neonCyan, 12);
          this.burstEntries.push({ meshes: m2, geo: g2 });
        }
      }
      spin(orb, dt, 0.5 + Math.min(this.activated * 0.01, 0.8));
    }

    // ── Budgeted point lights ──
    // Only orbs inside the reveal radius compete at all; the pool then
    // promotes the four nearest the camera to real THREE.PointLights and
    // demotes the rest. Four is the engine's cap — three.js starts
    // recompiling shaders past ~4–8 active lights, which is the whole reason
    // this pool exists instead of one light per orb.
    if (this.lightPool && this.light && this.allCandidates.length > 0) {
      const revealed = this.revealedCandidates;
      revealed.length = 0;
      revealed.push(this.allCandidates[0]!);
      const playerPosition = this.light.position;
      for (let i = 1; i < this.allCandidates.length; i++) {
        const candidate = this.allCandidates[i]!;
        if (candidate.position.distanceTo(playerPosition) <= REVEAL_RADIUS) {
          revealed.push(candidate);
        }
      }
      this.lightPool.setCandidates(revealed);
      // The stage owns the camera and re-poses it per game; sorting against
      // any other point would rank candidates by a view the player never sees.
      if (ctx.camera) this.lightPool.setCameraPosition(ctx.camera.position);
      this.lightPool.update();
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.4 + bob(this.time, 2.2, 0.1);
      this.statusBeacon.rotation.y += dt * 1.5;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.4, 4);
      const c = this.activated > 0 && this.activated % 10 === 0 ? PALETTE.gold : PALETTE.neonYellow;
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number { return this.activated; }
  teardown(ctx: MinigameContext): void {
    if (this.light) { ctx.scene?.remove(this.light); this.light = null; }
    // The pool owns every light it promoted — removing them is its dispose().
    this.lightPool?.dispose();
    this.lightPool = null;
    this.allCandidates = [];
    this.revealedCandidates = [];
    for (const o of this.orbs) ctx.scene?.remove(o);
    this.orbs = [];
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
