/**
 * 2-systems/minigames/quadrants/q2/megalonia/MegaloniaGame.ts
 * Game 16 — Megalonia. Battle monsters in a fantasy arena. Move: arrows/WASD.
 * Touch monsters to defeat them.
 *
 * Exercises contact-hit-flash by flashing the player on each contact and
 * applying a brief contact cooldown to avoid per-frame multi-hits.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { HitFlash } from '../../../../../2-systems/gameplay/systems/feel/HitFlash';

type Monster = { obj: THREE.Object3D; vx: number; vz: number; cooldown: number };

export class MegaloniaGame implements Minigame {
  readonly id = minigameId('q2_megalonia');

  private scene: THREE.Group | null = null;
  private player: THREE.Object3D | null = null;
  private monsters: Monster[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private hitFlash: HitFlash | null = null;

  private random(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.player = null;
    this.monsters = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.hitFlash = null;

    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + this.random() * 4;
      const tree = i % 2 === 0 ? createBestAvailableInstance('model_tree_pine') : createBestAvailableInstance('model_tree_dead');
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
      { duration: 0.08, peakIntensity: 3.2, color: 0xffffff, setEmissiveColor: true },
    );

    for (let i = 0; i < 8; i++) this.monsters.push(this.spawnMonster(ctx));
  }

  private spawnMonster(ctx: MinigameContext): Monster {
    const model = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
    let obj: THREE.Object3D;
    if (model) {
      model.scale.setScalar(0.6);
      obj = model;
    } else {
      const mGeo = new THREE.IcosahedronGeometry(0.5, 1);
      const mMat = mat(PALETTE.neonPink);
      obj = new THREE.Mesh(mGeo, mMat);
      ctx.registerTeardown(mGeo);
      ctx.registerTeardown(mMat);
    }
    obj.position.set((this.random() - 0.5) * 14, 0.5, (this.random() - 0.5) * 14);
    ctx.scene.add(obj);
    ctx.registerTeardown(() => ctx.scene?.remove(obj));
    return { obj, vx: (this.random() - 0.5) * 2, vz: (this.random() - 0.5) * 2, cooldown: 0 };
  }

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    this.time += dt;
    const keys = input.keys;
    const before = this.burstEntries.slice();
    updateBursts(this.scene, this.burstEntries, dt);
    this.disposeFinishedBursts(before);
    this.hitFlash?.update(dt);

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5.5 * dt;
      this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5.5 * dt;
      this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
      this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
      this.player.position.y = 0.8 + bob(this.time, 2, 0.08);
      spin(this.player, dt, 1.5);
    }

    const pbox = new THREE.Box3().setFromObject(this.player!);
    for (let i = this.monsters.length - 1; i >= 0; i--) {
      const monster = this.monsters[i];
      monster.cooldown = Math.max(0, monster.cooldown - dt);
      monster.obj.position.x += monster.vx * dt;
      monster.obj.position.z += monster.vz * dt;
      if (Math.abs(monster.obj.position.x) > 7) monster.vx *= -1;
      if (Math.abs(monster.obj.position.z) > 7) monster.vz *= -1;
      spin(monster.obj, dt, 1);
      if (monster.cooldown <= 0 && pbox.intersectsBox(new THREE.Box3().setFromObject(monster.obj))) {
        ctx.scene?.remove(monster.obj);
        this.monsters.splice(i, 1);
        this.score++;
        this.hitFlash?.flash('player');
        const { meshes, geo } = spawnBurst(ctx.scene, monster.obj.position.x, monster.obj.position.y, monster.obj.position.z, PALETTE.neonPink, 10);
        this.burstEntries.push({ meshes, geo });
        this.monsters.push(this.spawnMonster(ctx));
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
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const m of this.monsters) ctx.scene?.remove(m.obj);
    this.monsters = [];
    for (const e of this.burstEntries) {
      ctx.scene?.remove(...e.meshes);
      e.geo.dispose();
      for (const mesh of e.meshes) (mesh.material as THREE.Material).dispose();
    }
    this.burstEntries = [];
    this.hitFlash = null;
    this.scene = null;
  }
}
