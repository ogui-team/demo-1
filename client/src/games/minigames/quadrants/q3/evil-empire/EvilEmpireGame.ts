/**
 * 2-systems/minigames/quadrants/q3/evil-empire/EvilEmpireGame.ts
 * Game 34 — Evil Empire. Destroy enemy ships before they reach you.
 * Move: arrows/WASD. Fire: Space/pointer.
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
import { TurretAim } from '../../../../../2-systems/gameplay/systems/combat/TurretAim';

export class EvilEmpireGame implements Minigame {
  readonly id = minigameId('q3_evil_empire');

  private scene: THREE.Group | null = null;
  private base: THREE.Object3D | null = null;
  private ships: THREE.Object3D[] = [];
  private shots: THREE.Mesh[] = [];
  private shotTimer = 0;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private turretAim: TurretAim | null = null;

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

    // ── Base: player avatar model ──
    const baseModel = createBestAvailableInstance('model_player_avatar');
    if (baseModel) {
      baseModel.position.set(0, 0.4, 7);
      baseModel.scale.setScalar(1.2);
      this.base = baseModel;
      ctx.scene.add(this.base);
      ctx.registerTeardown(() => ctx.scene?.remove(this.base!));
    } else {
      const bGeo = new THREE.CylinderGeometry(0.6, 0.6, 0.4, 8);
      const bMat = glowMaterial(PALETTE.neonRed, 1.2);
      this.base = new THREE.Mesh(bGeo, bMat);
      this.base.position.set(0, 0.4, 7);
      ctx.scene.add(this.base);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
    }

    this.turretAim = new TurretAim();

    // ── Ships: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const ship = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (ship) {
        ship.position.set(-8 + Engine.random.next() * 16, 0.6, -8);
        ship.scale.setScalar(0.5);
        ctx.scene.add(ship);
        ctx.registerTeardown(() => ctx.scene?.remove(ship));
        this.ships.push(ship);
      } else {
        const sGeo = new THREE.IcosahedronGeometry(0.4, 1);
        const sMat = mat(PALETTE.neonOrange);
        const ship = new THREE.Mesh(sGeo, sMat);
        ship.position.set(-8 + Engine.random.next() * 16, 0.6, -8);
        ctx.scene.add(ship);
        ctx.registerTeardown(sGeo);
        ctx.registerTeardown(sMat);
        this.ships.push(ship);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.base) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      this.base.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.base.position.x = Math.min(Math.max(this.base.position.x, -9), 9);
      this.base.position.y = 0.4 + bob(this.time, 2, 0.05);
      spin(this.base, dt, 1);
    }

    this.shotTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.shotTimer > 0.2 && this.base) {
      this.shotTimer = 0;
      const sGeo = new THREE.SphereGeometry(0.1, 6, 6);
      const sMat = glowMaterial(PALETTE.neonYellow, 1);
      const shot = new THREE.Mesh(sGeo, sMat);
      shot.position.copy(this.base.position);
      shot.position.z -= 1;
      ctx.scene.add(shot);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.shots.push(shot);
    }

    for (let i = this.shots.length - 1; i >= 0; i--) {
      const shot = this.shots[i];
      shot.position.z -= 8 * dt;
      if (shot.position.z < -10) {
        ctx.scene?.remove(shot);
        this.shots.splice(i, 1);
        continue;
      }
      const sbox = new THREE.Box3().setFromObject(shot);
      for (let j = this.ships.length - 1; j >= 0; j--) {
        const ship = this.ships[j];
        if (sbox.intersectsBox(new THREE.Box3().setFromObject(ship))) {
          ctx.scene?.remove(shot);
          this.shots.splice(i, 1);
          ship.position.set(-8 + Engine.random.next() * 16, 0.6, -8);
          this.score++;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            ship.position.x,
            ship.position.y,
            ship.position.z,
            PALETTE.neonOrange,
            8,
          );
          this.burstEntries.push({ meshes, geo });
          break;
        }
      }
    }

    for (const ship of this.ships) {
      spin(ship, dt, 1);
      ship.position.z += 2 * dt;
      if (ship.position.z > 10) ship.position.z = -8;
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.base) { ctx.scene?.remove(this.base); this.base = null; }
    for (const s of this.shots) ctx.scene?.remove(s);
    this.shots = [];
    for (const s of this.ships) ctx.scene?.remove(s);
    this.ships = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
