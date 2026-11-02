/**
 * 2-systems/minigames/quadrants/q2/sharks/SharksGame.ts
 * Game 15 — Sharks. Avoid sharks in the ocean. Move: arrows/WASD.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { RunState } from '../../../../gameplay/systems/state/RunState';

export class SharksGame implements Minigame {
  readonly id = minigameId('q2_sharks');

  private scene: THREE.Group | null = null;
  private player: THREE.Object3D | null = null;
  private sharks: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private gameOver = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private runState: RunState | null = null;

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

    // ── Player: player avatar model ──
    const playerModel = createBestAvailableInstance('model_player_avatar');
    if (playerModel) {
      playerModel.position.set(0, 0.5, 0);
      this.player = playerModel;
      ctx.scene.add(this.player);
      ctx.registerTeardown(() => ctx.scene?.remove(this.player!));
    } else {
      const pGeo = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
      const pMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.player = new THREE.Mesh(pGeo, pMat);
      this.player.position.set(0, 0.5, 0);
      ctx.scene.add(this.player);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    this.runState = new RunState({ initial: 'playing' });
    this.runState.addTransition({ from: 'playing', to: 'gameOver' });

    // ── Sharks: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const shark = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (shark) {
        shark.position.set((Engine.random.next() - 0.5) * 14, 0.5, (Engine.random.next() - 0.5) * 12 - 4);
        shark.scale.setScalar(0.6);
        ctx.scene.add(shark);
        ctx.registerTeardown(() => ctx.scene?.remove(shark));
        this.sharks.push(shark);
      } else {
        const sGeo = new THREE.ConeGeometry(0.4, 0.9, 4);
        const sMat = mat(PALETTE.neonRed);
        const shark = new THREE.Mesh(sGeo, sMat);
        shark.position.set((Engine.random.next() - 0.5) * 14, 0.5, (Engine.random.next() - 0.5) * 12 - 4);
        ctx.scene.add(shark);
        ctx.registerTeardown(sGeo);
        ctx.registerTeardown(sMat);
        this.sharks.push(shark);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    if (this.gameOver || !this.player) return;
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const up = keys.has('ArrowUp') || keys.has('KeyW');
    const down = keys.has('ArrowDown') || keys.has('KeyS');
    this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
    this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
    this.player.position.y = 0.5 + bob(this.time, 3, 0.1);
    spin(this.player, dt, 1);

    const pbox = new THREE.Box3().setFromObject(this.player);
    for (const shark of this.sharks) {
      shark.position.z -= 4 * dt;
      if (shark.position.z < -7) {
        shark.position.z = 8;
        shark.position.x = (Engine.random.next() - 0.5) * 14;
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          shark.position.x,
          shark.position.y,
          shark.position.z,
          PALETTE.neonRed,
          6,
        );
        this.burstEntries.push({ meshes, geo });
      }
      spin(shark, dt, 1);
      if (new THREE.Box3().setFromObject(shark).intersectsBox(pbox)) {
        this.runState?.transitionTo('gameOver');
        this.gameOver = true;
        shark.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            (child.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonYellow);
          }
        });
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const shark of this.sharks) ctx.scene?.remove(shark);
    this.sharks = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
