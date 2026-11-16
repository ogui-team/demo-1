/**
 * 2-systems/minigames/quadrants/q3/mash-man/MashManGame.ts
 * Game 37 — Mash Man. Mash the buttons as they light up.
 * Move cursor: arrows/WASD. Mash lit button: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin, glowPulse } from '../../../visuals';
import { TimedTarget } from '../../../../../2-systems/gameplay/systems/timing/TimedTarget';
import { spawnBurst, spawnBigBurst, createStatusBeacon } from '../../../minigameHelpers';

export class MashManGame implements Minigame {
  readonly id = minigameId('q3_mash_man');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private cursor: THREE.Mesh | null = null;
  private buttons: THREE.Mesh[] = [];
  private litIndex = -1;
  private litTimer = 0;
  private score = 0;
  private time = 0;
  private timedTarget: TimedTarget | null = null;
  private statusBeacon: THREE.Mesh | null = null;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.floor = null;
    this.cursor = null;
    this.buttons = [];
    this.litIndex = -1;
    this.litTimer = 0;
    this.score = 0;
    this.time = 0;
    this.timedTarget = null;
    this.statusBeacon = null;
    this.burstEntries = [];

    const floorGeo = new THREE.PlaneGeometry(20, 20);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const cGeo = new THREE.SphereGeometry(0.25, 8, 8);
    const cMat = mat(PALETTE.neonCyan);
    this.cursor = new THREE.Mesh(cGeo, cMat);
    this.cursor.position.set(0, 0.4, 0);
    ctx.scene.add(this.cursor);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    const positions = [
      [-2, 2], [0, 2], [2, 2], [-2, 0], [0, 0], [2, 0], [-2, -2], [0, -2], [2, -2],
    ];
    for (let i = 0; i < 9; i++) {
      const bGeo = new THREE.BoxGeometry(0.7, 0.2, 0.7);
      const bMat = mat(PALETTE.slateGray);
      const btn = new THREE.Mesh(bGeo, bMat);
      btn.position.set(positions[i][0], 0.15, positions[i][1]);
      ctx.scene.add(btn);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.buttons.push(btn);
    }

    this.timedTarget = new TimedTarget({
      targetCount: 9,
      minInterval: 0.8,
      maxInterval: 2.0,
      seed: 99,
    });

    this.statusBeacon = createStatusBeacon(PALETTE.neonPink, 0.22);
    this.statusBeacon.position.set(0, 2.0, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -2.6), 2.6);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -2.6), 2.6);
      this.cursor.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    this.timedTarget?.step(dt);
    this.litIndex = this.timedTarget?.getActiveTarget() ?? -1;
    for (let i = 0; i < this.buttons.length; i++) {
      const matB = this.buttons[i].material as THREE.MeshLambertMaterial & { emissive?: THREE.Color; emissiveIntensity?: number };
      if (i === this.litIndex) {
        matB.color?.setHex?.(PALETTE.neonGreen);
        if (matB.emissive) matB.emissive.setHex(PALETTE.neonGreen);
        if ('emissiveIntensity' in matB) (matB as any).emissiveIntensity = 1.0 + pulse(this.time, 8, 0.1, 0.5);
        this.buttons[i].scale.setScalar(1 + pulse(this.time, 8, 0, 0.08));
      } else {
        matB.color?.setHex?.(PALETTE.slateGray);
        if (matB.emissive) matB.emissive.setHex(0x000000);
        if ('emissiveIntensity' in matB) (matB as any).emissiveIntensity = 0;
        this.buttons[i].scale.setScalar(1);
      }
    }

    if (this.cursor) {
      const cbox = new THREE.Box3().setFromObject(this.cursor);
      if ((keys.has('Space') || input?.pointerDown === true) && this.litIndex >= 0) {
        const btn = this.buttons[this.litIndex];
        if (cbox.intersectsBox(new THREE.Box3().setFromObject(btn))) {
          this.score++;
          const bpos = btn.position;
          const burstFn = this.score % 5 === 0 ? spawnBigBurst : spawnBurst;
          const { meshes, geo } = burstFn(ctx.scene, bpos.x, bpos.y + 0.2, bpos.z, this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonGreen, this.score % 5 === 0 ? 16 : 8);
          this.burstEntries.push({ meshes, geo });
          // force a new target by consuming remaining time via large step in a controlled way: reset interval window
          this.timedTarget?.step(10);
          this.litIndex = this.timedTarget?.getActiveTarget() ?? -1;
        }
      }
      spin(this.cursor, dt, 2);
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.0 + bob(this.time, 2.2, 0.1);
      this.statusBeacon.rotation.y += dt * 1.5;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.35, 4);
      const c = this.litIndex >= 0 ? PALETTE.neonGreen : PALETTE.neonPink;
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    // Update burst particles
    for (let i = this.burstEntries.length - 1; i >= 0; i--) {
      const e = this.burstEntries[i];
      let alive = false;
      for (let j = e.meshes.length - 1; j >= 0; j--) {
        const m = e.meshes[j];
        const ud = m.userData as { vx?: number; vy?: number; vz?: number; life?: number };
        m.position.x += (ud.vx ?? 0) * dt;
        m.position.y += (ud.vy ?? 0) * dt;
        m.position.z += (ud.vz ?? 0) * dt;
        ud.life = (ud.life ?? 1) - dt * 2;
        m.scale.setScalar(Math.max(0, ud.life ?? 0));
        if ((ud.life ?? 0) <= 0) { ctx.scene.remove(m); e.meshes.splice(j, 1); } else alive = true;
      }
      if (!alive) { e.geo.dispose(); this.burstEntries.splice(i, 1); }
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.cursor) { ctx.scene?.remove(this.cursor); this.cursor = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const b of this.buttons) ctx.scene?.remove(b);
    this.buttons = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
  }
}
