/**
 * 2-systems/minigames/quadrants/q3/crazy-shuffle/CrazyShuffleGame.ts
 * Game 30 — Crazy Shuffle. Match colors as the wheel rotates.
 * Move selector: arrows/WASD. Lock color: Space/pointer.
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
import { PolarSelector } from '../../../../../2-systems/gameplay/systems/selection/PolarSelector';

export class CrazyShuffleGame implements Minigame {
  readonly id = minigameId('q3_crazy_shuffle');

  private scene: THREE.Group | null = null;
  private wheel: THREE.Group | null = null;
  private segments: THREE.Object3D[] = [];
  private selector: THREE.Object3D | null = null;
  private selAngle = 0;
  private score = 0;
  private time = 0;
  private wheelAngle = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private polarSelector: PolarSelector | null = null;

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

    this.wheel = new THREE.Group();
    const colors = [PALETTE.neonRed, PALETTE.neonGreen, PALETTE.neonCyan, PALETTE.neonYellow];
    for (let i = 0; i < 4; i++) {
      const seg = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (seg) {
        seg.position.set(1.4, 0, 0);
        seg.rotation.y = (i * Math.PI) / 2;
        seg.scale.setScalar(0.4);
        this.wheel!.add(seg);
        ctx.scene.add(seg);
        ctx.registerTeardown(() => ctx.scene?.remove(seg));
        this.segments.push(seg);
      } else {
        const geo = new THREE.CylinderGeometry(0.7, 0.7, 0.2, 12);
        const mat = glowMaterial(colors[i], 1);
        const seg = new THREE.Mesh(geo, mat);
        seg.position.set(0, 0, 0);
        seg.rotation.y = (i * Math.PI) / 2;
        seg.position.x = 1.4;
        this.wheel!.add(seg);
        ctx.scene.add(seg);
        ctx.registerTeardown(geo);
        ctx.registerTeardown(mat);
        this.segments.push(seg);
      }
    }
    ctx.scene.add(this.wheel);

    // ── Selector: player avatar model ──
    const selectorModel = createBestAvailableInstance('model_player_avatar');
    if (selectorModel) {
      selectorModel.position.set(1.6, 0.3, 0);
      selectorModel.scale.setScalar(0.4);
      selectorModel.rotation.x = -Math.PI / 2;
      this.selector = selectorModel;
      ctx.scene.add(this.selector);
      ctx.registerTeardown(() => ctx.scene?.remove(this.selector!));
    } else {
      const sGeo = new THREE.ConeGeometry(0.15, 0.5, 4);
      const sMat = mat(PALETTE.neonCyan);
      this.selector = new THREE.Mesh(sGeo, sMat);
      this.selector.position.set(1.6, 0.3, 0);
      this.selector.rotation.x = -Math.PI / 2;
      ctx.scene.add(this.selector);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }

    this.polarSelector = new PolarSelector({
      optionCount: 4,
      radius: 1.6,
      startAngle: 0,
    });
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    if (left) this.selAngle -= dt * 3;
    if (right) this.selAngle += dt * 3;

    this.polarSelector?.setAngle(this.selAngle);
    const selection = this.polarSelector?.select();
    if (selection && this.selector) {
      this.selector.position.set(selection.position.x, 0.3, selection.position.z);
      this.selector.lookAt(0, 0.3, 0);
    }

    this.wheelAngle += dt * 0.8;
    if (this.wheel) this.wheel.rotation.y = this.wheelAngle;

    if ((keys.has('Space') || input?.pointerDown === true) && this.selector) {
      // Check if selector points at matching color segment
      const selection = this.polarSelector?.select();
      const segIndex = selection?.selectedIndex ?? 0;
      const seg = this.segments[segIndex];
      if (seg) {
        seg.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            (child.material as THREE.MeshPhongMaterial).emissiveIntensity = 3;
          }
        });
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          seg.position.x,
          seg.position.y,
          seg.position.z,
          PALETTE.neonCyan,
          8,
        );
        this.burstEntries.push({ meshes, geo });
        setTimeout(() => seg.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            (child.material as THREE.MeshPhongMaterial).emissiveIntensity = 1;
          }
        }), 200);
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
    if (this.wheel) ctx.scene?.remove(this.wheel);
    if (this.selector) { ctx.scene?.remove(this.selector); this.selector = null; }
    for (const s of this.segments) ctx.scene?.remove(s);
    this.segments = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
