import * as Engine from '../../../0-foundation/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { EntityHandle, Vector3 } from '@engine/1-kernel/core/public-api';
import type { SpawnSystem } from './SpawnSystem';
import type { DummyEnemyVariantId } from './DummyEnemySystem';
import { HordeController, type HordeConfig, type ZombieDefinition } from './HordeController';

interface HordeSystemConfig {
  spawnSystem: SpawnSystem;
}

interface HordeDeathPosition {
  position: Vector3;
  expiresAt: number;
}

interface HordeEnemyProfile {
  enemyType: 'default' | 'flyingMask';
  variantId: DummyEnemyVariantId;
}

interface HordeArcadeEntry {
  rank: number;
  playerId: string;
  name: string;
  kills: number;
  points: number;
}

interface HordeState {
  active: boolean;
  started: boolean;
  isVictory: boolean;
  waveIndex: number;
  nextWaveTimer: number;
  kills: number;
  points: number;
  streak: number;
  maxStreak: number;
  lastAward: number;
}

const WAVE_DELAY_MIN = 2.0;
const WAVE_DELAY_MAX = 3.0;
const MAX_WAVES = 10;
const BASE_ENEMIES = 3;
const ENEMIES_PER_WAVE = 2;

export class HordeSystem {
  private readonly spawnSystem: SpawnSystem;
  private readonly activeEnemies = new Set<EntityHandle>();
  private readonly handleToPoolIndex = new Map<EntityHandle, number>();
  private readonly subscriptions: Array<() => void> = [];
  private readonly recentDeathPositions: HordeDeathPosition[] = [];
  private readonly state: HordeState = {
    active: false,
    started: false,
    isVictory: false,
    waveIndex: 0,
    nextWaveTimer: 0,
    kills: 0,
    points: 0,
    streak: 0,
    maxStreak: 0,
    lastAward: 0,
  };
  private controllerGameplayActive = false;
  private controllerGameMode: string | null = null;
  private readonly hordeController: HordeController;
  private consecutiveSpawnFailureCount = 0;

  constructor(config: HordeSystemConfig) {
    this.spawnSystem = config.spawnSystem;
    this.hordeController = new HordeController();
    this.hordeController.init(this.createHordeConfig());

    this.subscriptions.push(gameBus.on('hordeStartRequested', this.onHordeStartRequested));
    this.subscriptions.push(gameBus.on('DUMMY_DIED', this.onDummyDied));
  }

  private createHordeConfig(): HordeConfig {
    return {
      maxZombies: 48,
      initialSeed: 0x4a1f6c23,
      firstWaveDelay: 1.4,
      waveDelay: 2.5,
      maxWaves: MAX_WAVES,
      spawnOrigin: { x: 0, y: 1, z: 0 },
      spawnRadius: 3.5,
      attackRange: 1.1,
      collisionRadius: 0.55,
      standardDefinition: {
        type: 'standard',
        maxHp: 64,
        speed: 2.4,
        damage: 12,
        scoreReward: 110,
        assetId: 'enemy_decay_husk',
      },
      tropicalDefinition: {
        type: 'tropical',
        maxHp: 82,
        speed: 3.1,
        damage: 16,
        scoreReward: 180,
        assetId: 'enemy_ghostly_horde',
      },
      tropicalSpawnRatio: 0.14,
      preloadAssetIds: ['enemy_ghostly_horde'],
      onSpawn: this.handleSpawnRequest,
    };
  }

  private handleSpawnRequest = ({ definition, position, poolIndex }: { definition: ZombieDefinition; position: Vector3; poolIndex: number; }): boolean => {
    // 1. Identify variant and template type dynamically based on definition
    let variantId: DummyEnemyVariantId = 'decay-husk';
    let enemyType: 'default' | 'flyingMask' = 'default';

    const typeStr = String(definition.type).toLowerCase();
    const assetIdStr = definition.assetId ? String(definition.assetId).toLowerCase() : '';

    const isTropical = typeStr === 'tropical' || assetIdStr.includes('ghost') || assetIdStr.includes('tropical') || assetIdStr.includes('canopy');
    const isRanged = typeStr === 'ranged' || typeStr === 'flying' || typeStr === 'flyingmask' || assetIdStr.includes('mask') || assetIdStr.includes('rot');

    if (isTropical) {
      variantId = 'canopy-stalker';
      enemyType = 'default';
    } else if (isRanged) {
      variantId = 'rot-mask';
      enemyType = 'flyingMask';
    } else {
      variantId = 'decay-husk';
      enemyType = 'default';
    }

    // 2. Only spawn a visual prefab for custom tropical enemies
    let prefabEntity: any = null;
    let spawnSource: string | undefined = undefined;

    if (isTropical && typeof definition.assetId === 'string' && definition.assetId.length > 0) {
      try {
        prefabEntity = this.spawnSystem.spawnPrefab(definition.assetId, { position });
        // Set spawnSource to 'prefab' so the SpawnSystem knows a custom visual prefab is being bound
        spawnSource = 'prefab';
      } catch (err) {
        console.warn('[HordeSystem] Failed to spawn visual prefab for assetId=', definition.assetId, err);
      }
    }

    // 3. Spawn the physical kernel enemy
    const handle = this.spawnSystem.spawnEnemy({
      position,
      enemyType,
      variantId,
      spawnSource, // 'prefab' is passed only if a custom visual prefab was successfully spawned
    });

    if (handle === null) {
      return false;
    }

    this.activeEnemies.add(handle);
    this.handleToPoolIndex.set(handle, poolIndex);

    // 4. Emit the sync event to bind the custom visual prefab (only for tropical)
    if (prefabEntity && prefabEntity.id) {
      gameBus.emit('HORDE_PREFAB_SPAWNED', {
        handle,
        entityId: prefabEntity.id,
        poolIndex,
        assetId: definition.assetId,
      });
    }

    return true;
  };

  dispose(): void {
    this.hordeController.teardown();
    for (const unsubscribe of this.subscriptions) {
      unsubscribe();
    }
    this.subscriptions.length = 0;
  }

  getCapabilities() {
    return {
      usesEventBus: true,
      exposesDebug: true,
      deterministic: false,
      usesNetworkFacade: false,
    };
  }

  update(dt: number): void {
    this.cleanupRecentDeathPositions();
    this.syncControllerState();
    this.hordeController.update(dt);
    if (!this.state.active || !this.state.started) return;

    if (this.state.waveIndex === 0) {
      this.beginNextWave();
      return;
    }

    if (this.activeEnemies.size === 0) {
      this.state.nextWaveTimer -= dt;
      if (this.state.nextWaveTimer <= 0) {
        this.beginNextWave();
      }
    }
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      active: this.state.active,
      started: this.state.started,
      mode: this.controllerGameMode,
      gameplayActive: this.controllerGameplayActive,
      wave: this.state.waveIndex,
      kills: this.state.kills,
      points: this.state.points,
      streak: this.state.streak,
      enemiesRemaining: this.activeEnemies.size,
      nextWaveTimer: Number(this.state.nextWaveTimer.toFixed(2)),
      hordeController: this.hordeController.getDiagnostics(),
    };
  }

  getEncounterState(): {
    active: boolean;
    started: boolean;
    wave: number;
    kills: number;
    enemiesRemaining: number;
    nextWaveTimer: number;
    status: 'idle' | 'waiting' | 'active' | 'victory';
  } {
    return {
      active: this.state.active,
      started: this.state.started,
      wave: this.state.waveIndex,
      kills: this.state.kills,
      enemiesRemaining: this.activeEnemies.size,
      nextWaveTimer: this.state.nextWaveTimer,
      status: this.state.isVictory
        ? 'victory'
        : this.state.active
        ? this.state.started
          ? 'active'
          : 'waiting'
        : 'idle',
    };
  }

  restartFromWaveOne(): boolean {
    this.syncControllerState();
    if (!this.isControllerHordeActive()) {
      return false;
    }

    gameBus.emit('hordeClearEnemiesRequested', {});
    this.stopHorde();
    this.prepareHorde();
    this.state.started = true;
    this.emitWaveState('initiated');
    this.beginNextWave();
    return true;
  }

  private onHordeStartRequested = (): void => {
    this.syncControllerState();
    if (!this.isControllerHordeActive() || !this.state.active || this.state.started || this.state.isVictory) return;

    this.state.started = true;
    gameBus.emit('HORDE_STARTED', {
      wave: this.state.waveIndex,
      kills: this.state.kills,
      timestamp: Engine.time.now(),
    });
    this.emitWaveState('initiated');
    this.beginNextWave();
  };

  private onDummyDied = (payload: { handle: EntityHandle; position: Vector3 }): void => {
    this.syncControllerState();
    if (!this.isControllerHordeActive() || !this.state.active || !this.state.started || this.state.isVictory) return;

    if (!this.activeEnemies.delete(payload.handle)) {
      return;
    }

    const poolIndex = this.handleToPoolIndex.get(payload.handle);
    if (poolIndex !== undefined) {
      this.hordeController.releaseZombie(poolIndex);
      this.handleToPoolIndex.delete(payload.handle);
    }

    this.recordDeathPosition(payload.position);
    this.state.kills += 1;
    const killAward = this.computeKillAward();
    this.state.points += killAward;
    this.state.lastAward = killAward;
    this.state.streak += 1;
    this.state.maxStreak = Math.max(this.state.maxStreak, this.state.streak);

    const liveCount = this.activeEnemies.size;
    this.emitWaveState('active', {
      enemyCount: liveCount,
      pointsAwarded: killAward,
    });

    if (liveCount === 0) {
      this.state.streak = 0;
      if (this.state.waveIndex >= MAX_WAVES) {
        this.declareVictory();
      } else {
        this.scheduleNextWave();
      }
    }
  };

  private prepareHorde(): void {
    this.activeEnemies.clear();
    this.handleToPoolIndex.clear();
    this.recentDeathPositions.length = 0;
    this.state.waveIndex = 0;
    this.state.nextWaveTimer = 0;
    this.state.kills = 0;
    this.state.points = 0;
    this.state.streak = 0;
    this.state.maxStreak = 0;
    this.state.lastAward = 0;
    this.state.active = true;
    this.state.started = false;
    this.state.isVictory = false;
    this.consecutiveSpawnFailureCount = 0;
    this.hordeController.init(this.createHordeConfig());
    this.emitWaveState('waiting_to_start');
  }

  private recordDeathPosition(position: Vector3): void {
    this.recentDeathPositions.push({ position, expiresAt: Engine.time.now() + 3.0 });
  }

  private cleanupRecentDeathPositions(): void {
    const now = Engine.time.now();
    let writeIndex = 0;
    for (let readIndex = 0; readIndex < this.recentDeathPositions.length; readIndex += 1) {
      const entry = this.recentDeathPositions[readIndex];
      if (entry.expiresAt > now) {
        this.recentDeathPositions[writeIndex] = entry;
        writeIndex += 1;
      }
    }
    this.recentDeathPositions.length = writeIndex;
  }

  private stopHorde(): void {
    const endedEncounter = this.state.active || this.state.started || this.state.isVictory;
    const victoryState = this.state.isVictory;

    this.state.active = false;
    this.state.started = false;
    this.activeEnemies.clear();
    this.handleToPoolIndex.clear();
    this.state.nextWaveTimer = 0;
    this.hordeController.teardown();

    if (!victoryState) {
      this.emitWaveState('stopped');
    }

    if (endedEncounter) {
      gameBus.emit('ENCOUNTER_FINISHED', {
        encounterType: 'horde',
        status: victoryState ? 'victory' : 'stopped',
        wave: this.state.waveIndex,
        kills: this.state.kills,
        timestamp: Engine.time.now(),
      });
    }
  }

  private declareVictory(): void {
    this.state.isVictory = true;
    this.state.active = false;
    this.activeEnemies.clear();
    this.handleToPoolIndex.clear();
    this.state.nextWaveTimer = 0;
    this.emitWaveState('victory', { enemyCount: 0 });
    gameBus.emit('ENCOUNTER_FINISHED', {
      encounterType: 'horde',
      status: 'victory',
      wave: this.state.waveIndex,
      kills: this.state.kills,
      timestamp: Engine.time.now(),
    });
    gameBus.emit('gameModeEnded', { modeName: 'horde', winnerId: null, reason: 'victory' });
  }

  private scheduleNextWave(): void {
    this.state.nextWaveTimer = this.hordeController.scheduleNextWave();
    this.emitWaveState('waiting', { nextWaveIn: Number(this.state.nextWaveTimer.toFixed(2)) });
  }

  private beginNextWave(): void {
    const nextWave = this.state.waveIndex + 1;
    if (nextWave > MAX_WAVES) {
      this.declareVictory();
      return;
    }

    this.state.waveIndex = nextWave;
    this.hordeController.startWave(this.state.waveIndex);

    if (this.activeEnemies.size === 0) {
      this.state.waveIndex = Math.max(0, this.state.waveIndex - 1);
      this.state.nextWaveTimer = this.hordeController.scheduleNextWave();
      this.consecutiveSpawnFailureCount += 1;
      console.warn('[HordeSystem] Wave spawn produced zero enemies; pausing wave progression until spawns recover.', {
        nextWave,
        retryIn: Number(this.state.nextWaveTimer.toFixed(2)),
        consecutiveSpawnFailureCount: this.consecutiveSpawnFailureCount,
      });
      this.emitWaveState('waiting', {
        enemyCount: 0,
        nextWaveIn: Number(this.state.nextWaveTimer.toFixed(2)),
      });
      return;
    }

    this.consecutiveSpawnFailureCount = 0;
    this.state.nextWaveTimer = this.hordeController.getNextWaveTimer();
    this.emitWaveState('active', { enemyCount: this.activeEnemies.size });
  }

  private computeKillAward(): number {
    const base = 100;
    const waveBonus = Math.max(0, (this.state.waveIndex - 1) * 20);
    const streakTier = Math.min(5, Math.floor(this.state.streak / 5));
    const streakBonus = streakTier * 25;
    return base + waveBonus + streakBonus;
  }

  private emitWaveState(
    status: 'waiting_to_start' | 'waiting' | 'active' | 'stopped' | 'initiated' | 'victory',
    extras: Record<string, unknown> = {},
  ): void {
    gameBus.emit('hordeWaveState', {
      wave: this.state.waveIndex,
      status,
      kills: this.state.kills,
      points: this.state.points,
      streak: this.state.streak,
      maxStreak: this.state.maxStreak,
      lastAward: this.state.lastAward,
      ...extras,
    });
    this.publishArcadeScore(status);
  }

  private publishArcadeScore(status: 'waiting_to_start' | 'waiting' | 'active' | 'stopped' | 'initiated' | 'victory'): void {
    const stateManager = Engine.getStateManagerInstance();
    if (!stateManager?.set) {
      return;
    }

    const players = (stateManager.getRaw?.('game.players') as Array<Record<string, unknown>> | null) ?? [];
    const localPlayerId = this.resolveLocalPlayerId(stateManager);
    const leaderboard = this.buildArcadeLeaderboard(players, localPlayerId);

    stateManager.set('horde.arcade', {
      wave: this.state.waveIndex,
      kills: this.state.kills,
      points: this.state.points,
      streak: this.state.streak,
      maxStreak: this.state.maxStreak,
      lastAward: this.state.lastAward,
      status,
      finished: status === 'victory' || status === 'stopped',
      leaderboard,
      updatedAt: Engine.time.now(),
    });
  }

  private resolveLocalPlayerId(stateManager: ReturnType<typeof Engine.getStateManagerInstance>): string | null {
    const runtimePlayerId = Engine.getRuntimePlayerId?.();
    if (typeof runtimePlayerId === 'string' && runtimePlayerId.length > 0) {
      return runtimePlayerId;
    }
    const fallbackPlayerId = stateManager?.getRaw?.('network.localPlayerId');
    return typeof fallbackPlayerId === 'string' && fallbackPlayerId.length > 0 ? fallbackPlayerId : null;
  }

  private buildArcadeLeaderboard(
    players: Array<Record<string, unknown>>,
    localPlayerId: string | null,
  ): HordeArcadeEntry[] {
    const entries: HordeArcadeEntry[] = [];
    const seen = new Set<string>();

    for (const player of players) {
      const playerId = typeof player.id === 'string' ? player.id : null;
      if (!playerId) {
        continue;
      }
      seen.add(playerId);
      const kills = typeof player.kills === 'number' ? player.kills : 0;
      entries.push({
        rank: 0,
        playerId,
        name: this.resolvePlayerName(player),
        kills,
        points: playerId === localPlayerId ? this.state.points : kills * 100,
      });
    }

    if (localPlayerId && !seen.has(localPlayerId)) {
      entries.push({
        rank: 0,
        playerId: localPlayerId,
        name: 'YOU',
        kills: this.state.kills,
        points: this.state.points,
      });
    }

    if (entries.length === 0) {
      entries.push({
        rank: 0,
        playerId: 'local',
        name: 'YOU',
        kills: this.state.kills,
        points: this.state.points,
      });
    }

    entries.sort((left, right) => {
      if (right.points !== left.points) {
        return right.points - left.points;
      }
      if (right.kills !== left.kills) {
        return right.kills - left.kills;
      }
      return left.name.localeCompare(right.name);
    });

    return entries.map((entry, index) => ({ ...entry, rank: index + 1 }));
  }

  private resolvePlayerName(player: Record<string, unknown>): string {
    const value = typeof player.name === 'string' ? player.name.trim() : '';
    if (value.length > 0) {
      return value;
    }
    const fallback = typeof player.id === 'string' ? player.id : 'PLAYER';
    return fallback.slice(0, 14).toUpperCase();
  }

  private getEnemyProfileForWave(waveIndex: number, index: number): HordeEnemyProfile {
    if (waveIndex === 1) {
      return { enemyType: 'default', variantId: 'decay-husk' };
    }

    const waveStrength = Math.min(1, waveIndex / MAX_WAVES);
    const useRanged = (index % 4) === 0 && waveIndex >= 2;
    const useFastMelee = (index % 3) === 0 && waveIndex >= 3;

    if (useRanged) {
      return { enemyType: 'flyingMask', variantId: 'rot-mask' };
    }

    if (useFastMelee) {
      return { enemyType: 'default', variantId: 'canopy-stalker' };
    }

    if (waveIndex >= 5 && index % 5 === 0) {
      return { enemyType: 'default', variantId: 'canopy-stalker' };
    }

    if (waveIndex >= 8 && (index % 7 === 0 || waveIndex % 2 === 0)) {
      return { enemyType: 'flyingMask', variantId: 'rot-mask' };
    }

    return { enemyType: 'default', variantId: 'decay-husk' };
  }

  private getWaveOrigin(): { x: number; y: number; z: number } {
    const localPlayer = Engine.getEntityManager()?.getEntities().find((entity) => entity.hasComponent('localPlayer'));
    const preferredPosition = localPlayer ? localPlayer.getPosition() : { x: 0, y: 1, z: 0 };
    return this.spawnSystem.findSpawnPosition({ tag: 'player', clearance: 2, preferredPosition });
  }

  private syncControllerState(): void {
    const stateManager = Engine.getStateManagerInstance();
    const gameplayActive = stateManager?.getRaw('gameplay.active') === true;
    const rawMode = stateManager?.getRaw('game.mode');
    const gameMode = typeof rawMode === 'string' && rawMode.length > 0 ? rawMode : null;
    const wasHordeActive = this.isControllerHordeActive();

    this.controllerGameplayActive = gameplayActive;
    this.controllerGameMode = gameMode;

    const isHordeActive = this.isControllerHordeActive();
    if (isHordeActive && !wasHordeActive) {
      this.prepareHorde();
    } else if (!isHordeActive && wasHordeActive) {
      this.stopHorde();
    }
  }

  private isControllerHordeActive(): boolean {
    return this.controllerGameplayActive && this.controllerGameMode === 'horde';
  }
}