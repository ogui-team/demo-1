/**
 * 2-systems/minigames/quadrants/q4/city-of-doom/CityOfDoomGame.ts
 * Game 41 — City of Doom. Defend the city from falling debris.
 * Move: arrows/WASD. Smash debris: Space/pointer.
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
import { SmashTrigger } from '../../../../../2-systems/gameplay/systems/interaction/SmashTrigger';

export class CityOfDoomGame implements Minigame {
  readonly id = minigameId('q4_city_of_doom');

  private scene: THREE.Group | null = null;
  private city: THREE.Object3D | null = null;
  private debris: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private smashTrigger: SmashTrigger | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.city = null;
    this.debris = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.smashTrigger = null;
    this.statusBeacon = null;

    // ── Environment: trees around the city ──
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

    // ── City: player avatar model ──
    const cityModel = createBestAvailableInstance('model_player_avatar');
    if (cityModel) {
      cityModel.position.set(0, 0.4, -4);
      cityModel.scale.setScalar(1.5);
      this.city = cityModel;
      ctx.scene.add(this.city);
      ctx.registerTeardown(() => ctx.scene?.remove(this.city!));
    } else {
      const cGeo = new THREE.BoxGeometry(10, 2, 1);
      const cMat = mat(PALETTE.slateGray);
      this.city = new THREE.Mesh(cGeo, cMat);
      this.city.position.set(0, 0.4, -4);
      ctx.scene.add(this.city);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    this.smashTrigger = new SmashTrigger({
      window: 0.3,
    });

    // ── Debris: tiki witchdoctor models ──
    for (let i = 0; i < 10; i++) {
      const obj = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (obj) {
        obj.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10, 6 + i * 1.5, -4);
        obj.scale.setScalar(0.4);
        ctx.scene.add(obj);
        ctx.registerTeardown(() => ctx.scene?.remove(obj));
        this.debris.push(obj);
      } else {
        const oGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
        const oMat = glowMaterial(PALETTE.neonRed, 1);
        const obj = new THREE.Mesh(oGeo, oMat);
        obj.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10, 6 + i * 1.5, -4);
        ctx.scene.add(obj);
        ctx.registerTeardown(oGeo);
        ctx.registerTeardown(oMat);
        this.debris.push(obj);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonRed, 0.22);
    this.statusBeacon.position.set(0, 2.6, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const cbox = new THREE.Box3().setFromObject(this.city!);
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const obj = this.debris[i];
      obj.position.y -= 4 * dt;
      obj.position.x += Math.sin(this.time + i) * dt * 0.5;
      spin(obj, dt, 2);
      if (obj.position.y < -2) {
        obj.position.y = 10;
        obj.position.x = (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10;
      }
      if ((keys.has('Space') || input?.pointerDown === true) && cbox.intersectsBox(new THREE.Box3().setFromObject(obj))) {
        this.scene?.remove(obj);
        this.debris.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst (smash-trigger demo moment)
        const burstFn = this.score % 5 === 0 ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(
          ctx.scene,
          obj.position.x,
          obj.position.y,
          obj.position.z,
          this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonRed,
          this.score % 5 === 0 ? 16 : 8,
        );
        this.burstEntries.push({ meshes, geo });

        const no = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (no) {
          no.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10, 10, -4);
          no.scale.setScalar(0.4);
          ctx.scene.add(no);
          ctx.registerTeardown(() => ctx.scene?.remove(no));
          this.debris.push(no);
        } else {
          const oGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
          const oMat = glowMaterial(PALETTE.neonRed, 1);
          const no = new THREE.Mesh(oGeo, oMat);
          no.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10, 10, -4);
          ctx.scene.add(no);
          ctx.registerTeardown(oGeo);
          ctx.registerTeardown(oMat);
          this.debris.push(no);
        }
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.6 + bob(this.time, 2.0, 0.1);
      this.statusBeacon.rotation.y += dt * 1.4;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      const smashing = keys.has('Space') || input?.pointerDown === true;
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, smashing ? 1.3 : 1.0, 0.35, 5);
      const c = smashing ? PALETTE.neonYellow : (this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonRed);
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
    if (this.city) { ctx.scene?.remove(this.city); this.city = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const o of this.debris) ctx.scene?.remove(o);
    this.debris = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
