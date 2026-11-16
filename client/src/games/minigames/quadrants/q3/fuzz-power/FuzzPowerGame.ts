/**
 * 2-systems/minigames/quadrants/q3/fuzz-power/FuzzPowerGame.ts
 * Game 31 — Fuzz Power. Guide the fuzzy ball through obstacles.
 * Move: arrows/WASD.
 * Feature: elastic-bounce-deflection (ElasticBounce drives bounce velocity on hit).
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, bob } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { ElasticBounce } from '../../../../../2-systems/gameplay/systems/physics/ElasticBounce';

const rnd = (): number => (globalThis as any).Engine?.random?.next?.() ?? Math.random();

export class FuzzPowerGame implements Minigame {
  readonly id = minigameId('q3_fuzz_power');

  private scene: THREE.Group | null = null;
  private fuzzy: THREE.Object3D | null = null;
  private obstacles: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private vx = 0;
  private vz = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private elasticBounce: ElasticBounce | null = null;
  private env: THREE.Object3D[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.score = 0;
    this.time = 0;
    this.vx = 0;
    this.vz = 0;
    this.obstacles = [];
    this.burstEntries = [];
    this.env = [];
    this.fuzzy = null;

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

    const fuzzyModel = createBestAvailableInstance('model_player_avatar');
    if (fuzzyModel) {
      fuzzyModel.position.set(0, 0.55, 0);
      fuzzyModel.scale.setScalar(0.6);
      this.fuzzy = fuzzyModel;
      ctx.scene.add(this.fuzzy);
    } else {
      const fGeo = new THREE.SphereGeometry(0.4, 14, 14);
      const fMat = glowMaterial(PALETTE.neonPink, 1.2);
      this.fuzzy = new THREE.Mesh(fGeo, fMat);
      this.fuzzy.position.set(0, 0.55, 0);
      ctx.scene.add(this.fuzzy);
      ctx.registerTeardown(fGeo);
      ctx.registerTeardown(fMat);
    }

    this.elasticBounce = new ElasticBounce({ restitution: 0.75, bounceThreshold: 0.2 });

    for (let i = 0; i < 10; i++) this.spawnObstacle(ctx);
  }

  private spawnObstacle(ctx: MinigameContext): void {
    let obs: THREE.Object3D;
    const model = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
    if (model) {
      model.scale.setScalar(0.48);
      obs = model;
    } else {
      const oGeo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
      const oMat = glowMaterial(PALETTE.neonOrange, 0.8);
      obs = new THREE.Mesh(oGeo, oMat);
      ctx.registerTeardown(oGeo);
      ctx.registerTeardown(oMat);
    }
    obs.position.set(-7 + rnd() * 14, 0.6, -7 + rnd() * 14);
    obs.userData.phase = rnd() * Math.PI * 2;
    ctx.scene.add(obs);
    this.obstacles.push(obs);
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

    if (this.fuzzy) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
      const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
      const ax = ((right ? 1 : 0) - (left ? 1 : 0)) * 22;
      const az = ((down ? 1 : 0) - (up ? 1 : 0)) * 22;
      this.vx += ax * dt;
      this.vz += az * dt;
      this.vx *= Math.pow(0.001, dt); // strong damping
      this.vz *= Math.pow(0.001, dt);
      this.fuzzy.position.x += this.vx * dt;
      this.fuzzy.position.z += this.vz * dt;

      // wall bounce via ElasticBounce feature
      const bounce = (v: number, normal: number) => {
        const vel = { x: normal !== 0 ? v : 0, y: 0, z: normal === 0 ? v : 0 };
        const n = { x: normal, y: 0, z: 0 };
        if (normal === 0) n.z = 1; // not used
        const r = this.elasticBounce?.bounce(vel as any, { x: normal, y: 0, z: normal === 0 ? 0 : 0 } as any);
        if (r && typeof (r as any).x === 'number') return normal !== 0 ? (r as any).x : v;
        return -v * 0.7;
      };
      if (this.fuzzy.position.x < -7) { this.fuzzy.position.x = -7; this.vx = Math.abs(this.vx) * 0.75; }
      if (this.fuzzy.position.x > 7) { this.fuzzy.position.x = 7; this.vx = -Math.abs(this.vx) * 0.75; }
      if (this.fuzzy.position.z < -7) { this.fuzzy.position.z = -7; this.vz = Math.abs(this.vz) * 0.75; }
      if (this.fuzzy.position.z > 7) { this.fuzzy.position.z = 7; this.vz = -Math.abs(this.vz) * 0.75; }

      this.fuzzy.position.y = 0.55 + bob(this.time, 4, 0.1);
      this.fuzzy.rotation.y += dt * 2.5;
    }

    if (this.fuzzy) {
      const fbox = new THREE.Box3().setFromObject(this.fuzzy).expandByScalar(-0.05);
      for (let i = this.obstacles.length - 1; i >= 0; i--) {
        const o = this.obstacles[i];
        const phase = (o.userData.phase as number | undefined) ?? 0;
        o.position.y = 0.6 + Math.sin(this.time * 2 + phase) * 0.12;
        o.rotation.y += dt * 0.9;
        if (fbox.intersectsBox(new THREE.Box3().setFromObject(o))) {
          this.score++;
          const { meshes, geo } = spawnBurst(ctx.scene, o.position.x, o.position.y, o.position.z, PALETTE.neonOrange, 8);
          this.burstEntries.push({ meshes, geo });
          // elastic deflection away from obstacle
          const dx = this.fuzzy.position.x - o.position.x;
          const dz = this.fuzzy.position.z - o.position.z;
          const len = Math.max(0.001, Math.hypot(dx, dz));
          const nx = dx / len, nz = dz / len;
          const res = this.elasticBounce?.bounce({ x: this.vx, y: 0, z: this.vz } as any, { x: nx, y: 0, z: nz } as any) as any;
          if (res && typeof res.x === 'number') { this.vx = res.x + nx * 2; this.vz = res.z + nz * 2; }
          else { this.vx = nx * 5; this.vz = nz * 5; }
          o.position.set(-7 + rnd() * 14, 0.6, -7 + rnd() * 14);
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
    if (this.fuzzy) { ctx.scene?.remove(this.fuzzy); this.fuzzy = null; }
    for (const o of this.obstacles) ctx.scene?.remove(o);
    for (const e of this.env) ctx.scene?.remove(e);
    for (const e of this.burstEntries) this.disposeBurstEntry(ctx.scene, e);
    this.obstacles = [];
    this.env = [];
    this.burstEntries = [];
    this.scene = null;
  }
}
