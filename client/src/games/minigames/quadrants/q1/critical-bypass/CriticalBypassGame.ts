/**
 * 2-systems/minigames/quadrants/q1/critical-bypass/CriticalBypassGame.ts
 * Game 07 — Critical Bypass. Route power through nodes to reach the core.
 * Move cursor with arrows/WASD, activate nearby node with Space/pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import type { RaycastInteraction } from '../../../../../2-systems/gameplay/systems/interaction/RaycastInteraction';
import { RaycastInteraction as _RaycastInteraction } from '../../../../../2-systems/gameplay/systems/interaction/RaycastInteraction';
void _RaycastInteraction;

export class CriticalBypassGame implements Minigame {
  readonly id = minigameId('q1_critical_bypass');

  private scene: THREE.Group | null = null;
  private core: THREE.Object3D | null = null;
  private cursor: THREE.Object3D | null = null;
  private nodes: THREE.Object3D[] = [];
  private active = 0;
  private time = 0;
  private complete = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private raycastInteraction: RaycastInteraction | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.active = 0;
    this.time = 0;
    this.complete = false;
    this.nodes = [];
    this.burstEntries = [];
    this.raycastInteraction = null;
    this.statusBeacon = null;

    // ── Environment: trees around the arena ──
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4;
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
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

    // ── Core: player avatar model ──
    const coreModel = createBestAvailableInstance('model_player_avatar');
    if (coreModel) {
      coreModel.position.set(0, 1, 0);
      coreModel.scale.setScalar(1.5);
      this.core = coreModel;
      ctx.scene.add(this.core);
      ctx.registerTeardown(() => ctx.scene?.remove(this.core!));
    } else {
      const cGeo = new THREE.SphereGeometry(0.8, 16, 16);
      const cMat = glowMaterial(PALETTE.neonPurple, 2);
      this.core = new THREE.Mesh(cGeo, cMat);
      this.core.position.set(0, 1, 0);
      ctx.scene.add(this.core);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    // ── Cursor: player avatar model ──
    const cursorModel = createBestAvailableInstance('model_player_avatar');
    if (cursorModel) {
      cursorModel.position.set(0, 0.5, 3);
      cursorModel.scale.setScalar(0.45);
      this.cursor = cursorModel;
      ctx.scene.add(this.cursor);
      ctx.registerTeardown(() => ctx.scene?.remove(this.cursor!));
    } else {
      const cuGeo = new THREE.SphereGeometry(0.25, 10, 10);
      const cuMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.cursor = new THREE.Mesh(cuGeo, cuMat);
      this.cursor.position.set(0, 0.5, 3);
      ctx.scene.add(this.cursor);
      ctx.registerTeardown(cuGeo);
      ctx.registerTeardown(cuMat);
    }

    // ── Nodes: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const node = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (node) {
        node.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.5, -6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12);
        node.scale.setScalar(0.5);
        (node.userData as { active: boolean }).active = false;
        ctx.scene.add(node);
        ctx.registerTeardown(() => ctx.scene?.remove(node));
        this.nodes.push(node);
      } else {
        const nGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
        const nMat = mat(PALETTE.slateGray);
        const node = new THREE.Mesh(nGeo, nMat);
        node.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 0.5, -6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12);
        (node.userData as { active: boolean }).active = false;
        ctx.scene.add(node);
        ctx.registerTeardown(nGeo);
        ctx.registerTeardown(nMat);
        this.nodes.push(node);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonPurple, 0.24);
    this.statusBeacon.position.set(0, 2.6, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -7), 7);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -7), 7);
      this.cursor.position.y = 0.5 + bob(this.time, 3, 0.08);
      spin(this.cursor, dt, 2);
    }

    if (this.core) {
      this.core.position.y = 1 + bob(this.time, 2, 0.15);
      spin(this.core, dt, 1);
    }

    const activatePressed = keys.has('Space') || input?.pointerDown === true;
    for (const node of this.nodes) {
      spin(node, dt, 0.7);
      const ud = node.userData as { active: boolean };
      if (!this.complete && !ud.active && activatePressed && this.cursor && this.cursor.position.distanceTo(node.position) < 1.2) {
        ud.active = true;
        this.active++;
        const burstFn = (this.active % 4 === 0 || this.active === this.nodes.length) ? spawnBigBurst : spawnBurst;
        const { meshes, geo } = burstFn(ctx.scene, node.position.x, node.position.y, node.position.z, PALETTE.neonGreen, this.active % 4 === 0 ? 14 : 8);
        this.burstEntries.push({ meshes, geo });
      }
      if (ud.active) {
        node.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            const matAny = child.material as THREE.MeshLambertMaterial & { emissive?: THREE.Color; emissiveIntensity?: number };
            matAny.color?.setHex?.(PALETTE.neonGreen);
            if (matAny.emissive) { matAny.emissive.setHex(PALETTE.neonGreen); if ('emissiveIntensity' in matAny) (matAny as any).emissiveIntensity = 1.2; }
          }
        });
      }
    }

    if (!this.complete && this.nodes.length > 0 && this.active >= this.nodes.length) {
      this.complete = true;
      if (this.core) {
        const { meshes, geo } = spawnBigBurst(ctx.scene, this.core.position.x, this.core.position.y, this.core.position.z, PALETTE.neonPurple, 22);
        this.burstEntries.push({ meshes, geo });
        this.core.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            const matAny = child.material as THREE.MeshLambertMaterial & { emissive?: THREE.Color; emissiveIntensity?: number };
            matAny.color?.setHex?.(PALETTE.neonCyan);
            if (matAny.emissive) { matAny.emissive.setHex(PALETTE.neonCyan); if ('emissiveIntensity' in matAny) (matAny as any).emissiveIntensity = 2.5; }
          }
        });
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.6 + bob(this.time, 2.2, 0.1);
      this.statusBeacon.rotation.y += dt * 1.4;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, this.complete ? 1.3 : 0.9, 0.35, 4);
      const c = this.complete ? PALETTE.neonCyan : (this.active > 0 ? PALETTE.neonGreen : PALETTE.neonPurple);
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    updateBursts(this.scene, this.burstEntries, dt);
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.active;
  }

  teardown(ctx: MinigameContext): void {
    if (this.core) { ctx.scene?.remove(this.core); this.core = null; }
    if (this.cursor) { ctx.scene?.remove(this.cursor); this.cursor = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const n of this.nodes) ctx.scene?.remove(n);
    this.nodes = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
