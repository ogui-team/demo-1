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
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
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

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: trees around the arena ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + Engine.random.next() * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.6 + Engine.random.next() * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Rocks ──
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((Engine.random.next() - 0.5) * 28, 0.2, (Engine.random.next() - 0.5) * 28);
        rock.scale.setScalar(0.5 + Engine.random.next() * 0.6);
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
        item.position.set((Engine.random.next() - 0.5) * 14, 5 + i * 1.2, (Engine.random.next() - 0.5) * 6);
        item.scale.setScalar(0.3);
        ctx.scene.add(item);
        ctx.registerTeardown(() => ctx.scene?.remove(item));
        this.items.push(item);
      } else {
        const iGeo = new THREE.SphereGeometry(0.22, 8, 8);
        const iMat = glowMaterial(PALETTE.neonCyan, 1);
        const item = new THREE.Mesh(iGeo, iMat);
        item.position.set((Engine.random.next() - 0.5) * 14, 5 + i * 1.2, (Engine.random.next() - 0.5) * 6);
        ctx.scene.add(item);
        ctx.registerTeardown(iGeo);
        ctx.registerTeardown(iMat);
        this.items.push(item);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.tray) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      this.tray.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 7 * dt;
      this.tray.position.x = Math.min(Math.max(this.tray.position.x, -7), 7);
      this.tray.position.z = Math.sin(this.time) * 2;
    }

    const tbox = new THREE.Box3().setFromObject(this.tray!);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      item.position.y -= 4 * dt;
      item.position.x += Math.sin(this.time + i) * dt * 0.4;
      spin(item, dt, 2);
      if (item.position.y < 0.2) {
        item.position.y = 8;
        item.position.x = (Engine.random.next() - 0.5) * 14;
        item.position.z = (Engine.random.next() - 0.5) * 6;
      }
      if (tbox.intersectsBox(new THREE.Box3().setFromObject(item))) {
        this.scene?.remove(item);
        this.items.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          item.position.x,
          item.position.y,
          item.position.z,
          PALETTE.neonCyan,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const ni = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (ni) {
          ni.position.set((Engine.random.next() - 0.5) * 14, 8, (Engine.random.next() - 0.5) * 6);
          ni.scale.setScalar(0.3);
          ctx.scene.add(ni);
          ctx.registerTeardown(() => ctx.scene?.remove(ni));
          this.items.push(ni);
        } else {
          const iGeo = new THREE.SphereGeometry(0.22, 8, 8);
          const iMat = glowMaterial(PALETTE.neonCyan, 1);
          const ni = new THREE.Mesh(iGeo, iMat);
          ni.position.set((Engine.random.next() - 0.5) * 14, 8, (Engine.random.next() - 0.5) * 6);
          ctx.scene.add(ni);
          ctx.registerTeardown(iGeo);
          ctx.registerTeardown(iMat);
          this.items.push(ni);
        }
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.tray) { ctx.scene?.remove(this.tray); this.tray = null; }
    for (const i of this.items) ctx.scene?.remove(i);
    this.items = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
