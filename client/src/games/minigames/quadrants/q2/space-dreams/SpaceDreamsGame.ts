/**
 * 2-systems/minigames/quadrants/q2/space-dreams/SpaceDreamsGame.ts
 * Game 20 — Space Dreams. Collect stars as you drift through space.
 * Move: arrows/WASD.
 */

import * as THREE from 'three';
import { InertialDrift } from '@engine/2-systems/gameplay/systems/physics/InertialDrift';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, bob, spin } from '../../../visuals';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';

const STAR_COUNT = 12;
const ASTEROID_COUNT = 8;
const STAR_RADIUS = 6.5;
const ASTEROID_RADIUS = 9;

function makeShip(ctx: MinigameContext): THREE.Group {
  const ship = new THREE.Group();
  ship.name = 'space_dreams_ship';

  const cyan = glowMaterial(PALETTE.neonCyan, 1.4);
  const blue = glowMaterial(0x397dff, 1.2);
  const white = glowMaterial(0xe4f7ff, 0.8);

  const hull = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.35, 6), cyan);
  hull.name = 'space_dreams_ship_hull';
  hull.rotation.x = -Math.PI / 2;
  ship.add(hull);
  ctx.registerTeardown(hull.geometry);

  const wings = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.12, 0.58), blue);
  wings.name = 'space_dreams_ship_wings';
  wings.position.set(0, -0.02, 0.22);
  ship.add(wings);
  ctx.registerTeardown(wings.geometry);

  const cockpit = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), white);
  cockpit.name = 'space_dreams_ship_cockpit';
  cockpit.scale.set(0.8, 0.65, 1.3);
  cockpit.position.set(0, 0.08, -0.15);
  ship.add(cockpit);
  ctx.registerTeardown(cockpit.geometry);

  ctx.registerTeardown(cyan);
  ctx.registerTeardown(blue);
  ctx.registerTeardown(white);
  ship.position.set(0, 1.1, 0);
  return ship;
}

export class SpaceDreamsGame implements Minigame {
  readonly id = minigameId('q2_space_dreams');

  private scene: THREE.Group | null = null;
  private ship: THREE.Group | null = null;
  private stars: THREE.Group[] = [];
  private asteroids: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private readonly drift = new InertialDrift({ acceleration: 18, damping: 1.4, maxSpeed: 8 });
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private starGeometry: THREE.OctahedronGeometry | null = null;
  private starMaterial: THREE.Material | null = null;
  private ringGeometry: THREE.TorusGeometry | null = null;
  private ringMaterial: THREE.Material | null = null;
  private asteroidGeometry: THREE.IcosahedronGeometry | null = null;
  private asteroidMaterial: THREE.Material | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.score = 0;
    this.time = 0;
    this.drift.reset();
    this.burstEntries = [];
    this.stars = [];
    this.asteroids = [];

    this.ship = makeShip(ctx);
    this.drift.setPosition({ x: this.ship.position.x, y: 0, z: this.ship.position.z });
    ctx.scene.add(this.ship);

    this.starGeometry = new THREE.OctahedronGeometry(0.58, 0);
    this.starMaterial = glowMaterial(PALETTE.neonYellow, 1.5);
    this.ringGeometry = new THREE.TorusGeometry(0.76, 0.045, 6, 20);
    this.ringMaterial = glowMaterial(PALETTE.neonOrange, 0.9);
    this.asteroidGeometry = new THREE.IcosahedronGeometry(0.55, 0);
    this.asteroidMaterial = glowMaterial(PALETTE.neonPurple, 1.8);

    ctx.registerTeardown(this.starGeometry);
    ctx.registerTeardown(this.starMaterial);
    ctx.registerTeardown(this.ringGeometry);
    ctx.registerTeardown(this.ringMaterial);
    ctx.registerTeardown(this.asteroidGeometry);
    ctx.registerTeardown(this.asteroidMaterial);

    for (let i = 0; i < STAR_COUNT; i++) {
      const angle = (i / STAR_COUNT) * Math.PI * 2;
      const radius = STAR_RADIUS + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 1.2;
      const star = this.createStar();
      star.position.set(
        Math.cos(angle) * radius,
        1.15 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 1.1,
        Math.sin(angle) * radius,
      );
      ctx.scene.add(star);
      this.stars.push(star);
    }

    for (let i = 0; i < ASTEROID_COUNT; i++) {
      const angle = (i / ASTEROID_COUNT) * Math.PI * 2 + Math.PI / 8;
      const asteroid = new THREE.Mesh(this.asteroidGeometry, this.asteroidMaterial);
      asteroid.name = 'space_dreams_asteroid';
      asteroid.position.set(
        Math.cos(angle) * ASTEROID_RADIUS,
        0.75 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 1.4,
        Math.sin(angle) * ASTEROID_RADIUS,
      );
      asteroid.scale.set(
        0.75 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.35,
        0.65 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.35,
        0.75 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.35,
      );
      ctx.scene.add(asteroid);
      this.asteroids.push(asteroid);
    }
  }

  tick(ctx: MinigameContext, dt: number, input: MinigameInput): void {
    this.time += dt;
    const keys = input.keys;

    if (this.ship) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      let ax = Number(right) - Number(left);
      let az = Number(down) - Number(up);
      const inputLength = Math.hypot(ax, az);
      if (inputLength > 1) {
        ax /= inputLength;
        az /= inputLength;
      }
      this.drift.applyInput(ax, az, dt);
      this.drift.step(dt);

      const position = this.drift.getPosition();
      const velocity = this.drift.getVelocity();
      const boundedX = Math.min(Math.max(position.x, -8), 8);
      const boundedZ = Math.min(Math.max(position.z, -8), 8);
      if (boundedX !== position.x) velocity.x = 0;
      if (boundedZ !== position.z) velocity.z = 0;
      this.drift.setPosition({ ...position, x: boundedX, z: boundedZ });
      this.drift.setVelocity(velocity);
      this.ship.position.x = boundedX;
      this.ship.position.z = boundedZ;
      this.ship.position.y = 1.1 + bob(this.time, 3, 0.12);
      this.ship.rotation.z = (Number(right) - Number(left)) * -0.2;
    }

    for (const asteroid of this.asteroids) {
      spin(asteroid, dt, 0.25);
    }

    if (this.ship) {
      const shipBounds = new THREE.Box3().setFromObject(this.ship);
      for (let i = this.stars.length - 1; i >= 0; i--) {
        const star = this.stars[i];
        spin(star, dt, 1.5);
        star.position.y = 1.15 + Math.sin(this.time + i) * 0.18;
        if (!shipBounds.intersectsBox(new THREE.Box3().setFromObject(star))) continue;

        this.scene?.remove(star);
        this.stars.splice(i, 1);
        this.score++;
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          star.position.x,
          star.position.y,
          star.position.z,
          PALETTE.neonYellow,
          8,
        );
        this.burstEntries.push({ meshes, geo });
        for (const mesh of meshes) {
          if (Array.isArray(mesh.material)) {
            for (const material of mesh.material) ctx.registerTeardown(material);
          } else {
            ctx.registerTeardown(mesh.material);
          }
        }
        ctx.registerTeardown(geo);
        this.spawnStar(ctx);
      }
    }

    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.ship) {
      ctx.scene.remove(this.ship);
      this.ship = null;
    }
    for (const star of this.stars) ctx.scene.remove(star);
    this.stars = [];
    for (const asteroid of this.asteroids) ctx.scene.remove(asteroid);
    this.asteroids = [];
    for (const entry of this.burstEntries) ctx.scene.remove(...entry.meshes);
    this.burstEntries = [];
    this.starGeometry = null;
    this.starMaterial = null;
    this.ringGeometry = null;
    this.ringMaterial = null;
    this.asteroidGeometry = null;
    this.asteroidMaterial = null;
    this.scene = null;
  }

  private spawnStar(ctx: MinigameContext): void {
    const star = this.createStar();
    const angle = ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * Math.PI * 2;
    const radius = 4 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * (STAR_RADIUS + 1);
    star.position.set(
      Math.cos(angle) * radius,
      1.15 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 1.1,
      Math.sin(angle) * radius,
    );
    ctx.scene.add(star);
    this.stars.push(star);
  }

  private createStar(): THREE.Group {
    if (!this.starGeometry || !this.starMaterial || !this.ringGeometry || !this.ringMaterial) {
      throw new Error('[SpaceDreamsGame] Cannot spawn a star before setup.');
    }
    const star = new THREE.Group();
    star.name = 'space_dreams_star';

    const crystal = new THREE.Mesh(this.starGeometry, this.starMaterial);
    crystal.name = 'space_dreams_star_crystal';
    star.add(crystal);

    const ring = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
    ring.name = 'space_dreams_star_ring';
    ring.rotation.x = Math.PI / 2;
    star.add(ring);
    return star;
  }
}
