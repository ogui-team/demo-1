/**
 * DEATHMATCH GAME MODE
 * Free-for-all kill-based match. First to the kill limit wins; time limit
 * breaks ties. Players respawn immediately on death.
 *
 * This is distinct from FFAMode in that it exposes team-free FFA semantics
 * under its own mode id (`deathmatch`) and carries a dedicated scoreboard
 * event so the UI can render a deathmatch-specific HUD.
 */

import {
  BaseGameMode,
  type GameModeContext,
  type SpawnLoadout,
} from '../game/GameModeSystem';

export class DeathmatchMode extends BaseGameMode {
  readonly name = 'deathmatch';
  readonly displayName = 'Deathmatch';

  private killLimit: number;
  private roundTimeSec: number;
  private elapsed = 0;
  private endCalled = false;

  constructor(options: { killLimit?: number; roundTimeSec?: number } = {}) {
    super();
    this.killLimit = options.killLimit ?? 25;
    this.roundTimeSec = options.roundTimeSec ?? 300;
  }

  protected onInit(ctx: GameModeContext): void {
    this.elapsed = 0;
    this.endCalled = false;
    ctx.broadcastEvent('match_start', {
      mode: this.name,
      killLimit: this.killLimit,
      timeSec: this.roundTimeSec,
    });
    ctx.broadcastEvent('deathmatch_scoreboard', {
      scores: ctx.getPlayers().map((p) => ({ playerId: p.id, kills: p.kills, deaths: p.deaths })),
    });
  }

  protected onTick(ctx: GameModeContext, _dt: number): void {
    if (this.endCalled) return;
    this.elapsed += 1 / 60; // fixed step; caller drives at 60 fps

    // Time limit
    if (this.elapsed >= this.roundTimeSec) {
      const players = ctx.getPlayers().sort((a, b) => b.kills - a.kills);
      const winner = players[0]?.id ?? null;
      this.endCalled = true;
      ctx.endMatch(winner, 'time_limit');
      return;
    }

    // Kill limit
    const leader = ctx.getPlayers().find((p) => p.kills >= this.killLimit);
    if (leader) {
      this.endCalled = true;
      ctx.endMatch(leader.id, 'kill_limit');
    }
  }

  onPlayerJoin(ctx: GameModeContext, playerId: string): void {
    ctx.spawnPlayer(playerId);
    this.broadcastScoreboard(ctx);
  }

  onPlayerDeath(ctx: GameModeContext, playerId: string, killedBy: string): void {
    if (this.endCalled) return;
    if (killedBy && killedBy !== playerId) {
      ctx.addScore(killedBy, 1);
    }
    ctx.spawnPlayer(playerId);
    this.broadcastScoreboard(ctx);
  }

  onEnd(ctx: GameModeContext): void {
    this.endCalled = true;
    this.onMatchEnd(ctx, null);
  }

  protected onMatchEnd(ctx: GameModeContext, _winnerId: string | null): void {
    ctx.broadcastEvent('match_end', {
      mode: this.name,
      reason: this.endCalled ? 'kill_limit' : 'ended',
      scores: ctx.getPlayers().map((p) => ({ playerId: p.id, kills: p.kills, deaths: p.deaths })),
    });
  }

  getSpawnLoadout(_playerId: string): SpawnLoadout {
    return {
      weapons: ['smg', 'pistol'],
      startAmmo: { smg: { current: 30, reserve: 150 }, pistol: { current: 12, reserve: 48 } },
      maxHealth: 100,
      maxMana: 50,
      maxShield: 0,
      conditionTags: [],
    };
  }

  private broadcastScoreboard(ctx: GameModeContext): void {
    ctx.broadcastEvent('deathmatch_scoreboard', {
      scores: ctx.getPlayers().map((p) => ({ playerId: p.id, kills: p.kills, deaths: p.deaths })),
    });
  }
}
