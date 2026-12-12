/**
 * 2-systems/minigames/quadrants/q2/spread-fire/SpreadFireGame.ts
 * Game 22 — Spread Fire. Contain the spreading fire by isolating burning blocks.
 * Click blocks to isolate. Move cursor: arrows/WASD.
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
import { CellularAutomaton } from '../../../../../2-systems/gameplay/systems/simulation/CellularAutomaton';

export class SpreadFireGame implements Minigame {
  readonly id = minigameId('q2_spread_fire');

  private scene: THREE.Group | null = null;
  private cursor: THREE.Object3D | null = null;
  private blocks: THREE.Mesh[] = [];
  private burning = new Set<number>();
  private timer = 0;
  private isolated = 0;
  private time = 0;
  private complete = false;
  private gameOver = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private ca: CellularAutomaton | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.cursor = null;
    this.blocks = [];
    this.burning = new Set<number>();
    this.timer = 0;
    this.isolated = 0;
    this.time = 0;
    this.complete = false;
    this.gameOver = false;
    this.burstEntries = [];
    this.ca = null;
    this.statusBeacon = null;

    // Register background models as environmental props
    const loader = (path: string, x: number, z: number, scale: number) => {
      const inst = createBestAvailableInstance(path);
      if (inst) {
        inst.position.set(x, 0, z);
        inst.scale.setScalar(scale);
        ctx.scene.add(inst);
        ctx.registerTeardown(() => ctx.scene?.remove(inst));
      }
    };

    // Keys, not URLs: the packed runtime resolves node names in
    // all_models.glb. Full `/assets/models/...` strings never matched a node
    // (and those subdirs do not exist), so these always missed silently.
    loader('sci_fi_hoverbike', -8, -4, 1.2);
    loader('arcade_cabinet_01', 8, -4, 1.0);

    // Recreate cursor as a high-quality model
    const inst = createBestAvailableInstance('chess_bishop_white');
    if (inst) {
      this.cursor = inst;
      this.cursor.position.set(0, 0.8, 4);
      this.cursor.scale.setScalar(1.5);
      ctx.scene.add(this.cursor);
      ctx.registerTeardown(() => ctx.scene?.remove(inst));
    } else {
      const geo = new THREE.ConeGeometry(0.25, 0.8, 8);
      const m = mat(PALETTE.neonCyan);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(0, 0.8, 4);
      this.cursor = mesh;
      ctx.scene.add(mesh);
      ctx.registerTeardown(geo);
      ctx.registerTeardown(m);
    }

    this.ca = new CellularAutomaton(
      { width: 5, height: 5, spreadProbability: 0.35, burnDuration: 4 },
      Math.floor(((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 10000),
    );
    this.ca.ignite(2, 2);

    // Create 5x5 grid of fire blocks with CA-driven state
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        const geo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
        const m = mat(PALETTE.neonYellow);
        const block = new THREE.Mesh(geo, m);
        block.position.set((x - 2) * 1.1, 0.45, (y - 2) * 1.1);
        ctx.scene.add(block);
        this.blocks.push(block);
        ctx.registerTeardown(geo);
        ctx.registerTeardown(m);
      }
    }

    // GBA-style status beacon: objective/progress indicator
    this.statusBeacon = createStatusBeacon(PALETTE.neonOrange, 0.28);
    this.statusBeacon.position.set(0, 2.4, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown(() => { if (this.statusBeacon) ctx.scene.remove(this.statusBeacon); });
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));

    this.syncFromCA();
  }

  private syncFromCA(): void {
    if (!this.ca) return;
    this.burning.clear();
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        const idx = y * 5 + x;
        const state = this.ca.getState(x, y);
        if (state === 'burning') this.burning.add(idx);
        const block = this.blocks[idx];
        if (!block) continue;
        const m = block.material as THREE.MeshLambertMaterial & { emissive?: THREE.Color };
        if (state === 'burning') {
          m.color?.setHex?.(PALETTE.neonRed);
          if (m.emissive) m.emissive.setHex(PALETTE.neonOrange);
          block.scale.setScalar(1);
        } else if (state === 'burnt') {
          m.color?.setHex?.(PALETTE.slateGray);
          if (m.emissive) m.emissive.setHex(0x000000);
          block.scale.setScalar(0.85);
        } else {
          m.color?.setHex?.(PALETTE.neonYellow);
          if (m.emissive) m.emissive.setHex(0x000000);
          block.scale.setScalar(1);
        }
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    // Update cursor
    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 4 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 4 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -5), 5);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -5), 5);
      this.cursor.position.y = 0.8 + bob(this.time, 2, 0.1);
      spin(this.cursor, dt, 0.5);
    }

    if (!this.complete && !this.gameOver) {
      this.timer += dt;
      if (this.timer > 0.8) {
        this.timer = 0;
        this.ca?.step();
        this.syncFromCA();
        if (this.burning.size === 0) {
          this.isolated++;
          this.complete = true;
          if (this.cursor) {
            const { meshes, geo } = spawnBurst(ctx.scene, this.cursor.position.x, this.cursor.position.y, this.cursor.position.z, PALETTE.neonGreen, 16);
            this.burstEntries.push({ meshes, geo });
          }
        } else if (this.ca && this.ca.getGrid().every((cell) => cell !== 'burning')) {
          this.gameOver = true;
          if (this.cursor) {
            const { meshes, geo } = spawnBurst(ctx.scene, this.cursor.position.x, this.cursor.position.y, this.cursor.position.z, PALETTE.neonRed, 16);
            this.burstEntries.push({ meshes, geo });
          }
        }
      }
    }

    // Pulse burning blocks and status beacon
    for (const idx of this.burning) {
      const block = this.blocks[idx];
      if (block) block.scale.setScalar(1 + pulse(this.time + idx, 5, 0.06, 1.12));
    }
    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.4 + bob(this.time, 2.5, 0.12);
      this.statusBeacon.rotation.y += dt * 1.8;
      const matB = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in matB) matB.emissiveIntensity = glowPulse(this.time, 1.0, 0.5, 4);
      if (!this.complete && !this.gameOver) {
        matB.color?.setHex?.(this.burning.size > 0 ? PALETTE.neonOrange : PALETTE.neonGreen);
        (matB as any).emissive?.setHex?.(this.burning.size > 0 ? PALETTE.neonOrange : PALETTE.neonGreen);
      }
    }

    // Handle extinguishing (Space key / pointer)
    if (this.cursor && !this.complete && !this.gameOver && (keys.has('Space') || input?.pointerDown === true)) {
      const cbox = new THREE.Box3().setFromObject(this.cursor);
      for (const idx of this.burning) {
        const block = this.blocks[idx];
        if (!block) continue;
        const bbox = new THREE.Box3().setFromObject(block);
        if (cbox.intersectsBox(bbox)) {
          const cx = idx % 5;
          const cy = Math.floor(idx / 5);
          this.ca?.setState(cx, cy, 'empty');
          this.syncFromCA();
          const { meshes, geo } = spawnBurst(ctx.scene, block.position.x, 0.9, block.position.z, PALETTE.neonGreen, 6);
          this.burstEntries.push({ meshes, geo });
          break;
        }
      }
    }

    updateBursts(this.scene, this.burstEntries, dt);
  }

  getScore(): number { return this.isolated + (this.complete ? 5 : 0); }

  teardown(ctx: MinigameContext): void {
    this.burstEntries.forEach((e) => {
      e.meshes.forEach((m) => ctx.scene.remove(m));
      e.geo.dispose();
    });
    this.burstEntries = [];
    if (this.cursor) {
      ctx.scene.remove(this.cursor);
      this.cursor = null;
    }
    if (this.statusBeacon) {
      ctx.scene.remove(this.statusBeacon);
      this.statusBeacon = null;
    }
    for (const b of this.blocks) ctx.scene.remove(b);
    this.blocks = [];
    this.burning.clear();
    this.scene = null;
    this.ca = null;
  }
}
