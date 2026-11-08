/**
 * 2-systems/minigames/quadrants/q2/french-baker/FrenchBakerGame.ts
 * Game 17 — French Baker. Catch falling baguettes in your tray.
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
import { AxisLock } from '../../../../../2-systems/gameplay/systems/controls/AxisLock';

export class FrenchBakerGame implements Minigame {
  readonly id = minigameId('q2_french_baker');

  private scene: THREE.Group | null = null;
  private tray: THREE.Object3D | null = null;
  private baguettes: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private axisLock: AxisLock | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: trees around the bakery ──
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
      const tMat = mat(PALETTE.silver);
      this.tray = new THREE.Mesh(tGeo, tMat);
      this.tray.position.set(0, 0.3, 0);
      ctx.scene.add(this.tray);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
    }

    this.axisLock = new AxisLock({
      lockedAxis: 'z',
      lockedValue: Math.sin(this.time) * 2,
      ignoreInputOnLocked: true,
    });

    // ── Baguettes: tiki witchdoctor models ──
    for (let i = 0; i < 5; i++) {
      const baguette = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (baguette) {
        baguette.position.set(-8 + Engine.random.next() * 16, 6, -4 + Engine.random.next() * 8);
        baguette.scale.setScalar(0.4);
        ctx.scene.add(baguette);
        ctx.registerTeardown(() => ctx.scene?.remove(baguette));
        this.baguettes.push(baguette);
      } else {
        const bGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.9, 8);
        const bMat = mat(PALETTE.neonOrange);
        const baguette = new THREE.Mesh(bGeo, bMat);
        baguette.position.set(-8 + Engine.random.next() * 16, 6, -4 + Engine.random.next() * 8);
        ctx.scene.add(baguette);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.baguettes.push(baguette);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.tray) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const locked = this.axisLock?.resolve(
        (right ? 1 : 0) - (left ? 1 : 0),
        0,
        this.time,
      );
      this.tray.position.x += (locked?.x ?? 0) * 7 * dt;
      this.tray.position.x = Math.min(Math.max(this.tray.position.x, -9), 9);
      this.tray.position.z = Math.sin(this.time) * 2;
    }

    const tbox = new THREE.Box3().setFromObject(this.tray!);
    for (let i = this.baguettes.length - 1; i >= 0; i--) {
      const b = this.baguettes[i];
      b.position.y -= 4 * dt;
      if (b.position.y < 0.2) {
        b.position.y = 6;
        b.position.x = -8 + Engine.random.next() * 16;
        b.position.z = -4 + Engine.random.next() * 8;
      }
      spin(b, dt, 2);
      if (tbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
        this.score++;
        b.position.y = 6;
        b.position.x = -8 + Engine.random.next() * 16;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          b.position.x,
          b.position.y,
          b.position.z,
          PALETTE.neonOrange,
          8,
        );
        this.burstEntries.push({ meshes, geo });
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
    for (const b of this.baguettes) ctx.scene?.remove(b);
    this.baguettes = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
