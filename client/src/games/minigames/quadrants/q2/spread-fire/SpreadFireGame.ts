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
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { CellularAutomaton } from '../../../../../2-systems/gameplay/systems/simulation/CellularAutomaton';

export class SpreadFireGame implements Minigame {
  readonly id = minigameId('q2_spread_fire');

  private scene: THREE.Group | null = null;
  private cursor: THREE.Object3D | null = null;
  private blocks: THREE.Object3D[] = [];
  private time = 0;
  private spreadTimer = 0;
  private score = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private cellularAutomaton: CellularAutomaton | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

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

    // ── Cursor: player avatar model ──
    const cursorModel = createBestAvailableInstance('model_player_avatar');
    if (cursorModel) {
      cursorModel.position.set(0, 0.4, 0);
      cursorModel.scale.setScalar(0.5);
      this.cursor = cursorModel;
      ctx.scene.add(this.cursor);
      ctx.registerTeardown(() => ctx.scene?.remove(this.cursor!));
    } else {
      const cGeo = new THREE.SphereGeometry(0.25, 8, 8);
      const cMat = mat(PALETTE.neonCyan);
      this.cursor = new THREE.Mesh(cGeo, cMat);
      this.cursor.position.set(0, 0.4, 0);
      ctx.scene.add(this.cursor);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    // ── Blocks: tiki witchdoctor models ──
    for (let i = 0; i < 25; i++) {
      const block = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (block) {
        block.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.45, -6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12);
        block.scale.setScalar(0.4);
        (block.userData as { burning: boolean }).burning = false;
        ctx.scene.add(block);
        ctx.registerTeardown(() => ctx.scene?.remove(block));
        this.blocks.push(block);
      } else {
        const bGeo = new THREE.BoxGeometry(0.9, 0.9, 0.9);
        const bMat = mat(PALETTE.slateGray);
        const block = new THREE.Mesh(bGeo, bMat);
        block.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.45, -6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12);
        (block.userData as { burning: boolean }).burning = false;
        ctx.scene.add(block);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.blocks.push(block);
      }
    }

    this.cellularAutomaton = new CellularAutomaton({
      width: 5,
      height: 5,
      spreadProbability: 0.4,
      burnDuration: 3,
    });
    // Start one burning
    this.cellularAutomaton.ignite(2, 2);
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -6), 6);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -6), 6);
      this.cursor.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    this.spreadTimer += dt;
    if (this.spreadTimer > 0.8) {
      this.spreadTimer = 0;
      this.cellularAutomaton?.step();
    }

    const cbox = new THREE.Box3().setFromObject(this.cursor!);
    for (const b of this.blocks) {
      if (cbox.intersectsBox(new THREE.Box3().setFromObject(b)) && (keys.has('Space') || input?.pointerDown === true)) {
        (b.userData as { burning: boolean }).burning = false;
        b.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            (child.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonGreen);
          }
        });
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          b.position.x,
          b.position.y,
          b.position.z,
          PALETTE.neonGreen,
          6,
        );
        this.burstEntries.push({ meshes, geo });
      }
      spin(b, dt, 0.5);
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.cursor) { ctx.scene?.remove(this.cursor); this.cursor = null; }
    for (const b of this.blocks) ctx.scene?.remove(b);
    this.blocks = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
