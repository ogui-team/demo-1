/**
 * 2-systems/minigames/quadrants/q3/evil-empire/EvilEmpireGame.ts
 * Game 34 — Evil Empire. Destroy enemy ships before they reach you.
 * Move: arrows/WASD. Fire: Space/pointer.
 * Feature: turret-emplacement-aim (TurretAim aims turret at nearest threat).
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, bob } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { TurretAim } from '../../../../../2-systems/gameplay/systems/combat/TurretAim';

const rnd = (): number => (globalThis as any).Engine?.random?.next?.() ?? Math.random();

export class EvilEmpireGame implements Minigame {
  readonly id = minigameId('q3_evil_empire');

  private scene: THREE.Group | null = null;
  private base: THREE.Object3D | null = null;
  private ships: THREE.Object3D[] = [];
  private shots: THREE.Mesh[] = [];
  private shotTimer = 0;
  private score = 0;
  private lives = 3;
  private time = 0;
  private gameOver = false;
  private prevFire = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private turretAim: TurretAim | null = null;
  private env: THREE.Object3D[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.score = 0;
    this.lives = 3;
    this.time = 0;
    this.shotTimer = 0;
    this.gameOver = false;
    this.prevFire = false;
    this.burstEntries = [];
    this.ships = [];
    this.shots = [];
    this.env = [];
    this.base = null;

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

    const baseModel = createBestAvailableInstance('model_player_avatar');
    if (baseModel) {
      baseModel.position.set(0, 0.4, 7);
      baseModel.scale.setScalar(1.1);
      this.base = baseModel;
      ctx.scene.add(this.base);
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
    for (let i = 0; i < 7; i++) this.spawnShip(ctx, -8 - i * 1.8);
  }

  private spawnShip(ctx: MinigameContext, z: number): void {
    let ship: THREE.Object3D;
    const model = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
    if (model) {
      model.scale.setScalar(0.48);
      ship = model;
    } else {
      const sGeo = new THREE.IcosahedronGeometry(0.4, 1);
      const sMat = glowMaterial(PALETTE.neonOrange, 0.9);
      ship = new THREE.Mesh(sGeo, sMat);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }
    ship.position.set(-8 + rnd() * 16, 0.6, z);
    ship.userData.speed = 1.6 + rnd() * 0.8;
    ctx.scene.add(ship);
    this.ships.push(ship);
  }

  private disposeBurstEntry(scene: THREE.Group | null, e: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }): void {
    scene?.remove(...e.meshes);
    for (const m of e.meshes) {
      if (Array.isArray(m.material)) m.material.forEach((mm) => mm.dispose());
      else (m.material as THREE.Material)?.dispose();
    }
    e.geo.dispose();
  }

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    this.time += dt;
    const keys = input.keys;
    this.shotTimer += dt;

    const fire = keys.has('Space') || keys.has(' ') || input.pointerDown === true;
    const firePressed = fire && !this.prevFire;
    this.prevFire = fire;

    if (this.base) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      if (!this.gameOver) {
        this.base.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6.5 * dt;
        this.base.position.x = Math.min(Math.max(this.base.position.x, -9), 9);
      }
      this.base.position.y = 0.4 + bob(this.time, 2, 0.05);

      // TurretAim: rotate base to face nearest ship
      if (this.ships.length > 0 && this.turretAim) {
        let best: THREE.Object3D | null = null;
        let bestD = Infinity;
        for (const s of this.ships) {
          const d = s.position.distanceToSquared(this.base.position);
          if (d < bestD) { bestD = d; best = s; }
        }
        if (best) {
          const angle = this.turretAim.getAngle(this.base.position, best.position);
          if (typeof angle === 'number' && Number.isFinite(angle)) this.base.rotation.y = angle;
          else this.base.lookAt(best.position.x, this.base.position.y, best.position.z);
        }
      }
    }

    if (!this.gameOver && firePressed && this.shotTimer > 0.22 && this.base) {
      this.shotTimer = 0;
      const sGeo = new THREE.SphereGeometry(0.1, 6, 6);
      const sMat = glowMaterial(PALETTE.neonYellow, 1.2);
      const shot = new THREE.Mesh(sGeo, sMat);
      shot.position.copy(this.base.position);
      shot.position.y += 0.15;
      // fire forward (-z)
      shot.userData.vz = -10;
      ctx.scene.add(shot);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
      this.shots.push(shot);
    }

    const waveSpeed = 1 + Math.min(1.5, this.score * 0.03);
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const shot = this.shots[i];
      shot.position.z += ((shot.userData.vz as number) ?? -10) * dt;
      if (shot.position.z < -11) {
        ctx.scene?.remove(shot);
        this.shots.splice(i, 1);
        continue;
      }
      const sbox = new THREE.Box3().setFromObject(shot);
      let hit = false;
      for (let j = this.ships.length - 1; j >= 0; j--) {
        const ship = this.ships[j];
        if (sbox.intersectsBox(new THREE.Box3().setFromObject(ship))) {
          ctx.scene?.remove(shot);
          this.shots.splice(i, 1);
          hit = true;
          this.score++;
          const { meshes, geo } = spawnBurst(ctx.scene, ship.position.x, ship.position.y, ship.position.z, PALETTE.neonOrange, 8);
          this.burstEntries.push({ meshes, geo });
          ship.position.set(-8 + rnd() * 16, 0.6, -9 - rnd() * 4);
          ship.userData.speed = 1.6 + rnd() * 0.8;
          break;
        }
      }
      if (hit) continue;
    }

    if (!this.gameOver) {
      for (const ship of this.ships) {
        ship.rotation.y += dt * 0.8;
        const sp = (ship.userData.speed as number | undefined) ?? 2;
        ship.position.z += sp * waveSpeed * dt;
        if (ship.position.z > 8.5) {
          this.lives -= 1;
          ship.position.set(-8 + rnd() * 16, 0.6, -9 - rnd() * 4);
          const { meshes, geo } = spawnBurst(ctx.scene, 0, 0.6, 8, PALETTE.neonRed, 6);
          this.burstEntries.push({ meshes, geo });
          if (this.lives <= 0) this.gameOver = true;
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
    if (this.base) { ctx.scene?.remove(this.base); this.base = null; }
    for (const s of this.shots) ctx.scene?.remove(s);
    for (const s of this.ships) ctx.scene?.remove(s);
    for (const e of this.env) ctx.scene?.remove(e);
    for (const e of this.burstEntries) this.disposeBurstEntry(ctx.scene, e);
    this.shots = [];
    this.ships = [];
    this.env = [];
    this.burstEntries = [];
    this.scene = null;
  }
}
