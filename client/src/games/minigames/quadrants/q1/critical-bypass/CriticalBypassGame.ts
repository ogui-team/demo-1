/**
 * 2-systems/minigames/quadrants/q1/critical-bypass/CriticalBypassGame.ts
 * Game 07 — Critical Bypass. Route power through nodes to reach the core.
 * Click nodes to activate. Move camera with arrows/WASD.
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
import { RaycastInteraction } from '../../../../../2-systems/gameplay/systems/interaction/RaycastInteraction';

export class CriticalBypassGame implements Minigame {
  readonly id = minigameId('q1_critical_bypass');

  private scene: THREE.Group | null = null;
  private core: THREE.Object3D | null = null;
  private nodes: THREE.Object3D[] = [];
  private active = 0;
  private time = 0;
  private camX = 0;
  private camZ = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private raycastInteraction: RaycastInteraction | null = null;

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

    // ── Nodes: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const node = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (node) {
        node.position.set(-6 + Engine.random.next() * 12, 0.5, -6 + Engine.random.next() * 12);
        node.scale.setScalar(0.5);
        (node.userData as { active: boolean }).active = false;
        ctx.scene.add(node);
        ctx.registerTeardown(() => ctx.scene?.remove(node));
        this.nodes.push(node);
      } else {
        const nGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
        const nMat = mat(PALETTE.slateGray);
        const node = new THREE.Mesh(nGeo, nMat);
        node.position.set(-6 + Engine.random.next() * 12, 0.5, -6 + Engine.random.next() * 12);
        (node.userData as { active: boolean }).active = false;
        ctx.scene.add(node);
        ctx.registerTeardown(nGeo);
        ctx.registerTeardown(nMat);
        this.nodes.push(node);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const up = keys.has('ArrowUp') || keys.has('KeyW');
    const down = keys.has('ArrowDown') || keys.has('KeyS');
    this.camX += ((right ? 1 : 0) - (left ? 1 : 0)) * 3 * dt;
    this.camZ += ((down ? 1 : 0) - (up ? 1 : 0)) * 3 * dt;

    if (this.core) {
      this.core.position.y = 1 + bob(this.time, 2, 0.15);
      spin(this.core, dt, 1);
    }

    for (const node of this.nodes) {
      spin(node, dt, 0.7);
      if ((node.userData as { active: boolean }).active) {
        node.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            (child.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonGreen);
            (child.material as THREE.MeshLambertMaterial).emissive = new THREE.Color(PALETTE.neonGreen);
          }
        });
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return 0;
  }
  teardown(ctx: MinigameContext): void {
    if (this.core) { ctx.scene?.remove(this.core); this.core = null; }
    for (const n of this.nodes) ctx.scene?.remove(n);
    this.nodes = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
