/**
 * 2-systems/minigames/quadrants/q1/star-evil/StarEvilGame.ts
 * Game 02 — Star Evil. Pilot a ship through an asteroid field. Dodge or shoot.
 * Move: arrows/WASD. Fire: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class StarEvilGame implements Minigame {
  readonly id = minigameId('q1_star_evil');

  private scene: THREE.Group | null = null;
  private ship: THREE.Mesh | null = null;
  private asteroids: THREE.Mesh[] = [];
  private shots: THREE.Mesh[] = [];
  private shotTimer = 0;
  private score = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(40, 40);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const shipGeo = new THREE.ConeGeometry(0.4, 0.9, 4);
    const shipMat = glowMaterial(PALETTE.neonCyan, 1.2);
    this.ship = new THREE.Mesh(shipGeo, shipMat);
    this.ship.position.set(0, 0.5, 0);
    this.ship.rotation.x = -Math.PI / 2;
    ctx.scene.add(this.ship);
    ctx.registerTeardown(shipGeo);
    ctx.registerTeardown(shipMat);

    for (let i = 0; i < 12; i++) {
      const aGeo = new THREE.IcosahedronGeometry(0.5, 1);
      const aMat = mat(PALETTE.slateGray);
      const rock = new THREE.Mesh(aGeo, aMat);
      rock.position.set(-10 + Math.random() * 20, 0.5, -10 + Math.random() * 20);
      ctx.scene.add(rock);
      ctx.registerTeardown(aGeo);
      ctx.registerTeardown(aMat);
      this.asteroids.push(rock);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ship) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.moveX = (right ? 1 : 0) - (left ? 1 : 0);
      this.moveZ = (down ? 1 : 0) - (up ? 1 : 0);
      this.ship.position.x += this.moveX * 6 * dt;
      this.ship.position.z += this.moveZ * 6 * dt;
      this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
      this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);
      this.ship.position.y = 0.5 + bob(this.time, 3, 0.08);
      spin(this.ship, dt, 1.5);
    }

    this.shotTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.shotTimer > 0.12) {
      this.shotTimer = 0;
      if (this.ship) {
        const sGeo = new THREE.SphereGeometry(0.1, 6, 6);
        const sMat = glowMaterial(PALETTE.neonYellow, 1);
        const shot = new THREE.Mesh(sGeo, sMat);
        shot.position.copy(this.ship.position);
        shot.position.z += 1;
        ctx.scene.add(shot);
        ctx.registerTeardown(sGeo);
        ctx.registerTeardown(sMat);
        (shot.userData as { z: number }).z = this.ship.position.z;
        this.shots.push(shot);
      }
    }

    for (let i = this.shots.length - 1; i >= 0; i--) {
      const shot = this.shots[i];
      shot.position.z += 8 * dt;
      if (shot.position.z > 10) {
        ctx.scene?.remove(shot);
        this.shots.splice(i, 1);
        continue;
      }
      const shotBox = new THREE.Box3().setFromObject(shot);
      for (let j = this.asteroids.length - 1; j >= 0; j--) {
        const rock = this.asteroids[j];
        if (shotBox.intersectsBox(new THREE.Box3().setFromObject(rock))) {
          ctx.scene?.remove(shot);
          this.shots.splice(i, 1);
          rock.position.set(-10 + Math.random() * 20, 0.5, -10 + Math.random() * 20);
          this.score++;
          break;
        }
      }
    }

    for (const rock of this.asteroids) {
      rock.rotation.y += dt;
      rock.position.x += Math.sin(this.time + rock.position.x) * dt;
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const s of this.shots) ctx.scene?.remove(s);
    this.shots = [];
    for (const a of this.asteroids) ctx.scene?.remove(a);
    this.asteroids = [];
  }
}
