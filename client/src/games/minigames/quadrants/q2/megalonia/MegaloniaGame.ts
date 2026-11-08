/**
 * 2-systems/minigames/quadrants/q2/megalonia/MegaloniaGame.ts
 * Game 16 — Megalonia. Battle monsters in a fantasy arena. Move: arrows/WASD.
 * Touch monsters to defeat them.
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
import { HitFlash } from '../../../../../2-systems/gameplay/systems/feel/HitFlash';

export class MegaloniaGame implements Minigame {
  readonly id = minigameId('q2_megalonia');

  private scene: THREE.Group | null = null;
  private player: THREE.Object3D | null = null;
  private monsters: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private hitFlash: HitFlash | null = null;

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
      playerModel.position.set(0, 0.8, 0);
      this.player = playerModel;
      ctx.scene.add(this.player);
      ctx.registerTeardown(() => ctx.scene?.remove(this.player!));
    } else {
      const pGeo = new THREE.CapsuleGeometry(0.35, 1, 4, 8);
      const pMat = glowMaterial(PALETTE.neonOrange, 1.2);
      this.player = new THREE.Mesh(pGeo, pMat);
      this.player.position.set(0, 0.8, 0);
      ctx.scene.add(this.player);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
    }

    this.hitFlash = new HitFlash(
      { resolve: () => this.player },
      {
        duration: 0.08,
        peakIntensity: 3.2,
        color: 0xffffff,
        setEmissiveColor: true,
      },
    );

    // ── Monsters: tiki witchdoctor models ──
    for (let i = 0; i < 8; i++) {
      const monster = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (monster) {
        monster.position.set((Engine.random.next() - 0.5) * 14, 0.5, (Engine.random.next() - 0.5) * 14);
        monster.scale.setScalar(0.6);
        ctx.scene.add(monster);
        ctx.registerTeardown(() => ctx.scene?.remove(monster));
        this.monsters.push(monster);
      } else {
        const mGeo = new THREE.IcosahedronGeometry(0.5, 1);
        const mMat = mat(PALETTE.neonPink);
        const monster = new THREE.Mesh(mGeo, mMat);
        monster.position.set((Engine.random.next() - 0.5) * 14, 0.5, (Engine.random.next() - 0.5) * 14);
        ctx.scene.add(monster);
        ctx.registerTeardown(mGeo);
        ctx.registerTeardown(mMat);
        this.monsters.push(monster);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
      this.player.position.y = 0.8 + bob(this.time, 2, 0.08);
      spin(this.player, dt, 1.5);
    }

    const pbox = new THREE.Box3().setFromObject(this.player!);
    for (let i = this.monsters.length - 1; i >= 0; i--) {
      const monster = this.monsters[i];
      spin(monster, dt, 1);
      monster.position.x += (Engine.random.next() - 0.5) * 2 * dt;
      monster.position.z += (Engine.random.next() - 0.5) * 2 * dt;
      if (pbox.intersectsBox(new THREE.Box3().setFromObject(monster))) {
        this.scene?.remove(monster);
        this.monsters.splice(i, 1);
        this.score++;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          monster.position.x,
          monster.position.y,
          monster.position.z,
          PALETTE.neonPink,
          10,
        );
        this.burstEntries.push({ meshes, geo });

        const nm = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (nm) {
          nm.position.set((Engine.random.next() - 0.5) * 14, 0.5, (Engine.random.next() - 0.5) * 14);
          nm.scale.setScalar(0.6);
          ctx.scene.add(nm);
          ctx.registerTeardown(() => ctx.scene?.remove(nm));
          this.monsters.push(nm);
        } else {
          const mGeo = new THREE.IcosahedronGeometry(0.5, 1);
          const mMat = mat(PALETTE.neonPink);
          const nm = new THREE.Mesh(mGeo, mMat);
          nm.position.set((Engine.random.next() - 0.5) * 14, 0.5, (Engine.random.next() - 0.5) * 14);
          ctx.scene.add(nm);
          ctx.registerTeardown(mGeo);
          ctx.registerTeardown(mMat);
          this.monsters.push(nm);
        }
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
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const m of this.monsters) ctx.scene?.remove(m);
    this.monsters = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
