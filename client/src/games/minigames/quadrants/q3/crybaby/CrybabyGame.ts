/**
 * 2-systems/minigames/quadrants/q3/crybaby/CrybabyGame.ts
 * Game 28 — Crybaby. Catch falling tears as a sad cloud. Move: arrows/WASD.
 * Feature: sinusoidal-lateral-drift (SinusDrift drives tear drift).
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, bob } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { SinusDrift } from '../../../../../2-systems/gameplay/systems/simulation/SinusDrift';

const rnd = (): number => (globalThis as any).Engine?.random?.next?.() ?? Math.random();

export class CrybabyGame implements Minigame {
  readonly id = minigameId('q3_crybaby');

  private scene: THREE.Group | null = null;
  private cloud: THREE.Object3D | null = null;
  private tears: THREE.Object3D[] = [];
  private score = 0;
  private missed = 0;
  private time = 0;
  private gameOver = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private sinusDrift: SinusDrift | null = null;
  private env: THREE.Object3D[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.score = 0;
    this.missed = 0;
    this.time = 0;
    this.gameOver = false;
    this.burstEntries = [];
    this.tears = [];
    this.env = [];
    this.cloud = null;

    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      const radius = 22 + rnd() * 4;
      const tree = createBestAvailableInstance(i % 2 === 0 ? 'model_tree_pine' : 'model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
        tree.scale.setScalar(0.6 + rnd() * 0.4);
        ctx.scene.add(tree);
        this.env.push(tree);
      }
    }
    for (let i = 0; i < 6; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((rnd() - 0.5) * 24, 0.2, (rnd() - 0.5) * 24);
        rock.scale.setScalar(0.45 + rnd() * 0.5);
        ctx.scene.add(rock);
        this.env.push(rock);
      }
    }

    const cloudModel = createBestAvailableInstance('model_player_avatar');
    if (cloudModel) {
      cloudModel.position.set(0, 1.1, 0);
      cloudModel.scale.setScalar(1.1);
      this.cloud = cloudModel;
      ctx.scene.add(this.cloud);
    } else {
      const cGeo = new THREE.SphereGeometry(0.8, 14, 14);
      const cMat = glowMaterial(PALETTE.neonPink, 1.2);
      this.cloud = new THREE.Mesh(cGeo, cMat);
      this.cloud.position.set(0, 1.1, 0);
      ctx.scene.add(this.cloud);
      ctx.registerTeardown(cGeo);
      ctx.registerTeardown(cMat);
    }

    this.sinusDrift = new SinusDrift({ speed: 1.0, amplitude: 0.6, frequency: 2.2, seed: 42 });

    for (let i = 0; i < 12; i++) this.spawnTear(ctx, 4 + i * 1.2);
  }

  private spawnTear(ctx: MinigameContext, y: number): void {
    let tear: THREE.Object3D;
    const model = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
    if (model) {
      model.scale.setScalar(0.28);
      tear = model;
    } else {
      const tGeo = new THREE.SphereGeometry(0.13, 8, 8);
      const tMat = glowMaterial(PALETTE.neonCyan, 1);
      tear = new THREE.Mesh(tGeo, tMat);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
    }
    tear.position.set((rnd() - 0.5) * 12, y, 0);
    tear.userData.vy = 2.2 + rnd() * 1.2;
    ctx.scene.add(tear);
    this.tears.push(tear);
  }

  private disposeBurstEntry(scene: THREE.Group | null, e: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }): void {
    scene?.remove(...e.meshes);
    for (const m of e.meshes) {
      if (Array.isArray(m.material)) m.material.forEach((mm) => mm.dispose());
      else (m.material as THREE.Material)?.dispose();
    }
    e.geo.dispose();
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cloud) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      if (!this.gameOver) {
        this.cloud.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6.2 * dt;
        this.cloud.position.x = Math.min(Math.max(this.cloud.position.x, -7), 7);
      }
      this.cloud.position.y = 1.1 + bob(this.time, 2.5, 0.08);
    }

    if (this.cloud && !this.gameOver) {
      const cloudBox = new THREE.Box3().setFromObject(this.cloud).expandByScalar(0.05);
      const fallBoost = 1 + Math.min(1.4, this.score * 0.03);
      for (let i = this.tears.length - 1; i >= 0; i--) {
        const tear = this.tears[i];
        const vy = (tear.userData.vy as number | undefined) ?? 2.8;
        tear.position.y -= vy * fallBoost * dt;
        const drift = this.sinusDrift?.getDrift(tear.position.x, tear.position.z, this.time + i * 0.2);
        if (drift) {
          tear.position.x += drift.x * dt * 1.4;
        } else {
          tear.position.x += Math.sin(this.time * 2 + i) * dt * 0.4;
        }
        tear.position.x = Math.min(Math.max(tear.position.x, -7.5), 7.5);
        tear.rotation.y += dt * 2;

        if (tear.position.y < -1.2) {
          this.missed += 1;
          this.scene?.remove(tear);
          this.tears.splice(i, 1);
          this.spawnTear(ctx, 7 + rnd() * 3);
          if (this.missed >= 8) this.gameOver = true;
          continue;
        }
        if (cloudBox.intersectsBox(new THREE.Box3().setFromObject(tear))) {
          this.scene?.remove(tear);
          this.tears.splice(i, 1);
          this.score++;
          const { meshes, geo } = spawnBurst(ctx.scene, tear.position.x, tear.position.y, tear.position.z, PALETTE.neonCyan, 7);
          this.burstEntries.push({ meshes, geo });
          this.spawnTear(ctx, 7 + rnd() * 3);
        }
      }
    }

    updateBursts(this.scene, this.burstEntries, dt);
    for (let i = this.burstEntries.length - 1; i >= 0; i--) {
      if (this.burstEntries[i].meshes.length === 0) {
        this.disposeBurstEntry(this.scene, this.burstEntries[i]);
        this.burstEntries.splice(i, 1);
      }
    }
  }

  getScore(): number { return this.score; }

  teardown(ctx: MinigameContext): void {
    if (this.cloud) { ctx.scene?.remove(this.cloud); this.cloud = null; }
    for (const t of this.tears) ctx.scene?.remove(t);
    for (const e of this.env) ctx.scene?.remove(e);
    for (const e of this.burstEntries) this.disposeBurstEntry(ctx.scene, e);
    this.tears = [];
    this.env = [];
    this.burstEntries = [];
    this.scene = null;
  }
}
