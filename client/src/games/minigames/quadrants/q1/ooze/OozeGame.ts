/**
 * 2-systems/minigames/quadrants/q1/ooze/OozeGame.ts
 * Game 05 — Ooze. Guide the ooze blob to absorb smaller blobs, avoid big ones.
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
import { SpringDamper } from '../../../../../2-systems/gameplay/systems/feel/SpringDamper';

export class OozeGame implements Minigame {
  readonly id = minigameId('q1_ooze');

  private scene: THREE.Group | null = null;
  private ooze: THREE.Object3D | null = null;
  private blobs: THREE.Object3D[] = [];
  private time = 0;
  private size = 1;
  private score = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private springDamper: SpringDamper | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.ooze = null;
    this.blobs = [];
    this.time = 0;
    this.size = 1;
    this.score = 0;
    this.burstEntries = [];
    this.springDamper = null;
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

    // ── Ooze: player avatar model ──
    const oozeModel = createBestAvailableInstance('model_player_avatar');
    if (oozeModel) {
      oozeModel.position.set(0, 0.5, 0);
      oozeModel.scale.setScalar(0.8);
      this.ooze = oozeModel;
      ctx.scene.add(this.ooze);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ooze!));
    } else {
      const oGeo = new THREE.SphereGeometry(0.5, 12, 12);
      const oMat = glowMaterial(PALETTE.neonGreen, 1.2);
      this.ooze = new THREE.Mesh(oGeo, oMat);
      this.ooze.position.set(0, 0.5, 0);
      ctx.scene.add(this.ooze);
      ctx.registerTeardown(oGeo);
      ctx.registerTeardown(oMat);
    }

    this.springDamper = new SpringDamper();

    // ── Blobs: tiki witchdoctor models ──
    for (let i = 0; i < 10; i++) {
      const blob = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (blob) {
        blob.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        blob.scale.setScalar(0.4);
        ctx.scene.add(blob);
        ctx.registerTeardown(() => ctx.scene?.remove(blob));
        this.blobs.push(blob);
      } else {
        const bGeo = new THREE.SphereGeometry(0.3 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.3, 10, 10);
        const bMat = mat(PALETTE.neonPink);
        const blob = new THREE.Mesh(bGeo, bMat);
        blob.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(blob);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.blobs.push(blob);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ooze) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ooze.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.ooze.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.ooze.position.x = Math.min(Math.max(this.ooze.position.x, -9), 9);
      this.ooze.position.z = Math.min(Math.max(this.ooze.position.z, -9), 9);
      this.ooze.position.y = 0.5 + bob(this.time, 2, 0.1);
      spin(this.ooze, dt, 1);
    }

    const obox = new THREE.Box3().setFromObject(this.ooze!);
    for (let i = this.blobs.length - 1; i >= 0; i--) {
      const blob = this.blobs[i];
      spin(blob, dt, 0.8);
      if (obox.intersectsBox(new THREE.Box3().setFromObject(blob))) {
        this.scene?.remove(blob);
        this.blobs.splice(i, 1);
        this.size += 0.1;
        this.score++;
        if (this.ooze) {
          const targetSize = this.size;
          this.springDamper?.step(dt);
          this.ooze.scale.setScalar(targetSize);
        }
        // Hit feedback: particle burst
        const burstFn = this.score % 5 === 0 ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(
          ctx.scene,
          blob.position.x,
          blob.position.y,
          blob.position.z,
          this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonPink,
          this.score % 5 === 0 ? 16 : 8,
        );
        this.burstEntries.push({ meshes, geo });

        const nb = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (nb) {
          nb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          nb.scale.setScalar(0.4);
          ctx.scene.add(nb);
          ctx.registerTeardown(() => ctx.scene?.remove(nb));
          this.blobs.push(nb);
        } else {
          const bGeo = new THREE.SphereGeometry(0.3 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.3, 10, 10);
          const bMat = mat(PALETTE.neonPink);
          const nb = new THREE.Mesh(bGeo, bMat);
          nb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ctx.scene.add(nb);
          ctx.registerTeardown(bGeo);
          ctx.registerTeardown(bMat);
          this.blobs.push(nb);
        }
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.3 + bob(this.time, 2.0, 0.1);
      this.statusBeacon.rotation.y += dt * 1.4;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.35, 4);
      const c = this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonGreen;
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
    if (this.ooze) { ctx.scene?.remove(this.ooze); this.ooze = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const b of this.blobs) ctx.scene?.remove(b);
    this.blobs = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
