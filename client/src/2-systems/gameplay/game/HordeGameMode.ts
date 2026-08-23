import {
  BaseGameMode,
  type GameModeContext,
  type SpawnLoadout,
} from './GameModeSystem';
import { gameBus } from '@engine/1-kernel/core/public-api';

export interface HordeWaveState {
  wave: number;
  status: 'waiting_to_start' | 'waiting' | 'active' | 'stopped' | 'initiated' | 'victory';
  enemyCount?: number;
  kills?: number;
  points?: number;
  streak?: number;
  maxStreak?: number;
  lastAward?: number;
  nextWaveIn?: number;
}

export class HordeGameMode extends BaseGameMode {
  readonly name = 'horde';
  readonly displayName = 'Horde Mode';

  private readonly preloadAssetIds: readonly string[] = ['enemy_ghostly_horde'];
  private readonly unsubscribers: Array<() => void> = [];
  private currentWaveState: HordeWaveState | null = null;

  getPreloadAssets(): readonly string[] {
    return this.preloadAssetIds;
  }

  getLatestWaveState(): Readonly<HordeWaveState> | null {
    return this.currentWaveState;
  }

  protected onInit(ctx: GameModeContext): void {
    ctx.broadcastEvent('match_start', { mode: this.name });

    for (const player of ctx.getPlayers()) {
      ctx.spawnPlayer(player.id);
    }

    this.bindHordeStateListeners();
    console.log('[HordeGameMode] Horde arena ready — press Z to begin.');
  }

  onEnd(ctx: GameModeContext): void {
    this.teardownHordeMode();
    super.onEnd(ctx);
  }

  onPlayerJoin(ctx: GameModeContext, playerId: string): void {
    ctx.spawnPlayer(playerId);
    console.log(`[HordeGameMode] Player "${playerId}" joined and spawned.`);
  }

  onPlayerDeath(ctx: GameModeContext, playerId: string, _killerId?: string): void {
    ctx.spawnPlayer(playerId);
    console.log(`[HordeGameMode] Player "${playerId}" respawned.`);
  }

  onTick(ctx: GameModeContext, _dt: number): void {
    const players = ctx.getPlayers();
    if (players.length > 0 && players.every((player) => player.health <= 0)) {
      ctx.endMatch(null, 'all_players_dead');
    }
  }

  onMatchEnd(ctx: GameModeContext, winnerId: string | null): void {
    this.teardownHordeMode();
    ctx.broadcastEvent('horde_match_end', { winnerId });
  }

  private bindHordeStateListeners(): void {
    this.unsubscribers.push(gameBus.on('hordeWaveState', this.onHordeWaveState));
    this.unsubscribers.push(gameBus.on('ENCOUNTER_FINISHED', this.onEncounterFinished));
    this.unsubscribers.push(gameBus.on('HORDE_STARTED', this.onHordeStarted));
  }

  private teardownHordeMode(): void {
    while (this.unsubscribers.length > 0) {
      const unsubscribe = this.unsubscribers.pop();
      if (unsubscribe) unsubscribe();
    }

    this.currentWaveState = null;
    gameBus.emit('hordeClearEnemiesRequested', {});
  }

  private onHordeWaveState = (payload: HordeWaveState): void => {
    this.currentWaveState = { ...payload };
  };

  private onEncounterFinished = (): void => {
    this.currentWaveState = null;
  };

  private onHordeStarted = (): void => {
    this.currentWaveState = null;
  };

  getSpawnLoadout(_playerId: string): SpawnLoadout {
    return {
      weapons: ['debug_fireball', 'shotgun', 'pistol'],
      startAmmo: {
        shotgun: { current: 8, reserve: 48 },
        pistol: { current: 16, reserve: 120 },
      },
      maxHealth: 100,
      maxMana: 50,
      maxShield: 0,
      conditionTags: [],
    };
  }
}