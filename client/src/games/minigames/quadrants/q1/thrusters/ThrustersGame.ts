/**
 * 2-systems/minigames/quadrants/q1/thrusters/ThrustersGame.ts
 * Game 12 — Thrusters. Navigate your ship through rings.
 * Move: arrows/WASD. Boost: Space/pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 *
 * ENGINE FEATURE: `camera-trauma-shake` (wave 1) — every ring pass feeds the
 * engine's `TraumaShake` a full-magnitude impact. The game only reports the
 * hit; the trauma curve, its decay, the Perlin sampling and the camera-channel
 * write all live in the module.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { TraumaShake } from '@engine/2-systems/gameplay/systems/feel/TraumaShake';

/**
 * Impact magnitude reported for a ring pass — the top of `TraumaShake`'s
 * documented 0..1 contract, i.e. "a singular full hit" rather than chip damage.
 */
const RING_PASS_IMPACT = 1;

export class ThrustersGame implements Minigame {
  readonly id = minigameId('q1_thrusters');

  private scene: THREE.Group | null = null;
  private ship: THREE.Object3D | null = null;
  private rings: THREE.Mesh[] = [];
  private passed = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private shake: TraumaShake | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    // Impact shake. Gains are scaled up from the module's first-person
    // defaults on purpose: the stage frames this game from 21-52 units out,
    // where 1.8 cm and 0.1 degrees are below a pixel. Same model, same curve,
    // same decay — only the amplitude is chosen for this viewing distance.
    this.shake = new TraumaShake({
      maxPositionOffset: 0.5,
      maxRollRadians: (3 * Math.PI) / 180,
      // One ring pass is a singular event, not a stream of chip damage:
      // magnitude 1 at this per-impact gain lands a single pass at trauma 0.7
      // (squared by the model to ~half gain), and passes within the decay
      // window climb to the cap.
      magnitudeToTrauma: 0.7,
    });

    // ── Environment: trees around the course ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Ship: player avatar model ──
    const shipModel = createBestAvailableInstance('model_player_avatar');
    if (shipModel) {
      shipModel.position.set(0, 1, 0);
      shipModel.rotation.x = -Math.PI / 2;
      this.ship = shipModel;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ship!));
    } else {
      const sGeo = new THREE.ConeGeometry(0.3, 0.8, 4);
      const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.ship = new THREE.Mesh(sGeo, sMat);
      this.ship.position.set(0, 1, 0);
      this.ship.rotation.x = -Math.PI / 2;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }

    // ── Rings ──
    for (let i = 0; i < 6; i++) {
      const rGeo = new THREE.TorusGeometry(0.8, 0.1, 8, 16);
      const rMat = glowMaterial(PALETTE.neonYellow, 1);
      const ring = new THREE.Mesh(rGeo, rMat);
      ring.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 1 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2, -6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12);
      ctx.scene.add(ring);
      ctx.registerTeardown(rGeo);
      ctx.registerTeardown(rMat);
      this.rings.push(ring);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ship) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      const spd = (keys.has('Space') || input?.pointerDown === true) ? 10 : 5;
      this.ship.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * spd * dt;
      this.ship.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * spd * dt;
      this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
      this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);
      this.ship.position.y = 1 + bob(this.time, 3, 0.1);
      spin(this.ship, dt, 2);
    }

    const sbox = new THREE.Box3().setFromObject(this.ship!);
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      spin(r, dt, 1);
      if (sbox.intersectsBox(new THREE.Box3().setFromObject(r))) {
        this.scene?.remove(r);
        this.rings.splice(i, 1);
        this.passed++;
        // The pass IS the impact: the module gates, accumulates, decays and
        // writes the camera channel — this line only reports the magnitude.
        this.shake?.onImpactMagnitude(RING_PASS_IMPACT);
        // Hit feedback: particle burst at ring
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          r.position.x,
          r.position.y,
          r.position.z,
          PALETTE.neonYellow,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const rGeo = new THREE.TorusGeometry(0.8, 0.1, 8, 16);
        const rMat = glowMaterial(PALETTE.neonYellow, 1);
        const nr = new THREE.Mesh(rGeo, rMat);
        nr.position.set(-6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 1 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 2, -6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12);
        ctx.scene.add(nr);
        ctx.registerTeardown(rGeo);
        ctx.registerTeardown(rMat);
        this.rings.push(nr);
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
    // Advance the shake every tick, hit or not: the decay and the channel
    // release when trauma reaches zero live in the module's update.
    this.shake?.update(dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.passed;
  }
  teardown(ctx: MinigameContext): void {
    // Releases the camera channels before anything else can read a camera
    // pose the shake is still written into.
    this.shake?.destroy();
    this.shake = null;
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    for (const r of this.rings) ctx.scene?.remove(r);
    this.rings = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
