/**
 * 2-systems/minigames/quadrants/q1/operation-full-moon/OperationFullMoonGame.ts
 * Game 10 — Operation Full-Moon. Land your module on glowing pads.
 * Move: arrows/WASD. Thrust: Space/pointer.
 *
 * ENGINE FEATURE: `gravity-thrust-integration` — lander gravity and thrust are
 * stepped through the shared PhysicsSystem body integration each tick (not a
 * private vy += constant), so the module's motion is engine-driven.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import { PhysicsSystem } from '@engine/2-systems/gameplay/systems/physics/PhysicsSystem';

export class OperationFullMoonGame implements Minigame {
  readonly id = minigameId('q1_operation_full_moon');

  private physics: PhysicsSystem | null = null;
  /**
   * The position map the physics step reads and writes.
   *
   * PhysicsSystem is entity-map driven: `update(positions, dt)` copies each
   * body's pose FROM this map, integrates, and returns the new poses. Player
   * intent therefore has to be applied here — a write to `body.position` is
   * overwritten by the next sync before it can move anything.
   */
  private landerPositions = new Map<string, { x: number; y: number; z: number }>();
  private scene: THREE.Group | null = null;
  private module: THREE.Object3D | null = null;
  private pads: THREE.Object3D[] = [];
  private landedPads = new Set<THREE.Object3D>();
  private landed = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private statusBeacon: THREE.Mesh | null = null;

  private rnd(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.pads = [];
    this.landedPads = new Set();
    this.landed = 0;
    this.time = 0;
    this.burstEntries = [];
    this.statusBeacon = null;

    // Shared physics step owns gravity/thrust integration for the lander body.
    //
    // The lander is VELOCITY-driven: this game writes the thrust impulse and the
    // landing clamp, and PhysicsSystem integrates them. That requires the legacy
    // integrator, which runs synchronously inside `update()`. Under the Rapier
    // backend the kernel owns the step: it overwrites `body.velocity` from its own
    // world every frame, so a `setVelocity` thrust would be silently discarded —
    // and a second physics world that becomes ready mid-session is a second clock
    // this minigame cannot observe. `switchBackend` is the supported way to pin
    // the integrator. Note `switchBackend` is declared above `addBody` on purpose
    // here: the body is created into the chosen backend, not migrated into it.
    this.physics = new PhysicsSystem();
    this.physics.switchBackend('legacy');
    this.physics.setGravityY(-8);
    this.physics.addBody('lander', { shape: 'sphere', radius: 0.45, layer: 'player' });
    // PhysicsSystem is entity-map driven; the map is both the input pose (player
    // intent) and the output pose (integrated step) for the lander.
    this.landerPositions = new Map([['lander', { x: 0, y: 4, z: 0 }]]);

    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + this.rnd() * 4;
      const tree = i % 2 === 0 ? createBestAvailableInstance('model_tree_pine') : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(Math.cos(angle) * radius, 0.2, Math.sin(angle) * radius);
        tree.scale.setScalar(0.6 + this.rnd() * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((this.rnd() - 0.5) * 28, 0.2, (this.rnd() - 0.5) * 28);
        rock.scale.setScalar(0.5 + this.rnd() * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    const moduleModel = createBestAvailableInstance('model_player_avatar');
    if (moduleModel) {
      moduleModel.position.set(0, 4, 0);
      moduleModel.scale.setScalar(0.8);
      this.module = moduleModel;
      ctx.scene.add(this.module);
      ctx.registerTeardown(() => ctx.scene?.remove(this.module!));
    } else {
      const mGeo = new THREE.CylinderGeometry(0.45, 0.55, 0.9, 8);
      const mMat = glowMaterial(PALETTE.silver, 0.8);
      this.module = new THREE.Mesh(mGeo, mMat);
      this.module.position.set(0, 4, 0);
      ctx.scene.add(this.module);
      ctx.registerTeardown(mGeo);
      ctx.registerTeardown(mMat);
    }

    for (let i = 0; i < 5; i++) {
      const pad = createBestAvailableInstance('model_enemy_tiki_witchdoctor') ?? (() => {
        const pGeo = new THREE.CylinderGeometry(0.7, 0.8, 0.12, 10);
        const pMat = glowMaterial(PALETTE.neonGreen, 1);
        const mesh = new THREE.Mesh(pGeo, pMat);
        ctx.registerTeardown(pGeo);
        ctx.registerTeardown(pMat);
        return mesh;
      })();
      pad.position.set(-8 + this.rnd() * 16, 0.05, -8 + this.rnd() * 16);
      pad.scale.setScalar(0.45);
      ctx.scene.add(pad);
      ctx.registerTeardown(() => ctx.scene?.remove(pad));
      this.pads.push(pad);
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonGreen, 0.24);
    this.statusBeacon.position.set(0, 3.0, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown(this.statusBeacon.geometry as THREE.BufferGeometry);
    ctx.registerTeardown(this.statusBeacon.material as THREE.Material);
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.module && this.physics) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
      const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
      const thrusting = keys.has('Space') || keys.has(' ') || input?.pointerDown === true;

      // Lateral translation is player intent. It goes into the pose map the
      // physics step reads FROM — a write to `body.position` is overwritten by
      // that sync before the integrator ever sees it.
      const current = this.landerPositions.get('lander') ?? { x: 0, y: 4, z: 0 };
      this.landerPositions.set('lander', {
        x: Math.min(Math.max(current.x + ((right ? 1 : 0) - (left ? 1 : 0)) * 4 * dt, -9), 9),
        y: current.y,
        z: Math.min(Math.max(current.z + ((down ? 1 : 0) - (up ? 1 : 0)) * 4 * dt, -9), 9),
      });
      if (thrusting) {
        const v = this.physics.getVelocity('lander');
        this.physics.setVelocity('lander', { x: v.x, y: Math.min(v.y + 14 * dt, 6), z: v.z });
      }

      this.landerPositions = this.physics.update(this.landerPositions, dt);
      const stepped = this.landerPositions.get('lander');
      if (stepped) {
        if (stepped.y < 0.6) {
          // Impact velocity has to be read BEFORE the clamp zeroes it.
          const impactVy = Math.abs(this.physics.getVelocity('lander').y);
          // Written back into the map (not just the body) — the map is the pose
          // `update()` syncs from on the next frame, so a body-only clamp would
          // be undone one tick later.
          stepped.y = 0.6;
          this.physics.setVelocity('lander', { x: 0, y: 0, z: 0 });
          for (const pad of this.pads) {
            if (!this.landedPads.has(pad) && this.module.position.distanceTo(pad.position) < 1.3) {
              const soft = impactVy < 4.5;
              const big = soft && (this.landed + 1) % 3 === 0;
              const b = big
                ? spawnBigBurst(ctx.scene, pad.position.x, 0.2, pad.position.z, PALETTE.gold, 18)
                : spawnBurst(ctx.scene, pad.position.x, 0.2, pad.position.z, soft ? PALETTE.neonGreen : PALETTE.neonYellow, soft ? 12 : 6);
              this.burstEntries.push(b);
              this.landedPads.add(pad);
              this.landed++;
              pad.traverse((child) => {
                if (child instanceof THREE.Mesh) {
                  const m = child.material as THREE.MeshLambertMaterial & { emissive?: THREE.Color; emissiveIntensity?: number };
                  m.color?.setHex?.(PALETTE.neonCyan);
                  if (m.emissive) { m.emissive.setHex(PALETTE.neonCyan); if ('emissiveIntensity' in m) (m as any).emissiveIntensity = 1.6; }
                }
              });
            }
          }
        }
        this.module.position.set(stepped.x, stepped.y, stepped.z);
      }
      spin(this.module, dt, 0.4 + (thrusting ? 0.6 : 0));
    }

    for (let i = 0; i < this.pads.length; i++) {
      const pad = this.pads[i];
      pad.position.y = 0.05 + bob(this.time + i, 2, 0.03);
      if (!this.landedPads.has(pad)) pad.rotation.y += dt * 0.6;
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 3.0 + bob(this.time, 2.0, 0.12);
      this.statusBeacon.rotation.y += dt * 1.4;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      const done = this.landedPads.size >= this.pads.length && this.pads.length > 0;
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, done ? 1.4 : 1.0, 0.35, 4);
      const c = done ? PALETTE.gold : (this.landedPads.size > 0 ? PALETTE.neonCyan : PALETTE.neonGreen);
      sm.color?.setHex?.(c); (sm as any).emissive?.setHex?.(c);
    }

    updateBursts(this.scene, this.burstEntries, dt);
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.landed;
  }

  teardown(ctx: MinigameContext): void {
    if (this.module) { ctx.scene?.remove(this.module); this.module = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const p of this.pads) ctx.scene?.remove(p);
    this.pads = [];
    this.landedPads.clear();
    for (const e of this.burstEntries) { for (const m of e.meshes) ctx.scene?.remove(m); e.geo.dispose(); }
    this.burstEntries = [];
    this.physics = null;
    this.landerPositions = new Map();
    this.scene = null;
  }
}
