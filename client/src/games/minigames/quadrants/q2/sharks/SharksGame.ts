/**
 * 2-systems/minigames/quadrants/q2/sharks/SharksGame.ts
 * Game 15 — Sharks. Dodge the oncoming sharks.
 * Move: arrows/WASD.
 *
 * ENGINE FEATURE: `run-death-state` — a shark hit ends the run through RunState
 * (state machine transition), not an ad-hoc boolean alone.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, glowMaterial, bob, spin, glowPulse, mat } from '../../../visuals';
import { spawnBurst, spawnBigBurst, updateBursts, createStatusBeacon } from '../../../minigameHelpers';
import { RunState } from '../../../../../2-systems/gameplay/systems/state/RunState';

const SHARK_COUNT = 7;
const PLAYER_HIT_RADIUS = 0.6;
const SHARK_HIT_RADIUS = 0.7;
const SHARK_ENTRY_Z = 9.5;
const SHARK_EXIT_Z = -7.5;

export class SharksGame implements Minigame {
  readonly id = minigameId('q2_sharks');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private sharks: THREE.Mesh[] = [];
  private score = 0;
  private time = 0;
  private gameOver = false;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private runState: RunState | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  private rnd(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.player = null;
    this.sharks = [];
    this.score = 0;
    this.time = 0;
    this.gameOver = false;
    this.burstEntries = [];
    this.statusBeacon = null;

    const playerGeometry = new THREE.CapsuleGeometry(0.32, 0.8, 4, 8);
    const playerMaterial = glowMaterial(PALETTE.neonCyan, 1.3);
    this.player = new THREE.Mesh(playerGeometry, playerMaterial);
    this.player.name = 'sharks_player';
    this.player.position.set(0, 0.55, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(playerGeometry);
    ctx.registerTeardown(playerMaterial);

    // RunState machine is the authoritative run/life state (engine feature).
    this.runState = new RunState({ initial: 'playing' });
    this.runState.addTransition({ from: 'playing', to: 'gameOver' });

    const sharkGeometry = new THREE.ConeGeometry(0.48, 1.25, 5);
    sharkGeometry.rotateX(-Math.PI / 2);
    const sharkMaterial = glowMaterial(PALETTE.neonRed, 0.9);
    ctx.registerTeardown(sharkGeometry);
    ctx.registerTeardown(sharkMaterial);

    for (let i = 0; i < SHARK_COUNT; i++) {
      const body = new THREE.Mesh(sharkGeometry, sharkMaterial);
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.35, 0.25), mat(PALETTE.slateGray));
      fin.position.set(0, 0.25, -0.1);
      const shark = new THREE.Group();
      shark.name = 'sharks_enemy';
      shark.add(body, fin);
      shark.position.set(this.randomLane(), 0.55, this.randomEntryZ());
      ctx.scene.add(shark);
      ctx.registerTeardown(fin.geometry);
      ctx.registerTeardown(fin.material as THREE.Material);
      this.sharks.push(body); // collisions against body; group moves via parent
      (body as any).__group = shark;
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonCyan, 0.22);
    this.statusBeacon.position.set(0, 2.3, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown(this.statusBeacon.geometry as THREE.BufferGeometry);
    ctx.registerTeardown(this.statusBeacon.material as THREE.Material);
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    if (this.gameOver || !this.player) {
      if (this.statusBeacon) this.updateBeacon(dt, true);
      updateBursts(this.scene, this.burstEntries, dt);
      return;
    }
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
    const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
    const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
    const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
    this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6.2 * dt;
    this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6.2 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
    this.player.position.y = 0.55 + bob(this.time, 3, 0.1);
    spin(this.player, dt, 1.2);

    const speed = 4 + Math.min(this.score * 0.12, 5);
    for (const shark of this.sharks) {
      const group = (shark as any).__group as THREE.Group | undefined;
      const mover = group ?? shark;
      mover.position.z -= speed * dt;
      mover.rotation.z = Math.sin(this.time * 4 + mover.position.x) * 0.15;
      if (mover.position.z < SHARK_EXIT_Z) {
        mover.position.z = this.randomEntryZ();
        mover.position.x = this.randomLane();
        this.score++;
        const big = this.score % 5 === 0;
        const b = big ? spawnBigBurst(ctx.scene, mover.position.x, 0.5, mover.position.z, PALETTE.gold, 16) : spawnBurst(ctx.scene, mover.position.x, 0.5, mover.position.z, PALETTE.neonCyan, 6);
        this.burstEntries.push(b);
      }

      const dx = mover.position.x - this.player.position.x;
      const dz = mover.position.z - this.player.position.z;
      const hitDistance = PLAYER_HIT_RADIUS + SHARK_HIT_RADIUS;
      if (dx * dx + dz * dz < hitDistance * hitDistance) {
        // Engine feature: run ends through the RunState transition.
        this.runState?.transitionTo('gameOver');
        this.gameOver = true;
        if (shark.material instanceof THREE.MeshPhongMaterial) {
          shark.material.color.setHex(PALETTE.neonYellow);
          shark.material.emissive.setHex(PALETTE.neonYellow);
        }
        const b = spawnBigBurst(ctx.scene, this.player.position.x, this.player.position.y, this.player.position.z, PALETTE.neonRed, 20);
        this.burstEntries.push(b);
      }
    }

    this.updateBeacon(dt, false);
    updateBursts(this.scene, this.burstEntries, dt);
  }

  private updateBeacon(dt: number, dead: boolean): void {
    if (!this.statusBeacon) return;
    this.statusBeacon.position.y = 2.3 + bob(this.time, 2.2, 0.1);
    this.statusBeacon.rotation.y += dt * 1.4;
    const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
    if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, dead ? 0.5 : 1.0, 0.35, 4);
    const c = dead ? PALETTE.neonRed : (this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonCyan);
    sm.color?.setHex?.(c); (sm as any).emissive?.setHex?.(c);
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene.remove(this.player); this.player = null; }
    for (const shark of this.sharks) {
      const group = (shark as any).__group as THREE.Group | undefined;
      ctx.scene.remove(group ?? shark);
    }
    this.sharks = [];
    if (this.statusBeacon) { ctx.scene.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const entry of this.burstEntries) { for (const m of entry.meshes) ctx.scene.remove(m); entry.geo.dispose(); }
    this.burstEntries = [];
    this.runState = null;
    this.scene = null;
  }

  private randomLane(): number {
    return (this.rnd() - 0.5) * 14;
  }

  private randomEntryZ(): number {
    return SHARK_ENTRY_Z + this.rnd() * 3.5;
  }
}
