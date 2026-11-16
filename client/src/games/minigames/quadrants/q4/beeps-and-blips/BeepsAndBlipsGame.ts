/**
 * 2-systems/minigames/quadrants/q4/beeps-and-blips/BeepsAndBlipsGame.ts
 * Game 43 — Beeps and Blips. Catch falling items in your tray.
 * Move tray: arrows/WASD.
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
import { ScriptedPath } from '../../../../../2-systems/gameplay/systems/motion/ScriptedPath';

export class BeepsAndBlipsGame implements Minigame {
  readonly id = minigameId('q4_beeps_and_blips');

  private scene: THREE.Group | null = null;
  private tray: THREE.Object3D | null = null;
  private items: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private scriptedPath: ScriptedPath | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  private disposeBurstEntry(entry: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }): void {
    this.scene?.remove(...entry.meshes);
    for (const mesh of entry.meshes) {
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const m of material) m.dispose();
      } else {
        material.dispose();
      }
    }
    entry.geo.dispose();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.tray = null;
    this.items = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.statusBeacon = null;
    this.scriptedPath = new ScriptedPath({
      loop: true,
      waypoints: [
        { x: -5.5, y: 0.3, z: -2.5, duration: 1.5, ease: 'easeInOut' },
        { x: 5.5, y: 0.3, z: 2.5, duration: 1.5, ease: 'easeInOut' },
        { x: -5.5, y: 0.3, z: 2.5, duration: 1.5, ease: 'easeInOut' },
        { x: 5.5, y: 0.3, z: -2.5, duration: 1.5, ease: 'easeInOut' },
      ],
    });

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

    // ── Tray: player avatar model ──
    const trayModel = createBestAvailableInstance('model_player_avatar');
    if (trayModel) {
      trayModel.position.set(0, 0.3, 0);
      trayModel.scale.setScalar(0.6);
      this.tray = trayModel;
      ctx.scene.add(this.tray);
      ctx.registerTeardown(() => ctx.scene?.remove(this.tray!));
    } else {
      const tGeo = new THREE.BoxGeometry(1.2, 0.2, 0.6);
      const tMat = glowMaterial(PALETTE.neonOrange, 1.2);
      this.tray = new THREE.Mesh(tGeo, tMat);
      this.tray.position.set(0, 0.3, 0);
      ctx.scene.add(this.tray);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
    }

    // ── Items: tiki witchdoctor models ──
    for (let i = 0; i < 15; i++) {
      const item = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (item) {
        item.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 5 + i * 1.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
        item.scale.setScalar(0.3);
        ctx.scene.add(item);
        ctx.registerTeardown(() => ctx.scene?.remove(item));
        this.items.push(item);
      } else {
        const iGeo = new THREE.SphereGeometry(0.22, 8, 8);
        const iMat = glowMaterial(PALETTE.neonCyan, 1);
        const item = new THREE.Mesh(iGeo, iMat);
        item.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 5 + i * 1.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
        ctx.scene.add(item);
        ctx.registerTeardown(iGeo);
        ctx.registerTeardown(iMat);
        this.items.push(item);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonCyan, 0.22);
    this.statusBeacon.position.set(0, 2.4, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.tray) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.scriptedPath?.step(dt);
      const pathPos = this.scriptedPath?.getPosition();
      const baseX = pathPos?.x ?? 0;
      const baseZ = pathPos?.z ?? 0;
      this.tray.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 7.5 * dt;
      this.tray.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5.5 * dt;
      // Blend player control with scripted patrol so motion stays responsive but visibly scripted.
      this.tray.position.x = THREE.MathUtils.clamp(this.tray.position.x * 0.92 + baseX * 0.08, -7, 7);
      this.tray.position.z = THREE.MathUtils.clamp(this.tray.position.z * 0.9 + baseZ * 0.1, -5, 5);
      this.tray.position.y = 0.3 + bob(this.time, 2.5, 0.05);
      spin(this.tray, dt, 1.2);
    }

    const fallSpeed = 3.5 + Math.min(this.score * 0.12, 4);
    const tbox = this.tray ? new THREE.Box3().setFromObject(this.tray) : null;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      item.position.y -= fallSpeed * dt;
      item.position.x += Math.sin(this.time * 1.5 + i) * dt * 0.6;
      spin(item, dt, 2.2);
      if (item.position.y < 0.15) {
        // Missed: reset item and apply a small penalty to encourage catching.
        this.score = Math.max(0, this.score - 1);
        item.position.y = 7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 3;
        item.position.x = (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14;
        item.position.z = (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6;
        const { meshes, geo } = spawnBurst(ctx.scene, item.position.x, 0.3, item.position.z, PALETTE.neonRed, 4);
        this.burstEntries.push({ meshes, geo });
        continue;
      }
      if (tbox?.intersectsBox(new THREE.Box3().setFromObject(item))) {
        this.scene?.remove(item);
        this.items.splice(i, 1);
        this.score += 2;
        const burstFn = this.score % 10 === 0 ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(
          ctx.scene,
          item.position.x,
          item.position.y,
          item.position.z,
          this.score % 10 === 0 ? PALETTE.gold : PALETTE.neonCyan,
          this.score % 10 === 0 ? 16 : 8,
        );
        this.burstEntries.push({ meshes, geo });

        const ni = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (ni) {
          ni.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 3, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
          ni.scale.setScalar(0.3);
          ctx.scene.add(ni);
          ctx.registerTeardown(() => ctx.scene?.remove(ni));
          this.items.push(ni);
        } else {
          const iGeo = new THREE.SphereGeometry(0.22, 8, 8);
          const iMat = glowMaterial(PALETTE.neonCyan, 1);
          const ni = new THREE.Mesh(iGeo, iMat);
          ni.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14, 7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 3, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
          ctx.scene.add(ni);
          ctx.registerTeardown(iGeo);
          ctx.registerTeardown(iMat);
          this.items.push(ni);
        }
      }
    }

    for (let i = this.burstEntries.length - 1; i >= 0; i--) {
      const entry = this.burstEntries[i];
      if (!updateBursts(this.scene, [entry], dt)) {
        this.disposeBurstEntry(entry);
        this.burstEntries.splice(i, 1);
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.4 + bob(this.time, 2.2, 0.1);
      this.statusBeacon.rotation.y += dt * 1.5;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.35, 4);
      const c = this.score >= 20 ? PALETTE.gold : PALETTE.neonCyan;
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.tray) { ctx.scene?.remove(this.tray); this.tray = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const i of this.items) ctx.scene?.remove(i);
    this.items = [];
    for (const e of this.burstEntries) this.disposeBurstEntry(e);
    this.burstEntries = [];
    this.scriptedPath = null;
    this.scene = null;
  }
}
