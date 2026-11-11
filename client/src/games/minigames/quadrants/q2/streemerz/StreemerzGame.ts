/**
 * 2-systems/minigames/quadrants/q2/streemerz/StreemerzGame.ts
 * Game 21 — Streemerz. Spray paint the walls before time runs out.
 * Move: arrows/WASD. Paint: move over gray tiles.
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
import { GridStateStore } from '@engine/2-systems/gameplay/systems/grid/GridStateStore';

export class StreemerzGame implements Minigame {
  readonly id = minigameId('q2_streemerz');

    private _gridStore: GridStateStore | null = null;
private scene: THREE.Group | null = null;
  private painter: THREE.Object3D | null = null;
  private tiles: THREE.Object3D[] = [];
  private painted = 0;
  private time = 0;
  private complete = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.tiles = [];
    this.painted = 0;
    this.time = 0;
    this.complete = false;
    this.burstEntries = [];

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

    // ── Painter: player avatar model ──
    const painterModel = createBestAvailableInstance('model_player_avatar');
    if (painterModel) {
      painterModel.position.set(0, 0.4, 0);
      painterModel.scale.setScalar(0.8);
      this.painter = painterModel;
      ctx.scene.add(this.painter);
      ctx.registerTeardown(() => ctx.scene?.remove(this.painter!));
    } else {
      const pGeo = new THREE.SphereGeometry(0.3, 10, 10);
      const pMat = glowMaterial(PALETTE.neonPink, 1.2);
      this.painter = new THREE.Mesh(pGeo, pMat);
      this.painter.position.set(0, 0.4, 0);
      ctx.scene.add(this.painter);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    // ── Tiles: tiki witchdoctor models ──
    for (let i = 0; i < 16; i++) {
      const tile = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (tile) {
        tile.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.05, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        tile.scale.setScalar(0.4);
        (tile.userData as { painted: boolean }).painted = false;
        ctx.scene.add(tile);
        ctx.registerTeardown(() => ctx.scene?.remove(tile));
        this.tiles.push(tile);
      } else {
        const tGeo = new THREE.BoxGeometry(1, 0.1, 1);
        const tMat = mat(PALETTE.slateGray);
        const tile = new THREE.Mesh(tGeo, tMat);
        tile.position.set(-7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14, 0.05, -7 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 14);
        (tile.userData as { painted: boolean }).painted = false;
        ctx.scene.add(tile);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.tiles.push(tile);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.painter) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.painter.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.painter.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.painter.position.x = Math.min(Math.max(this.painter.position.x, -7), 7);
      this.painter.position.z = Math.min(Math.max(this.painter.position.z, -7), 7);
      this.painter.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    const pbox = new THREE.Box3().setFromObject(this.painter!);
    for (const t of this.tiles) {
      if (!this.complete && !(t.userData as { painted: boolean }).painted &&
          pbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
        (t.userData as { painted: boolean }).painted = true;
        t.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            const m = child.material as THREE.MeshLambertMaterial & { emissive?: THREE.Color };
            m.color?.setHex?.(PALETTE.neonYellow);
            if (m.emissive) m.emissive.setHex(PALETTE.neonYellow);
          }
        });
        this.painted++;
        const { meshes, geo } = spawnBurst(ctx.scene, t.position.x, t.position.y, t.position.z, PALETTE.neonYellow, 6);
        this.burstEntries.push({ meshes, geo });
        if (this.painted >= this.tiles.length) {
          this.complete = true;
          if (this.painter) {
            const { meshes: m2, geo: g2 } = spawnBurst(ctx.scene, this.painter.position.x, this.painter.position.y, this.painter.position.z, PALETTE.neonPink, 14);
            this.burstEntries.push({ meshes: m2, geo: g2 });
          }
        }
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.painted;
  }
  teardown(ctx: MinigameContext): void {
    if (this.painter) { ctx.scene?.remove(this.painter); this.painter = null; }
    for (const t of this.tiles) ctx.scene?.remove(t);
    this.tiles = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
