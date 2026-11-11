/**
 * 2-systems/minigames/quadrants/q2/sharks/SharksGame.ts
 * Game 15 — Sharks. Dodge the oncoming sharks. Move: arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, glowMaterial, bob, spin } from '../../../visuals';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { RunState } from '../../../../../2-systems/gameplay/systems/state/RunState';

const SHARK_COUNT = 6;
const PLAYER_HIT_RADIUS = 0.6;
const SHARK_HIT_RADIUS = 0.7;
const SHARK_ENTRY_Z = 9;
const SHARK_EXIT_Z = -7;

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

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.score = 0;
    this.time = 0;
    this.gameOver = false;
    this.sharks = [];
    this.burstEntries = [];

    const playerGeometry = new THREE.CapsuleGeometry(0.3, 0.8, 4, 8);
    const playerMaterial = glowMaterial(PALETTE.neonCyan, 1.2);
    this.player = new THREE.Mesh(playerGeometry, playerMaterial);
    this.player.name = 'sharks_player';
    this.player.position.set(0, 0.5, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(playerGeometry);
    ctx.registerTeardown(playerMaterial);

    this.runState = new RunState({ initial: 'playing' });
    this.runState.addTransition({ from: 'playing', to: 'gameOver' });

    const sharkGeometry = new THREE.ConeGeometry(0.45, 1.2, 5);
    sharkGeometry.rotateX(-Math.PI / 2);
    const sharkMaterial = glowMaterial(PALETTE.neonRed, 0.8);
    ctx.registerTeardown(sharkGeometry);
    ctx.registerTeardown(sharkMaterial);

    for (let i = 0; i < SHARK_COUNT; i++) {
      const shark = new THREE.Mesh(sharkGeometry, sharkMaterial);
      shark.name = 'sharks_enemy';
      shark.position.set(this.randomLane(), 0.5, this.randomEntryZ());
      ctx.scene.add(shark);
      this.sharks.push(shark);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    if (this.gameOver || !this.player) return;
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const up = keys.has('ArrowUp') || keys.has('KeyW');
    const down = keys.has('ArrowDown') || keys.has('KeyS');
    this.player.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
    this.player.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -7), 7);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -7), 7);
    this.player.position.y = 0.5 + bob(this.time, 3, 0.1);
    spin(this.player, dt, 1);

    const speed = 4 + Math.min(this.score * 0.15, 4);
    for (const shark of this.sharks) {
      shark.position.z -= speed * dt;
      if (shark.position.z < SHARK_EXIT_Z) {
        shark.position.z = this.randomEntryZ();
        shark.position.x = this.randomLane();
        this.score++;
        const { meshes, geo } = spawnBurst(ctx.scene, shark.position.x, shark.position.y, shark.position.z, PALETTE.neonCyan, 6);
        this.burstEntries.push({ meshes, geo });
      }
      spin(shark, dt, 1.2);

      const dx = shark.position.x - this.player.position.x;
      const dz = shark.position.z - this.player.position.z;
      const hitDistance = PLAYER_HIT_RADIUS + SHARK_HIT_RADIUS;
      if (dx * dx + dz * dz < hitDistance * hitDistance) {
        this.runState?.transitionTo('gameOver');
        this.gameOver = true;
        if (shark.material instanceof THREE.MeshPhongMaterial) {
          shark.material.color.setHex(PALETTE.neonYellow);
          shark.material.emissive.setHex(PALETTE.neonYellow);
        }
        const { meshes, geo } = spawnBurst(ctx.scene, this.player.position.x, this.player.position.y, this.player.position.z, PALETTE.neonRed, 12);
        this.burstEntries.push({ meshes, geo });
      }
    }

    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.player) {
      ctx.scene.remove(this.player);
      this.player = null;
    }
    for (const shark of this.sharks) ctx.scene.remove(shark);
    this.sharks = [];
    for (const entry of this.burstEntries) ctx.scene.remove(...entry.meshes);
    this.burstEntries = [];
    this.runState = null;
    this.scene = null;
  }

  private randomLane(): number {
    return (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 14;
  }

  private randomEntryZ(): number {
    return SHARK_ENTRY_Z + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 3;
  }
}
