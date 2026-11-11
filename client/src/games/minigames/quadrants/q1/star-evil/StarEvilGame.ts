/**
 * 2-systems/minigames/quadrants/q1/star-evil/StarEvilGame.ts
 * Game 02 — Star Evil. Pilot a ship through an asteroid field. Dodge or shoot.
 * Move: arrows/WASD. Fire: Space/pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 *
 * ENGINE FEATURE: `projectile-lifetime-pool` (wave 1) — shots come out of an
 * engine `ObjectPool` that owns their scene membership and retires them on a
 * lifetime cull. One geometry, one material, built once; no `new Mesh` per
 * frame and no per-shot teardown registration.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { ObjectPool } from '@engine/1-kernel/core/ObjectPool';

export class StarEvilGame implements Minigame {
  readonly id = minigameId('q1_star_evil');

  private scene: THREE.Group | null = null;
  private ship: THREE.Object3D | null = null;
  private asteroids: THREE.Object3D[] = [];
  private shots: ObjectPool<THREE.Mesh> | null = null;
  private shotTimer = 0;
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // ── Environment: asteroids as rocks around the field ──
    for (let i = 0; i < 12; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 0.5, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
        rock.scale.setScalar(0.4 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
        this.asteroids.push(rock);
      } else {
        const aGeo = new THREE.IcosahedronGeometry(0.5, 1);
        const aMat = mat(PALETTE.slateGray);
        const rock = new THREE.Mesh(aGeo, aMat);
        rock.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 0.5, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
        ctx.scene.add(rock);
        ctx.registerTeardown(aGeo);
        ctx.registerTeardown(aMat);
        this.asteroids.push(rock);
      }
    }

    // ── Ship: player avatar model ──
    const shipModel = createBestAvailableInstance('model_player_avatar');
    if (shipModel) {
      shipModel.position.set(0, 0.5, 0);
      shipModel.rotation.x = -Math.PI / 2;
      this.ship = shipModel;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ship!));
    } else {
      const shipGeo = new THREE.ConeGeometry(0.4, 0.9, 4);
      const shipMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.ship = new THREE.Mesh(shipGeo, shipMat);
      this.ship.position.set(0, 0.5, 0);
      this.ship.rotation.x = -Math.PI / 2;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(shipGeo);
      ctx.registerTeardown(shipMat);
    }

    // ── Shots: one pool, built once ──
    // Geometry and material are created a single time and shared by every
    // pooled shot, and are registered for teardown once instead of once per
    // shot. The pool callbacks own scene membership, so a shot's presence in
    // the graph can never disagree with the pool's active set.
    const shotGeo = new THREE.SphereGeometry(0.1, 6, 6);
    const shotMat = glowMaterial(PALETTE.neonYellow, 1);
    ctx.registerTeardown(shotGeo);
    ctx.registerTeardown(shotMat);
    this.shots = new ObjectPool<THREE.Mesh>(
      () => new THREE.Mesh(shotGeo, shotMat),
      {
        initialSize: 6,
        onAcquire: (shot) => { ctx.scene.add(shot); },
        onRelease: (shot) => { ctx.scene.remove(shot); },
      },
    );
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ship) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.ship.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.ship.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
      this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);
      this.ship.position.y = 0.5 + bob(this.time, 3, 0.08);
      spin(this.ship, dt, 1.5);
    }

    this.shotTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.shotTimer > 0.12) {
      this.shotTimer = 0;
      if (this.ship && this.shots) {
        // Reused from the pool — onAcquire has already put it in the scene.
        const shot = this.shots.acquire();
        shot.position.copy(this.ship.position);
        shot.position.z += 1;
      }
    }

    // Lifetime cull + hit test. Collected first: releasing inside the pool's
    // own active-iteration would mutate the set it is walking.
    const spent: THREE.Mesh[] = [];
    this.shots?.forEachActive((shot) => {
      shot.position.z += 8 * dt;
      if (shot.position.z > 10) {
        spent.push(shot);
        return;
      }
      const shotBox = new THREE.Box3().setFromObject(shot);
      for (let j = this.asteroids.length - 1; j >= 0; j--) {
        const rock = this.asteroids[j];
        if (shotBox.intersectsBox(new THREE.Box3().setFromObject(rock))) {
          rock.position.set(-10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20, 0.5, -10 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 20);
          this.score++;
          // Hit feedback: particle burst
          const { meshes, geo } = spawnBurst(
            ctx.scene,
            rock.position.x,
            rock.position.y,
            rock.position.z,
            PALETTE.slateGray,
            6,
          );
          this.burstEntries.push({ meshes, geo });
          spent.push(shot);
          break;
        }
      }
    });
    for (const shot of spent) this.shots?.release(shot);

    for (const rock of this.asteroids) {
      rock.rotation.y += dt;
      rock.position.x += Math.sin(this.time + rock.position.x) * dt;
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    // The pool owns scene membership: releasing takes each active shot out.
    this.shots?.releaseAll();
    this.shots = null;
    for (const a of this.asteroids) ctx.scene?.remove(a);
    this.asteroids = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
