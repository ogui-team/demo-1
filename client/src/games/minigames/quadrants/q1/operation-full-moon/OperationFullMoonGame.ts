/**
 * 2-systems/minigames/quadrants/q1/operation-full-moon/OperationFullMoonGame.ts
 * Game 10 — Operation Full-Moon. Land your module on glowing pads.
 * Move: arrows/WASD. Thrust: Space/pointer.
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
import { PhysicsSystem } from '@engine/2-systems/gameplay/systems/physics/PhysicsSystem';

export class OperationFullMoonGame implements Minigame {
  readonly id = minigameId('q1_operation_full_moon');

    private _physics: PhysicsSystem | null = null;
private scene: THREE.Group | null = null;
  private module: THREE.Object3D | null = null;
  private pads: THREE.Object3D[] = [];
  private landedPads = new Set<THREE.Object3D>();
  private landed = 0;
  private time = 0;
  private vy = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.pads = [];
    this.landedPads = new Set();
    this.landed = 0;
    this.time = 0;
    this.vy = 0;
    this.burstEntries = [];

    // ── Environment: trees around the landing zone ──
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

    // ── Module: player avatar model ──
    const moduleModel = createBestAvailableInstance('model_player_avatar');
    if (moduleModel) {
      moduleModel.position.set(0, 4, 0);
      moduleModel.scale.setScalar(0.8);
      this.module = moduleModel;
      ctx.scene.add(this.module);
      ctx.registerTeardown(() => ctx.scene?.remove(this.module!));
    } else {
      const mGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.8, 8);
      const mMat = mat(PALETTE.silver);
      this.module = new THREE.Mesh(mGeo, mMat);
      this.module.position.set(0, 4, 0);
      ctx.scene.add(this.module);
      ctx.registerTeardown(mGeo);
      ctx.registerTeardown(mMat);
    }

    // ── Pads: tiki witchdoctor models ──
    for (let i = 0; i < 5; i++) {
      const pad = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (pad) {
        pad.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.05, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        pad.scale.setScalar(0.4);
        ctx.scene.add(pad);
        ctx.registerTeardown(() => ctx.scene?.remove(pad));
        this.pads.push(pad);
      } else {
        const pGeo = new THREE.CircleGeometry(0.7, 8);
        const pMat = glowMaterial(PALETTE.neonGreen, 1);
        const pad = new THREE.Mesh(pGeo, pMat);
        pad.rotation.x = -Math.PI / 2;
        pad.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.05, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(pad);
        ctx.registerTeardown(pGeo);
        ctx.registerTeardown(pMat);
        this.pads.push(pad);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.module) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.module.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 4 * dt;
      this.module.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 4 * dt;
      this.module.position.x = Math.min(Math.max(this.module.position.x, -9), 9);
      this.module.position.z = Math.min(Math.max(this.module.position.z, -9), 9);

      const thrusting = keys.has('Space') || input?.pointerDown === true;
      if (thrusting) this.vy -= 6 * dt;
      this.vy += 8 * dt; // gravity
      this.module.position.y += this.vy * dt;

      if (this.module.position.y < 0.6) {
        this.module.position.y = 0.6;
        const softLanding = Math.abs(this.vy) < 8;
        this.vy = 0;
        for (const pad of this.pads) {
          if (!this.landedPads.has(pad) && this.module.position.distanceTo(pad.position) < 1.2) {
            const { meshes, geo } = spawnBurst(
              ctx.scene,
              pad.position.x,
              pad.position.y,
              pad.position.z,
              softLanding ? PALETTE.neonGreen : PALETTE.neonYellow,
              10,
            );
            this.burstEntries.push({ meshes, geo });
            this.landedPads.add(pad);
            this.landed += softLanding ? 1 : 1;
            pad.traverse((child) => {
              if (child instanceof THREE.Mesh) {
                const m = child.material as THREE.MeshLambertMaterial & { emissive?: THREE.Color; emissiveIntensity?: number };
                m.color?.setHex?.(PALETTE.neonCyan);
                if (m.emissive) { m.emissive.setHex(PALETTE.neonCyan); if ('emissiveIntensity' in m) (m as any).emissiveIntensity = 1.5; }
              }
            });
          }
        }
      }
      this.module.position.y = Math.max(this.module.position.y, 0.6);
      spin(this.module, dt, 0.5);
    }

    for (const pad of this.pads) {
      pad.position.y = 0.05 + bob(this.time, 2, 0.03);
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.landed;
  }
  teardown(ctx: MinigameContext): void {
    if (this.module) { ctx.scene?.remove(this.module); this.module = null; }
    for (const p of this.pads) ctx.scene?.remove(p);
    this.pads = [];
    this.landedPads.clear();
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
