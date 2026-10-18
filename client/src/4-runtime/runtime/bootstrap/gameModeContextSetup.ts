import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import { ClientWorldRuntimeCoordinator } from '../coordinators/ClientWorldRuntimeCoordinator';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getCameraStateAdapter } from '../../../2-systems/camera/CameraStateAdapter';
import { logEvent } from '@engine/1-kernel/core/public-api';
import { FreeplayMode, SandboxMode, RoundBasedMode, FFAMode } from '../../../2-systems/gameplay/game/GameModeSystem';
import { DeathmatchMode } from '../../../2-systems/gameplay/game/DeathmatchMode';
import { HordeGameMode } from '../../../2-systems/gameplay/game/HordeGameMode';
import { DriftBombMode } from '../../../2-systems/gameplay/modes/DriftBombMode';
import { AureliaFrontierMode } from '../../../2-systems/gameplay/modes/AureliaFrontierMode';
import { RTSGamemodeOrchestrator } from '../../../2-systems/gameplay/modes/rts/RTSGamemodeOrchestrator';
import type { IRTSGamemodeConfig } from '../../../2-systems/gameplay/modes/rts/lifecycle';

export interface GameModeContextSetupOptions {
  engineGameModes: GameModeSystem;
  gameModeManager: GameModeManager;
  worldRuntime: ClientWorldRuntimeCoordinator;
  healthSystem: HealthSystem;
  spawnSystem: SpawnSystem;
  playerModelSystem: PlayerModelSystem;
  stateManager: NonNullable<ReturnType<typeof Engine.getStateManagerInstance>>;
}

export function setupGameModeContext(options: GameModeContextSetupOptions): void {
  const {
    engineGameModes,
    gameModeManager,
    worldRuntime,
    healthSystem,
    spawnSystem,
    playerModelSystem,
    stateManager,
  } = options;

  const resolveDriftBombMarkerSpawn = (playerId: string): { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } } | null => {
    const mode = engineGameModes.getMode('drift_bomb');
    if (!(mode instanceof DriftBombMode)) {
      return null;
    }

    const team = mode.getTeam(playerId);
    if (!team) {
      return null;
    }

    const markerType = team === 'attacker'
      ? 'drift_bomb_attacker_spawn'
      : 'drift_bomb_defender_spawn';
    const markerEntities = (Engine.getEntityManager()?.getEntities() ?? []).filter((entity) => {
      const prefabData = entity.getComponent('prefab')?.data as { metadata?: { gameplay?: { markerType?: unknown } } } | undefined;
      return prefabData?.metadata?.gameplay?.markerType === markerType;
    });

    if (markerEntities.length === 0) {
      return null;
    }

    const selectedMarker = markerEntities[Math.floor(Engine.random.next() * markerEntities.length)];
    const position = selectedMarker.getPosition();
    let rotation = selectedMarker.getRotation();

    // If marker rotation is default (0,0,0) and spawn is offset from origin, face the arena center (0,0,0)
    if ((!rotation || (rotation.x === 0 && rotation.y === 0 && rotation.z === 0)) && (position.x !== 0 || position.z !== 0)) {
      const yaw = Math.atan2(position.x, position.z);
      rotation = { x: 0, y: yaw, z: 0 };
    }

    return {
      position: { x: position.x, y: position.y, z: position.z },
      rotation: { x: rotation.x, y: rotation.y, z: rotation.z },
    };
  };

  engineGameModes.setContext({
    getPlayers: () => {
      const players = new Map<string, { id: string; name: string; kills: number; deaths: number; health: number; team?: string }>();
      for (const player of gameModeManager.getPlayers()) {
        players.set(player.id, {
          id: player.id,
          name: player.name,
          kills: player.kills,
          deaths: player.deaths,
          health: player.health,
        });
      }
      const runtimeId = worldRuntime.getActiveRuntimePlayerId();
      if (runtimeId && !players.has(runtimeId)) {
        players.set(runtimeId, {
          id: runtimeId,
          name: runtimeId === worldRuntime.getLocalFreeplayPlayerId() ? 'Freeplay' : runtimeId,
          kills: 0,
          deaths: 0,
          health: healthSystem.getHp(runtimeId),
        });
      }
      return [...players.values()];
    },
    addScore: (playerId: string, delta: number) => {
      const path = `game.localScores.${playerId}`;
      const current = Number(stateManager.get(path) ?? 0);
      stateManager.set(path, current + delta);
    },
    setScore: (playerId: string, score: number) => {
      stateManager.set(`game.localScores.${playerId}`, score);
    },
    spawnPlayer: (playerId: string) => {
      const preferredDriftBombSpawn = resolveDriftBombMarkerSpawn(playerId);
      const mode = engineGameModes.getMode('drift_bomb');
      const team = mode instanceof DriftBombMode ? mode.getTeam(playerId) : null;
      const position = preferredDriftBombSpawn
        ? { ...preferredDriftBombSpawn.position }
        : spawnSystem.findSpawnPosition({ tag: 'player', clearance: 2 });
      let rotation = preferredDriftBombSpawn?.rotation ?? { x: 0, y: 0, z: 0 };
      if (rotation.y === 0 && (position.x !== 0 || position.z !== 0)) {
        const yaw = Math.atan2(position.x, position.z);
        rotation = { x: rotation.x, y: yaw, z: rotation.z };
      }
      const spawnDiagnostics = {
        playerId,
        team,
        markerPosition: preferredDriftBombSpawn?.position ?? null,
        selectedPosition: position,
        registeredSpawnPoints: spawnSystem.getDebugState().points,
      };
      logEvent('drift_bomb', 'Player spawn resolved', spawnDiagnostics);
      if (new URLSearchParams(window.location.search).get('driftBombDebug') === '1') {
        console.info(`[DriftBombSpawn] resolved player=${playerId} team=${team ?? 'none'} marker=${formatPosition(preferredDriftBombSpawn?.position ?? null)} selected=${formatPosition(position)} points=${spawnDiagnostics.registeredSpawnPoints.length}`);
      }
      if (playerId === worldRuntime.getActiveRuntimePlayerId()) {
        const loadout = engineGameModes.getSpawnLoadout(playerId);
        const maxHealth = loadout.maxHealth ?? 100;
        const maxShield = loadout.maxShield ?? 0;

        // `armor` is NOT written here, and that is deliberate.
        //
        // This used to carry its own copy of the armour derivation:
        //
        //   const armor = clampArmorFraction(loadout.armor ?? healthSystem.get(playerId)?.armor ?? 0);
        //
        // and passed it into BOTH `register` and `syncVitals` below. That was a
        // second, divergent answer to a question `ensurePlayerRuntimeState` had
        // already answered — and the two disagreed. `ensurePlayerRuntimeState`
        // falls back to the archetype sheet (`loadout.armor ?? archetype.stats.armor`);
        // this one fell back to whatever the existing HealthSystem component
        // happened to hold, then to 0.
        //
        // Worse, the clamp was the bug rather than the guard against it.
        // `armor` is a FRACTION, and `HealthSystem` already clamps it to [0, 1].
        // So a mode that declared a hit-point POOL — `armor: 15`, which is
        // exactly what `AureliaFrontierMode` used to ship — was silently turned
        // into 1.0 by that clamp, i.e. 100% damage reduction and an invulnerable
        // player. Normalising the pool here did not prevent the inversion; it
        // performed it deterministically, in one place, at every spawn.
        //
        // The class owns the damage-reduction fraction
        // (`FRONTIER_ARCHETYPES[x].vitals.armor` — 0.35 / 0.18 / 0.12). The one
        // other place that used to answer this question independently,
        // `AureliaSkillApplication`, no longer writes `armor` either — no skill
        // modifier touches damage reduction, so it had no reason to.
        //
        // A respawn deliberately does not restore armour: the split between "this
        // character's armour" and "this life's absorb pool" is what made the two
        // read as interchangeable. `syncVitals` below resets hp/shield only.

        worldRuntime.ensurePlayerRuntimeState(playerId);
        if (!healthSystem.get(playerId)) {
          healthSystem.register(playerId, {
            maxHp: maxHealth,
            revivable: true,
            maxShield,
            shield: maxShield,
            shieldRegenRate: 4,
            shieldRegenDelay: 4,
          });
        }
        healthSystem.syncVitals(playerId, {
          hp: maxHealth,
          maxHp: maxHealth,
          shield: maxShield,
          maxShield,
        });
        worldRuntime.syncGasVitalsFromHealth(playerId);
        worldRuntime.syncKernelPlayerPosition(playerId, position);
        worldRuntime.syncLocalPlayerToAuthoritativeSpawn(position, rotation);
        Engine.getPlayController()?.setViewRotation(rotation);
        worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead(false);
        const actualPosition = worldRuntime.getLocalPlayerEntity()?.getPosition() ?? null;
        const appliedDiagnostics = { ...spawnDiagnostics, actualPosition };
        logEvent('drift_bomb', 'Player spawn applied', appliedDiagnostics);
        if (new URLSearchParams(window.location.search).get('driftBombDebug') === '1') {
          console.info(`[DriftBombSpawn] applied player=${playerId} requested=${formatPosition(position)} actual=${formatPosition(actualPosition)}`);
        }
        return;
      }
      playerModelSystem.handleRespawn(playerId, position, { x: 0, y: 0, z: 0 });
    },
    broadcastEvent: (topic: string, data: unknown) => {
      logEvent('engine', `mode:${topic}`);
      stateManager.set('game.modeRuntime.lastEvent', {
        topic,
        data,
        timestamp: Engine.time.now(),
      });
    },
    endMatch: (winnerId: string | null | undefined, reason: string | null | undefined) => {
      stateManager.set('game.modeRuntime.winnerId', winnerId ?? null);
      stateManager.set('game.modeRuntime.endReason', reason ?? null);
      logEvent('engine', 'mode:match_end', { winnerId: winnerId ?? null, reason: reason ?? null });
    },
    captureSnapshot: () => ({
      runtimePlayerId: worldRuntime.getActiveRuntimePlayerId(),
      camera: Engine.getEngineCamera()
        ? {
            position: {
              x: Engine.getEngineCamera()!.position.x,
              y: Engine.getEngineCamera()!.position.y,
              z: Engine.getEngineCamera()!.position.z,
            },
            rotation: {
              x: Engine.getEngineCamera()!.rotation.x,
              y: Engine.getEngineCamera()!.rotation.y,
              z: Engine.getEngineCamera()!.rotation.z,
            },
          }
        : null,
    }),
    restoreSnapshot: (snapshot: unknown) => {
      const payload = snapshot as { runtimePlayerId?: string; camera?: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } } } | undefined;
      if (payload?.runtimePlayerId) {
        worldRuntime.ensurePlayerRuntimeState(payload.runtimePlayerId);
      }
      const cameraAdapter = getCameraStateAdapter();
      const engineController = Engine.getEngineController();
      if (payload?.camera && cameraAdapter && engineController) {
        engineController.setCameraAuthority('snapshot');
        const restored = cameraAdapter.applySnapshot({
          position: payload.camera.position,
          rotation: payload.camera.rotation,
        }, 'snapshot');
        engineController.restorePreviousCameraAuthority();
        if (!restored) {
          console.warn('[GameModeContextSetup] Snapshot camera restore was blocked by authority gating');
        }
      } else if (payload?.camera) {
        console.warn('[GameModeContextSetup] Snapshot camera restore skipped because the camera adapter or engine controller is unavailable');
      }
    },
  });

  engineGameModes.registerMode(new FreeplayMode());
  engineGameModes.registerMode(new HordeGameMode());
  engineGameModes.registerMode(new DriftBombMode());
  engineGameModes.registerMode(new DeathmatchMode());
  engineGameModes.registerMode(new AureliaFrontierMode());
  engineGameModes.registerMode(new SandboxMode());
  engineGameModes.registerMode(new RoundBasedMode());
  engineGameModes.registerMode(new FFAMode());

  const rtsConfig: IRTSGamemodeConfig = {
    modeId: 'rts',
    mapBounds: { minX: -256, maxX: 256, minZ: -256, maxZ: 256 },
    gridSize: 64,
  };

  const spatialGrid = Engine.getSpatialGridSystem();
  if (spatialGrid) {
    engineGameModes.registerMode(new RTSGamemodeOrchestrator({
      config: rtsConfig,
      spatialGrid,
      getLocalPlayerId: () => worldRuntime.getActiveRuntimePlayerId() ?? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID,
    }));
  } else {
    console.warn('[GameModeContextSetup] RTS mode skipped: SpatialGridSystem unavailable');
  }
}

function formatPosition(position: { x: number; y: number; z: number } | null): string {
  if (!position) return 'none';
  return `(${position.x.toFixed(2)},${position.y.toFixed(2)},${position.z.toFixed(2)})`;
}
