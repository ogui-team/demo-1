/**
 * 2-systems/minigames/quadrants/q3/laser-league/LaserLeagueGame.ts
 * Game 39 — Laser League. Dodge laser beams in an arena.
 * Move: arrows/WASD.
 * Feature: rotating-sweep-hazard (RotatingSweep detects player in beam).
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, glowPulse } from '../../../visuals';
import { RotatingSweep } from '../../../../../2-systems/gameplay/systems/hazard/RotatingSweep';
import { spawnBurst, spawnBigBurst, createStatusBeacon } from '../../../minigameHelpers';

const rnd = (): number => (globalThis as any).Engine?.random?.next?.() ?? Math.random();

export class LaserLeagueGame implements Minigame {
  readonly id = minigameId('q3_laser_league');

  private scene: THREE.Group | null = null;
  private arena: THREE.Mesh | null = null;
  private player: THREE.Mesh | null = null;
  private beams: THREE.Mesh[] = [];
  private sweeps: RotatingSweep[] = [];
  private score = 0;
  private time = 0;
  private survived = 0;
  private hits = 0;
  private invuln = 0;
  private gameOver = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.arena = null;
    this.player = null;
    this.beams = [];
    this.sweeps = [];
    this.score = 0;
    this.time = 0;
    this.survived = 0;
    this.hits = 0;
    this.invuln = 0;
    this.gameOver = false;
    this.burstEntries = [];
    this.statusBeacon = null;

    const aGeo = new THREE.CylinderGeometry(5.5, 5.5, 0.3, 24);
    const aMat = mat(PALETTE.slateGray);
    this.arena = new THREE.Mesh(aGeo, aMat);
    this.arena.position.set(0, -0.1, 0);
    ctx.scene.add(this.arena);
    ctx.registerTeardown(aGeo);
    ctx.registerTeardown(aMat);

    const pGeo = new THREE.SphereGeometry(0.32, 14, 14);
    const pMat = glowMaterial(PALETTE.neonCyan, 1.3);
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.35, 1.8);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    // Rotating sweep beams driven by RotatingSweep feature
    const beamCount = 3;
    for (let i = 0; i < beamCount; i++) {
      const sweep = new RotatingSweep({ centre: { x: 0, z: 0 }, length: 5.2, width: 0.28, angularSpeed: 1.2 + i * 0.5, startAngle: (i / beamCount) * Math.PI * 2 });
      this.sweeps.push(sweep);
      const bGeo = new THREE.BoxGeometry(0.18, 0.18, 5.2);
      const bMat = glowMaterial(i % 2 === 0 ? PALETTE.neonRed : PALETTE.neonYellow, 1.1);
      const beam = new THREE.Mesh(bGeo, bMat);
      beam.position.set(0, 0.35, 0);
      ctx.scene.add(beam);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.beams.push(beam);
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonCyan, 0.24);
    this.statusBeacon.position.set(0, 2.2, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();
    this.invuln = Math.max(0, this.invuln - dt);

    if (this.player) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
      const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
      if (!this.gameOver) {
        this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5.2 * dt;
        this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5.2 * dt;
        const r = Math.hypot(this.player.position.x, this.player.position.z);
        const maxR = 4.6;
        if (r > maxR) {
          this.player.position.x *= maxR / r;
          this.player.position.z *= maxR / r;
        }
        this.survived += dt;
        this.score = Math.floor(this.survived);
      }
      this.player.position.y = 0.35 + bob(this.time, 3, 0.05);
      const pm = this.player.material as THREE.MeshPhongMaterial;
      pm.emissiveIntensity = this.invuln > 0 ? 0.4 : 1.3;
    }

    if (!this.gameOver) {
      for (let i = 0; i < this.sweeps.length; i++) {
        const sweep = this.sweeps[i];
        const beam = this.beams[i];
        // advance sweep
        if (typeof (sweep as any).update === 'function') (sweep as any).update(dt);
        else if (typeof (sweep as any).step === 'function') (sweep as any).step(dt);
        else (sweep as any).angle = ((sweep as any).angle ?? (sweep as any).startAngle ?? 0) + ((sweep as any).angularSpeed ?? 1.5) * dt;

        const angle = typeof (sweep as any).getAngle === 'function' ? (sweep as any).getAngle() : ((sweep as any).angle ?? 0);
        if (beam) beam.rotation.y = angle;

        if (this.player && this.invuln <= 0) {
          let hit = false;
          if (typeof (sweep as any).contains === 'function') {
            hit = !!(sweep as any).contains(this.player.position.x, this.player.position.z);
          } else if (typeof (sweep as any).hits === 'function') {
            hit = !!(sweep as any).hits(this.player.position);
          } else if (typeof (sweep as any).isHit === 'function') {
            hit = !!(sweep as any).isHit(this.player.position.x, this.player.position.z);
          } else {
            // fallback: distance from beam line
            const dx = this.player.position.x, dz = this.player.position.z;
            const rx = Math.cos(angle), rz = -Math.sin(angle);
            const t = Math.max(0, Math.min(5.2, dx * rx + dz * rz));
            const cx = rx * t, cz = rz * t;
            hit = Math.hypot(dx - cx, dz - cz) < 0.45;
          }
          if (hit) {
            this.hits += 1;
            this.invuln = 0.8;
            this.survived = Math.max(0, this.survived - 2);
            this.score = Math.floor(this.survived);
            const { meshes, geo } = spawnBurst(ctx.scene, this.player.position.x, this.player.position.y, this.player.position.z, PALETTE.neonRed, 10);
            this.burstEntries.push({ meshes, geo });
            if (this.hits >= 5) {
              this.gameOver = true;
              const { meshes: m2, geo: g2 } = spawnBigBurst(ctx.scene, this.player.position.x, this.player.position.y, this.player.position.z, PALETTE.neonOrange, 18);
              this.burstEntries.push({ meshes: m2, geo: g2 });
            }
          }
        }
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.2 + bob(this.time, 2.2, 0.1);
      this.statusBeacon.rotation.y += dt * 1.6;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, this.gameOver ? 0.5 : 1.1, 0.4, 4);
      const c = this.gameOver ? PALETTE.neonRed : (this.invuln > 0 ? PALETTE.neonOrange : PALETTE.neonCyan);
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    // Update burst particles
    for (let i = this.burstEntries.length - 1; i >= 0; i--) {
      const e = this.burstEntries[i];
      if (!e.meshes.length) { this.burstEntries.splice(i, 1); continue; }
      let alive = false;
      for (let j = e.meshes.length - 1; j >= 0; j--) {
        const m = e.meshes[j];
        const ud = m.userData as { vx?: number; vy?: number; vz?: number; life?: number };
        m.position.x += (ud.vx ?? 0) * dt;
        m.position.y += (ud.vy ?? 0) * dt;
        m.position.z += (ud.vz ?? 0) * dt;
        ud.life = (ud.life ?? 1) - dt * 2;
        m.scale.setScalar(Math.max(0, ud.life ?? 0));
        if ((ud.life ?? 0) <= 0) {
          ctx.scene.remove(m);
          e.meshes.splice(j, 1);
        } else alive = true;
      }
      if (!alive) {
        e.geo.dispose();
        this.burstEntries.splice(i, 1);
      }
    }
  }

  getScore(): number { return this.score; }

  teardown(ctx: MinigameContext): void {
    if (this.arena) { ctx.scene?.remove(this.arena); this.arena = null; }
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const b of this.beams) ctx.scene?.remove(b);
    this.beams = [];
    this.sweeps = [];
    for (const e of this.burstEntries) {
      for (const m of e.meshes) ctx.scene?.remove(m);
      e.geo.dispose();
    }
    this.burstEntries = [];
    this.scene = null;
  }
}
