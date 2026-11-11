/**
 * 2-systems/minigames/quadrants/q2/french-baker/FrenchBakerGame.ts
 * Game 17 — French Baker. Catch falling baguettes in your tray.
 * Move tray: arrows/WASD. Dropped loaves cost points.
 *
 * Exercises axis-locked-catch by resolving tray input through AxisLock.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, mat, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { AxisLock } from '../../../../../2-systems/gameplay/systems/controls/AxisLock';

type Baguette = { obj: THREE.Object3D; vy: number };

export class FrenchBakerGame implements Minigame {
  readonly id = minigameId('q2_french_baker');

  private scene: THREE.Group | null = null;
  private tray: THREE.Object3D | null = null;
  private baguettes: Baguette[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private axisLock: AxisLock | null = null;

  private random(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.tray = null;
    this.baguettes = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.axisLock = new AxisLock({ lockedAxis: 'z', lockedValue: 0, ignoreInputOnLocked: true });

    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + this.random() * 4;
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
        tree.scale.setScalar(0.6 + this.random() * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((this.random() - 0.5) * 28, 0.2, (this.random() - 0.5) * 28);
        rock.scale.setScalar(0.5 + this.random() * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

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

    for (let i = 0; i < 5; i++) {
      this.baguettes.push(this.spawnBaguette(ctx, 3 + i * 0.9));
    }
  }

  private spawnBaguette(ctx: MinigameContext, y = 6): Baguette {
    const model = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
    let obj: THREE.Object3D;
    if (model) {
      model.scale.setScalar(0.4);
      obj = model;
    } else {
      const bGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.9, 8);
      const bMat = mat(PALETTE.neonOrange);
      obj = new THREE.Mesh(bGeo, bMat);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
    }
    obj.position.set(-8 + this.random() * 16, y, 0);
    ctx.scene.add(obj);
    ctx.registerTeardown(() => ctx.scene?.remove(obj));
    return { obj, vy: 3.5 + this.random() * 1.5 };
  }

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    this.time += dt;
    const keys = input.keys;
    const before = this.burstEntries.slice();
    updateBursts(this.scene, this.burstEntries, dt);
    this.disposeFinishedBursts(before);

    if (this.tray) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const locked = this.axisLock?.resolve((right ? 1 : 0) - (left ? 1 : 0), 0, this.time);
      this.tray.position.x += (locked?.x ?? 0) * 7 * dt;
      this.tray.position.x = Math.min(Math.max(this.tray.position.x, -9), 9);
      this.tray.position.z = Math.sin(this.time) * 2; // visual drift on locked axis
    }

    const tbox = new THREE.Box3().setFromObject(this.tray!);
    for (const b of this.baguettes) {
      b.vy = Math.min(b.vy + dt * 0.5, 7);
      b.obj.position.y -= b.vy * dt;
      spin(b.obj, dt, 2);
      if (b.obj.position.y < 0.15) {
        this.score = Math.max(0, this.score - 1);
        b.obj.position.set(-8 + this.random() * 16, 6, 0);
        b.vy = 3.5 + this.random() * 1.5;
      } else if (tbox.intersectsBox(new THREE.Box3().setFromObject(b.obj))) {
        this.score++;
        const { meshes, geo } = spawnBurst(ctx.scene, b.obj.position.x, b.obj.position.y, b.obj.position.z, PALETTE.neonOrange, 8);
        this.burstEntries.push({ meshes, geo });
        b.obj.position.set(-8 + this.random() * 16, 6, 0);
        b.vy = 3.5 + this.random() * 1.5 + Math.min(this.score * 0.03, 1.5);
      }
    }
  }

  private disposeFinishedBursts(before: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[]): void {
    for (const entry of before) {
      if (this.burstEntries.includes(entry)) continue;
      entry.geo.dispose();
      for (const mesh of entry.meshes) (mesh.material as THREE.Material).dispose();
    }
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }

  teardown(ctx: MinigameContext): void {
    if (this.tray) { ctx.scene?.remove(this.tray); this.tray = null; }
    for (const b of this.baguettes) ctx.scene?.remove(b.obj);
    this.baguettes = [];
    for (const e of this.burstEntries) {
      ctx.scene?.remove(...e.meshes);
      e.geo.dispose();
      for (const mesh of e.meshes) (mesh.material as THREE.Material).dispose();
    }
    this.burstEntries = [];
    this.axisLock = null;
    this.scene = null;
  }
}
