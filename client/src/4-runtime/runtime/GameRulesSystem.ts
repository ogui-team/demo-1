// File: client/src/4-runtime/runtime/GameRulesSystem.ts
//
// Lightweight world-rules listener that closes the loop the gameplay scripts
// open: `coin-pickup` emits `score`, `checkpoint` emits `checkpoint`, and a
// `hazard` (or anything) emits `player.hit`. Without a listener those events
// vanish into the bus and the scripts are just isolated props.
//
// This system OWNS the run state (score, health, last checkpoint) and turns a
// lethal hit into a respawn INTENT (`player.respawn` with the checkpoint
// position). It deliberately does not teleport the player itself: player
// position is server-authoritative, so the actual respawn is the server/respawn
// path's job — this emits the intent and exposes the state for a HUD to read.
//
// The event names (`score`, `checkpoint`, `player.hit`) are the script-facing
// contract (see ScriptLibrary `coin-pickup` / `checkpoint`), so they are read
// untyped through a narrow cast rather than widening the kernel's GameEvents.

import { gameBus } from '@engine/1-kernel/core/public-api';

export interface GameRulesVec3 {
  x: number;
  y: number;
  z: number;
}

export interface GameRulesState {
  score: number;
  health: number;
  maxHealth: number;
  lastCheckpoint: GameRulesVec3 | null;
}

export interface GameRulesOptions {
  /** Starting/max health. Defaults to 100. */
  maxHealth?: number;
  /** Fired when health reaches 0, with the last checkpoint (or null). */
  onRespawn?: (position: GameRulesVec3 | null) => void;
  /** Fired whenever the score changes. */
  onScore?: (score: number) => void;
}

export class GameRulesSystem {
  private score = 0;
  private health: number;
  private readonly maxHealth: number;
  private lastCheckpoint: GameRulesVec3 | null = null;
  private readonly disposers: Array<() => void> = [];
  private readonly onRespawn?: (position: GameRulesVec3 | null) => void;
  private readonly onScore?: (score: number) => void;

  constructor(options: GameRulesOptions = {}) {
    this.maxHealth = Math.max(1, Number(options.maxHealth ?? 100));
    this.health = this.maxHealth;
    this.onRespawn = options.onRespawn;
    this.onScore = options.onScore;

    // The script contract is untyped by design; read it through a narrow cast.
    // Call `gameBus.on` as a method (a bare `const on = gameBus.on` loses `this`).
    const on = (event: string, cb: (payload: unknown) => void): (() => void) =>
      gameBus.on(event as never, cb as never);
    this.disposers.push(
      on('score', (payload) => {
        const amount = Number((payload as { amount?: unknown } | undefined)?.amount ?? 0);
        if (Number.isFinite(amount)) this.addScore(amount);
      }),
      on('checkpoint', (payload) => {
        const position = (payload as { position?: GameRulesVec3 } | undefined)?.position ?? null;
        this.lastCheckpoint = position && typeof position.x === 'number' ? position : null;
      }),
      on('player.hit', (payload) => {
        const amount = Number((payload as { amount?: unknown } | undefined)?.amount ?? 0);
        if (Number.isFinite(amount)) this.applyDamage(amount);
      }),
    );
  }

  getState(): GameRulesState {
    return {
      score: this.score,
      health: this.health,
      maxHealth: this.maxHealth,
      lastCheckpoint: this.lastCheckpoint,
    };
  }

  addScore(amount: number): void {
    this.score += Math.max(0, amount);
    this.onScore?.(this.score);
  }

  applyDamage(amount: number): void {
    if (amount <= 0) return;
    this.health = Math.max(0, this.health - amount);
    if (this.health > 0) return;
    // Lethal: emit the respawn intent and reset health so the loop can continue.
    gameBus.emit('player.died' as never, { checkpoint: this.lastCheckpoint } as never);
    gameBus.emit('player.respawn' as never, { position: this.lastCheckpoint } as never);
    this.onRespawn?.(this.lastCheckpoint);
    this.health = this.maxHealth;
  }

  /** Restore starting state (new run / respawn from scratch). */
  reset(): void {
    this.score = 0;
    this.health = this.maxHealth;
    this.lastCheckpoint = null;
  }

  dispose(): void {
    for (const dispose of this.disposers) dispose();
    this.disposers.length = 0;
  }
}