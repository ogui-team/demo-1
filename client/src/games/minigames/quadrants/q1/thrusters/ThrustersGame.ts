/**
 * 2-systems/minigames/quadrants/q1/thrusters/ThrustersGame.ts
 * Game 12 — Thrusters. Navigate your ship through rings.
 * Move: arrows/WASD. Boost: Space/pointer.
 *
 * ENGINE FEATURE: `camera-trauma-shake` (wave 1) — every ring pass feeds the
 * engine's `TraumaShake` a full-magnitude impact. The game only reports the hit;
 * trauma curve, decay, Perlin sampling and camera-channel write live in the module.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, bob, spin, glowPulse } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import { TraumaShake } from '@engine/2-systems/gameplay/systems/feel/TraumaShake';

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
  private statusBeacon: THREE.Mesh | null = null;

  private rnd(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.ship = null;
    this.rings = [];
    this.passed = 0;
    this.time = 0;
    this.burstEntries = [];
    this.statusBeacon = null;

    // Impact shake: scaled for minigame camera distance, same engine module/decay.
    this.shake = new TraumaShake({
      maxPositionOffset: 0.5,
      maxRollRadians: (3 * Math.PI) / 180,
      magnitudeToTrauma: 0.7,
    });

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

    const shipModel = createBestAvailableInstance('model_player_avatar');
    if (shipModel) {
      shipModel.position.set(0, 1, 0);
      shipModel.rotation.x = -Math.PI / 2;
      this.ship = shipModel;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(() => ctx.scene?.remove(this.ship!));
    } else {
      const sGeo = new THREE.ConeGeometry(0.35, 0.9, 6);
      const sMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.ship = new THREE.Mesh(sGeo, sMat);
      this.ship.position.set(0, 1, 0);
      this.ship.rotation.x = -Math.PI / 2;
      ctx.scene.add(this.ship);
      ctx.registerTeardown(sGeo);
      ctx.registerTeardown(sMat);
    }

    for (let i = 0; i < 6; i++) this.spawnRing(ctx);

    this.statusBeacon = createStatusBeacon(PALETTE.neonYellow, 0.22);
    this.statusBeacon.position.set(0, 2.8, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown(this.statusBeacon.geometry as THREE.BufferGeometry);
    ctx.registerTeardown(this.statusBeacon.material as THREE.Material);
  }

  private spawnRing(ctx: MinigameContext): void {
    const rGeo = new THREE.TorusGeometry(0.85, 0.1, 8, 18);
    const rMat = glowMaterial(PALETTE.neonYellow, 1.1);
    const ring = new THREE.Mesh(rGeo, rMat);
    ring.position.set(-7 + this.rnd() * 14, 0.8 + this.rnd() * 2.2, -7 + this.rnd() * 14);
    ring.rotation.y = this.rnd() * Math.PI;
    ctx.scene.add(ring);
    ctx.registerTeardown(rGeo);
    ctx.registerTeardown(rMat);
    this.rings.push(ring);
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.ship) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
      const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
      const boosting = keys.has('Space') || keys.has(' ') || input?.pointerDown === true;
      const spd = boosting ? 10 : 5.2;
      this.ship.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * spd * dt;
      this.ship.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * spd * dt;
      this.ship.position.x = Math.min(Math.max(this.ship.position.x, -9), 9);
      this.ship.position.z = Math.min(Math.max(this.ship.position.z, -9), 9);
      this.ship.position.y = 1 + bob(this.time, 3, boosting ? 0.16 : 0.1);
      spin(this.ship, dt, boosting ? 3.2 : 2);
    }

    if (this.ship) {
      const sbox = new THREE.Box3().setFromObject(this.ship);
      for (let i = this.rings.length - 1; i >= 0; i--) {
        const r = this.rings[i];
        spin(r, dt, 1.2);
        r.position.y += Math.sin(this.time * 2 + i) * 0.002;
        const pulse = 1 + Math.sin(this.time * 4 + i) * 0.06;
        r.scale.setScalar(pulse);
        if (sbox.intersectsBox(new THREE.Box3().setFromObject(r))) {
          const hit = r.position.clone();
          this.scene?.remove(r);
          this.rings.splice(i, 1);
          this.passed++;
          // Engine feature: report impact; TraumaShake owns curve/decay/camera write.
          this.shake?.onImpactMagnitude(RING_PASS_IMPACT);
          const big = this.passed % 5 === 0;
          const b = big ? spawnBigBurst(ctx.scene, hit.x, hit.y, hit.z, PALETTE.gold, 18) : spawnBurst(ctx.scene, hit.x, hit.y, hit.z, PALETTE.neonYellow, 10);
          this.burstEntries.push(b);
          this.spawnRing(ctx);
        }
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.8 + bob(this.time, 2.1, 0.1);
      this.statusBeacon.rotation.y += dt * 1.8;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.45, 4);
      const c = this.passed > 0 && this.passed % 5 === 0 ? PALETTE.gold : PALETTE.neonCyan;
      sm.color?.setHex?.(c); (sm as any).emissive?.setHex?.(c);
    }

    updateBursts(this.scene, this.burstEntries, dt);
    this.shake?.update(dt);
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.passed;
  }

  teardown(ctx: MinigameContext): void {
    this.shake?.destroy();
    this.shake = null;
    if (this.ship) { ctx.scene?.remove(this.ship); this.ship = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const r of this.rings) ctx.scene?.remove(r);
    this.rings = [];
    for (const e of this.burstEntries) { for (const m of e.meshes) ctx.scene?.remove(m); e.geo.dispose(); }
    this.burstEntries = [];
    this.scene = null;
  }
}
