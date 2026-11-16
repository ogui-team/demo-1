/**
 * 2-systems/minigames/quadrants/q4/billy-bob/BillyBobGame.ts
 * Game 40 — Billy Bob. Cowboy rides the frontier, lasso targets.
 * Move: arrows/WASD. Lasso: Space/pointer.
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
import { ProximityLasso } from '../../../../../2-systems/gameplay/systems/interaction/ProximityLasso';

export class BillyBobGame implements Minigame {
  readonly id = minigameId('q4_billy_bob');

  private scene: THREE.Group | null = null;
  private cowboy: THREE.Object3D | null = null;
  private targets: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private proximityLasso: ProximityLasso | null = null;
  private lassoCooldown = 0;
  private statusBeacon: THREE.Mesh | null = null;

  private disposeBurstEntry(entry: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }): void {
    this.scene?.remove(...entry.meshes);
    for (const mesh of entry.meshes) {
      const material = mesh.material;
      if (Array.isArray(material)) for (const m of material) m.dispose(); else material.dispose();
    }
    entry.geo.dispose();
  }

  private spawnTarget(ctx: MinigameContext): void {
    const target = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
    if (target) {
      target.position.set(2 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.4, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10);
      target.scale.setScalar(0.45 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.15);
      ctx.scene.add(target);
      ctx.registerTeardown(() => ctx.scene?.remove(target));
      this.targets.push(target);
    } else {
      const tGeo = new THREE.SphereGeometry(0.35, 12, 12);
      const tMat = glowMaterial(PALETTE.neonCyan, 1);
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(2 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.4, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 10);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.cowboy = null;
    this.targets = [];
    this.score = 0;
    this.time = 0;
    this.lassoCooldown = 0;
    this.burstEntries = [];
    this.proximityLasso = null;

    // ── Environment: trees around the frontier ──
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

    // ── Cowboy: player avatar model ──
    const cowboyModel = createBestAvailableInstance('model_player_avatar');
    if (cowboyModel) {
      cowboyModel.position.set(-6, 0.6, 0);
      cowboyModel.scale.setScalar(0.8);
      this.cowboy = cowboyModel;
      ctx.scene.add(this.cowboy);
      ctx.registerTeardown(() => ctx.scene?.remove(this.cowboy!));
    } else {
      const cGeo = new THREE.CapsuleGeometry(0.3, 1, 4, 8);
      const cMat = glowMaterial(PALETTE.neonOrange, 1.2);
      this.cowboy = new THREE.Mesh(cGeo, cMat);
      this.cowboy.position.set(-6, 0.6, 0);
      ctx.scene.add(this.cowboy);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    this.proximityLasso = new ProximityLasso({
      radius: 2.4,
    });

    // ── Targets: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) this.spawnTarget(ctx);

    this.statusBeacon = createStatusBeacon(PALETTE.gold, 0.22);
    this.statusBeacon.position.set(0, 2.2, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();
    const action = keys.has('Space') || input?.pointerDown === true;
    if (this.lassoCooldown > 0) this.lassoCooldown -= dt;

    if (this.cowboy) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cowboy.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5.5 * dt;
      this.cowboy.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5.5 * dt;
      this.cowboy.position.x = THREE.MathUtils.clamp(this.cowboy.position.x, -8, 8);
      this.cowboy.position.z = THREE.MathUtils.clamp(this.cowboy.position.z, -8, 8);
      this.cowboy.position.y = 0.6 + bob(this.time, 2.2, 0.08);
      spin(this.cowboy, dt, 0.8);
    }

    const cbox = this.cowboy ? new THREE.Box3().setFromObject(this.cowboy) : null;
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      spin(t, dt, 2);
      t.position.y = 0.4 + Math.sin(this.time * 1.4 + i) * 0.12;
      t.position.x += Math.sin(this.time * 0.8 + i) * dt * 0.4;

      let captured = false;
      let points = 0;
      let burstColor = PALETTE.neonCyan;
      let burstCount = 8;

      // Primary mechanic: lasso a nearby target with action input.
      if (this.cowboy && action && this.lassoCooldown <= 0) {
        const lassoResult = this.proximityLasso?.update(this.cowboy.position, t.position, true);
        if (lassoResult?.lassoed) {
          captured = true;
          points = 3;
          burstColor = PALETTE.neonYellow;
          burstCount = 12;
          this.lassoCooldown = 0.18;
        }
      }

      // Secondary: bump capture is possible but worth less.
      if (!captured && cbox?.intersectsBox(new THREE.Box3().setFromObject(t))) {
        captured = true;
        points = 1;
      }

      if (captured) {
        this.scene?.remove(t);
        this.targets.splice(i, 1);
        this.score += points;
        const fn = (points >= 3 && this.score % 6 < 3) ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = fn(ctx.scene, t.position.x, t.position.y, t.position.z, burstColor, burstCount + (points >= 3 ? 4 : 0));
        this.burstEntries.push({ meshes, geo });
        this.spawnTarget(ctx);
      }
    }

    // Keep lasso state responsive when action is released.
    if (!action && this.cowboy && this.targets[0]) {
      this.proximityLasso?.update(this.cowboy.position, this.targets[0].position, false);
    }

    for (let i = this.burstEntries.length - 1; i >= 0; i--) {
      const entry = this.burstEntries[i];
      if (!updateBursts(this.scene, [entry], dt)) {
        this.disposeBurstEntry(entry);
        this.burstEntries.splice(i, 1);
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.2 + bob(this.time, 2.0, 0.1);
      this.statusBeacon.rotation.y += dt * 1.4;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.35, 4);
      const c = action && this.lassoCooldown <= 0 ? PALETTE.neonYellow : PALETTE.gold;
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.cowboy) { ctx.scene?.remove(this.cowboy); this.cowboy = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
    for (const e of this.burstEntries) this.disposeBurstEntry(e);
    this.burstEntries = [];
    this.proximityLasso = null;
    this.scene = null;
  }
}
