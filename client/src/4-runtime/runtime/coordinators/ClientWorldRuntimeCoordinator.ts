import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { Entity } from '../../../1-kernel/core/Entity';
import { PHYSICS_CONSTANTS } from '../../../PhysicsConstants';
import { gameBus, setInvisible, setRaycastLayers } from '@engine/1-kernel/core/public-api';
import { LocalPlayerAuthorityCoordinator } from '../../../2-systems/gameplay/game/LocalPlayerAuthorityCoordinator';
import {
  LocalPlayerBootstrapCoordinator,
  type AuthoritativeSnapshotSummary,
  type AuthoritativeSnapshotSummaryPayload,
  type LocalPlayerActualizedPayload,
} from '../../../2-systems/gameplay/game/LocalPlayerBootstrapCoordinator';
import { WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import { getGeneratedItemTexture } from '@engine/2-systems/render/ui/GeneratedItemTextures';
import { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import { createInteractableComponent } from '../../../2-systems/gameplay/systems/components/InteractableComponent';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import type { CharacterActorSystem } from '../../../2-systems/gameplay/game/CharacterActorSystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { Camera2DSystem } from '../../../2-systems/gameplay/systems/2d/Camera2DSystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { GASBridge } from '../../../2-systems/gameplay/systems/gas/GASBridge';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { AdaptiveRuntimeLayer } from '../../../2-systems/gameplay/systems/world/AdaptiveRuntimeLayer';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import type { SaveLoadManager } from '@engine/1-kernel/core/public-api';
import { createClientDebugConsoleManager } from './ClientWorldRuntimeCoordinatorDebugConsoleManager';
import {
  buildMatchLevelHelper,
  clearActiveLevelHelper,
  cleanupGeneratedMapArtifactsHelper,
  ensureDebugConsoleManager,
  getControllerGameModeHelper,
  tagGeneratedBoundsEntityHelper,
} from './ClientWorldRuntimeCoordinatorHelpers';
import {
  logSpawnDiagnostic as logSpawnDiagnosticHelper,
  warnSpawnDiagnostic as warnSpawnDiagnosticHelper,
} from './ClientWorldRuntimeCoordinatorSpawnDiagnostics';
import {
  getHalfExtentsFromRenderData as getHalfExtentsFromRenderDataHelper,
  resolveEntityMesh as resolveEntityMeshHelper,
} from './ClientWorldRuntimeCoordinatorRenderHelpers';
import {
  registerArenaSpawnPoints as registerArenaSpawnPointsHelper,
  registerScriptedSpawnPoints as registerScriptedSpawnPointsHelper,
  restoreRuntimeSnapshot as restoreRuntimeSnapshotHelper,
  isEditorEditableEntity as isEditorEditableEntityHelper,
} from './ClientWorldRuntimeCoordinatorSpawnHelpers';
import {
  createDebugActionContext,
  createPlayerRuntimeStateContext,
} from './ClientWorldRuntimeCoordinatorContextHelpers';
import {
  syncCameraToLocalPlayerEntity as syncCameraToLocalPlayerEntityHelper,
  syncPlayControllerToLocalRotation as syncPlayControllerToLocalRotationHelper,
} from './ClientWorldRuntimeCoordinatorCameraSync';
import {
  ensureLocalPlayerAudioListener as ensureClientDebugLocalPlayerAudioListener,
  equipDebugFireball as equipClientDebugFireball,
  dropDebugFireball as dropClientDebugFireball,
  runDebugBootSequence as runClientDebugBootSequence,
  spawnDebugFireballWeapon as spawnClientDebugFireballWeapon,
  type DebugActionContext,
} from './ClientWorldRuntimeCoordinatorDebugActions';
import {
  createLocalPlayerAuthorityCoordinator,
  createLocalPlayerBootstrapCoordinator,
  createClientWorldRuntimeCoordinatorRuntimeDisposers,
} from './ClientWorldRuntimeCoordinatorRuntimeInitialization';
import {
  ensurePlayerRuntimeState as ensurePlayerRuntimeStateHelper,
  syncHealthChannelsFromGAS as syncHealthChannelsFromGASHelper,
  syncGasVitalsFromHealth as syncGasVitalsFromHealthHelper,
  syncKernelHealthChannels as syncKernelHealthChannelsHelper,
  syncActiveHealthChannels as syncActiveHealthChannelsHelper,
  getHealthChannelHpSummary as getHealthChannelHpSummaryHelper,
  getHealthChannelShieldSummary as getHealthChannelShieldSummaryHelper,
  getHealthChannelGasSummary as getHealthChannelGasSummaryHelper,
  type PlayerRuntimeStateContext,
} from './ClientWorldRuntimeCoordinatorPlayerRuntime';
import {
  buildMinimalTestArena as buildMinimalTestArenaHelper,
  buildFlatTestMap as buildFlatTestMapHelper,
  buildRTSTestMap as buildRTSTestMapHelper,
  buildHordeArena as buildHordeArenaHelper,
  buildForestArena as buildForestArenaHelper,
  buildDefaultArena as buildDefaultArenaHelper,
  type LevelBuilderContext,
} from './ClientWorldRuntimeCoordinatorLevelBuilders';
import {
  hardResetRuntimeStateHelper,
  cleanupEditorTransitionRuntimeStateHelper,
  type EditorTransitionRuntimeResetContext,
} from './ClientWorldRuntimeCoordinatorRuntimeReset';
import { ensureCorridor2DTestScene as ensureCorridor2DTestSceneHelper } from './ClientWorldRuntimeCoordinatorCorridor2DScene';
import type { DummyEnemySystem } from '../../../2-systems/gameplay/systems/spawning/DummyEnemySystem';
import type { PathfindingSystem } from '../../../2-systems/gameplay/systems/ai/PathfindingSystem';
import type { VFXMaker } from '../../../2-systems/gameplay/systems/rendering/VFXMaker';
import type { MeshBindingTable } from '../../../2-systems/render/MeshBindingTable';
import { getTropicalHorrorArchetype } from '@engine/2-systems/ArchetypeDefinitions';
import { SCHEMA_PATHS } from '@engine/4-runtime/runtime/foundation/state/hydrateStateManager';
import { PlayerPossessionService } from '../PlayerPossessionService';
import { GlobalWorldLightManager } from '../GlobalWorldLightManager';
import {
  MapGeneratorCleanupService,
  type MapGeneratorCleanupLayer,
} from '../MapGeneratorCleanupService';

interface KernelBridgeAdapter {
  getPlayerHandle(playerId: string): number | null;
  setPlayerPosition?(playerId: string, position: { x: number; y: number; z: number }): boolean;
  enqueueMoveCommand?(command: {
    seq: number;
    timestamp: number;
    playerId: string | null;
    moveX: number;
    moveY: number;
    moveZ: number;
    speed: number;
  }): boolean;
  syncPlayerVitals(playerId: string, vitals: { hp?: number; maxHp?: number }): boolean;
  bindEntityMesh(entityId: string, handle: number, mesh: THREE.Mesh): void;
  getMeshBindingTable(): MeshBindingTable;
}

interface ClientWorldRuntimeCoordinatorConfig {
  stateManager: StateManager;
  engineController: { is(state: string): boolean };
  networkSyncSystem: NetworkSyncSystem;
  collisionAuthoritySystem: CollisionAuthoritySystem;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  mpClient: MultiplayerClient;
  playerModelSystem: PlayerModelSystem;
  characterActorSystem: CharacterActorSystem;
  prefabSystem: PrefabSystem;
  gameHUD: HUDSystem;
  spawnSystem: SpawnSystem;
  scriptedLevelSystem: ScriptedLevelSystem | null;
  camera2DSystem: Camera2DSystem;
  healthSystem: HealthSystem;
  weaponSystem: WeaponSystem;
  inventorySystem: InventorySystem;
  gasBridge: GASBridge;
  abilitySystem: AbilitySystem;
  adaptiveRuntime: AdaptiveRuntimeLayer;
  engineGameModes: GameModeSystem;
  gameModeManager: GameModeManager;
  saveLoadManager: SaveLoadManager | null;
  vfxMaker: VFXMaker;
  kernelBridge: KernelBridgeAdapter | null;
  dummyEnemySystem: DummyEnemySystem;
  pathfindingSystem: PathfindingSystem;
}

export class ClientWorldRuntimeCoordinator {
  static readonly LOCAL_FREEPLAY_PLAYER_ID = 'local_freeplay_player';
  private static readonly LOCAL_STAND_CAMERA_OFFSET = 
    PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT;
  private static readonly LOCAL_CROUCH_CAMERA_OFFSET = 
    1.10;

  private static findExistingLocalPlayerEntity() {
    const entities = Engine.getEntityManager()?.getEntities() ?? [];
    const byPlayerComponent = entities.find((entity) => entity.hasComponent('PlayerComponent'));
    if (byPlayerComponent) return byPlayerComponent;

    const byLocalPlayer = entities.find((entity) => entity.hasComponent('localPlayer'));
    if (byLocalPlayer) return byLocalPlayer;

    const byAvatar = entities.find((entity) => {
      if (!entity.hasComponent('dodPlayerAvatar')) return false;
      return (entity.type ?? '').toLowerCase().includes('local');
    });

    return byAvatar ?? null;
  }

  private readonly stateManager: StateManager;
  private readonly engineController: { is(state: string): boolean };
  private readonly networkSyncSystem: NetworkSyncSystem;
  private readonly collisionAuthoritySystem: CollisionAuthoritySystem;
  private readonly worldObjectAuthorityService: WorldObjectAuthorityService;
  private readonly mpClient: MultiplayerClient;
  private readonly playerModelSystem: PlayerModelSystem;
  private readonly characterActorSystem: CharacterActorSystem;
  private readonly prefabSystem: PrefabSystem;
  private readonly gameHUD: HUDSystem;
  private readonly spawnSystem: SpawnSystem;
  private scriptedLevelSystem: ScriptedLevelSystem | null;
  private readonly camera2DSystem: Camera2DSystem;
  private readonly healthSystem: HealthSystem;
  private readonly weaponSystem: WeaponSystem;
  private readonly inventorySystem: InventorySystem;
  private readonly gasBridge: GASBridge;
  private readonly abilitySystem: AbilitySystem;
  private readonly adaptiveRuntime: AdaptiveRuntimeLayer;
  private readonly engineGameModes: GameModeSystem;
  private readonly gameModeManager: GameModeManager;
  private readonly saveLoadManager: SaveLoadManager | null;
  private readonly vfxMaker: VFXMaker;
  private readonly kernelBridge: KernelBridgeAdapter | null;
  private readonly dummyEnemySystem: DummyEnemySystem;
  private readonly pathfindingSystem: PathfindingSystem;

  private activeLevelGroup: THREE.Group | null = null;
  private hordeStartReady = false;
  private hordeStarted = false;
  private pendingMultiplayerHordeAutostart = false;
  private multiplayerHordeAutostartAccumulator = 0;
  private corridor2DTestSceneBootstrapped = false;
  private localPlayerAuthorityCoordinator: LocalPlayerAuthorityCoordinator;
  private localPlayerBootstrapCoordinator: LocalPlayerBootstrapCoordinator;
  private stopInputSending: () => void = () => {};
  private debugConsoleManager: ReturnType<typeof createClientDebugConsoleManager> | null = null;
  private debugWeaponEntityId: string | null = null;
  private lastPrefabRecoveryRequestAt = 0;
  // Remote-authority reconciliation is the STANDARD netcode path: without it,
  // the local player's position is never corrected from server snapshots
  // (applySnapshot preserves position, positionError is zeroed and returned),
  // freezing the local player while the server moves it. Default ON; the
  // debug console can still toggle it for experiments.
  private debugLocalReconciliationEnabled = true;
  private debugVisualCorrectionEnabled = false;
  private debugReconciliationOverrideEnabled = false;
  private readonly spawnDiagnosticLogTimes = new Map<string, number>();
  private readonly runtimeDisposers: Array<() => void> = [];
  private readonly playerPossessionService: PlayerPossessionService;
  private readonly globalWorldLightManager: GlobalWorldLightManager;
  private readonly mapGeneratorCleanupService: MapGeneratorCleanupService;
  private pendingPlayLightingFallbackRequired = false;

  constructor(config: ClientWorldRuntimeCoordinatorConfig) {
    this.stateManager = config.stateManager;
    this.engineController = config.engineController;
    this.networkSyncSystem = config.networkSyncSystem;
    this.collisionAuthoritySystem = config.collisionAuthoritySystem;
    this.worldObjectAuthorityService = config.worldObjectAuthorityService;
    this.mpClient = config.mpClient;
    this.playerModelSystem = config.playerModelSystem;
    this.characterActorSystem = config.characterActorSystem;
    this.prefabSystem = config.prefabSystem;
    this.gameHUD = config.gameHUD;
    this.spawnSystem = config.spawnSystem;
    this.scriptedLevelSystem = config.scriptedLevelSystem;
    this.camera2DSystem = config.camera2DSystem;
    this.healthSystem = config.healthSystem;
    this.weaponSystem = config.weaponSystem;
    this.inventorySystem = config.inventorySystem;
    this.gasBridge = config.gasBridge;
    this.abilitySystem = config.abilitySystem;
    this.adaptiveRuntime = config.adaptiveRuntime;
    this.engineGameModes = config.engineGameModes;
    this.gameModeManager = config.gameModeManager;
    this.saveLoadManager = config.saveLoadManager;
    this.vfxMaker = config.vfxMaker;
    this.kernelBridge = config.kernelBridge;
    this.dummyEnemySystem = config.dummyEnemySystem;
    this.pathfindingSystem = config.pathfindingSystem;
    this.playerPossessionService = new PlayerPossessionService({
      networkSyncSystem: this.networkSyncSystem,
      getMapRootNode: () => this.activeLevelGroup,
    });
    this.globalWorldLightManager = new GlobalWorldLightManager({
      getScene: () => Engine.getEngineScene(),
    });
    this.mapGeneratorCleanupService = new MapGeneratorCleanupService({
      getEntityManager: () => Engine.getEntityManager(),
      worldObjectAuthorityService: this.worldObjectAuthorityService,
    });

    this.localPlayerAuthorityCoordinator = createLocalPlayerAuthorityCoordinator({
      getExistingLocalPlayerEntity: () => ClientWorldRuntimeCoordinator.findExistingLocalPlayerEntity(),
      spawnSystem: this.spawnSystem,
      networkSyncSystem: this.networkSyncSystem,
      collisionAuthoritySystem: this.collisionAuthoritySystem,
      mpClient: this.mpClient,
      camera2DSystem: this.camera2DSystem,
      playerModelSystem: this.playerModelSystem,
      kernelBridge: this.kernelBridge,
      resolveEntityMesh: (entityId) => this.resolveEntityMesh(entityId),
      setLocalPlayerDebugVisualVisible: (visible, reason) => this.setLocalPlayerDebugVisualVisible(visible, reason),
      spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes,
    });

    this.localPlayerBootstrapCoordinator = createLocalPlayerBootstrapCoordinator({
      authorityCoordinator: this.localPlayerAuthorityCoordinator,
      mpClient: this.mpClient,
      networkSyncSystem: this.networkSyncSystem,
      engineController: this.engineController,
      getActiveRuntimePlayerId: () => this.getActiveRuntimePlayerId(),
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      getLocalBindingStatus: () => this.networkSyncSystem.getLocalBindingStatus(),
      getLocalTransform: () => this.networkSyncSystem.getLocalPlayerTransform(),
      getLastLocalSnapshotTick: () => this.networkSyncSystem.getLastLocalSnapshotTick(),
      getLastAppliedSnapshotTick: () => this.networkSyncSystem.getLastAppliedSnapshotTick(),
      resetPlayController: () => Engine.getPlayController()?.reset(),
      stopInputSending: () => this.stopInputSending(),
      logDiagnostic: (message, details = {}) => logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, message, details),
      emitActualized: (payload: LocalPlayerActualizedPayload) => gameBus.emit('LOCAL_PLAYER_ACTUALIZED', payload),
    });

    this.runtimeDisposers.push(...createClientWorldRuntimeCoordinatorRuntimeDisposers({
      mpClient: this.mpClient,
      getLastPrefabRecoveryRequestAt: () => this.lastPrefabRecoveryRequestAt,
      setLastPrefabRecoveryRequestAt: (value) => { this.lastPrefabRecoveryRequestAt = value; },
      spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes,
      engineController: this.engineController,
      runDebugBootSequence: () => this.runDebugBootSequence(),
      tryStartHordeEncounter: () => this.tryStartHordeEncounter(),
      networkSyncSystem: this.networkSyncSystem,
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      getActiveRuntimePlayerId: () => this.getActiveRuntimePlayerId(),
      abilitySystem: this.abilitySystem,
      onHordeModeStarted: () => {
        this.hordeStartReady = true;
        this.hordeStarted = false;
        if (this.mpClient.connected) {
          this.pendingMultiplayerHordeAutostart = true;
          this.multiplayerHordeAutostartAccumulator = 0;
        }
      },
      onHordeModeEnded: () => {
        this.hordeStartReady = false;
        this.hordeStarted = false;
        this.pendingMultiplayerHordeAutostart = false;
        this.multiplayerHordeAutostartAccumulator = 0;
      },
    }));

    // ── MULTIPLAYER MATCH HOOK: Automatic Level Building & Lighting ─
    const handleMultiplayerGameStart = (data: { map?: string; sessionId?: string; mode?: string }) => {
      const mapName = data.map || 'forest_arena';
      const sessionId = data.sessionId || 'mp_session';
      console.log('[ClientWorldRuntimeCoordinator] Multiplayer GAME_START received — Building Level:', { mapName, sessionId });

      this.clearActiveLevel();
      const levelGroup = this.buildMatchLevel(sessionId, mapName);
      if (levelGroup) {
        this.setActiveLevelGroup(levelGroup);
      }
      this.onSceneLoadComplete('multiplayer_game_start');
      this.mpClient.markGameplayReady();
      this.ensureLocalPlayerEntity();
    };

    this.mpClient.on('game_start', handleMultiplayerGameStart);
    this.runtimeDisposers.push(() => this.mpClient.off('game_start', handleMultiplayerGameStart));

    this.networkSyncSystem.setLocalReconciliationEnabled(this.debugLocalReconciliationEnabled);
    this.networkSyncSystem.setVisualCorrectionEnabled(this.debugVisualCorrectionEnabled);
    this.networkSyncSystem.setReconciliationOverrideEnabled(this.debugReconciliationOverrideEnabled);
  }

  update(dt: number): void {
    if (!this.pendingMultiplayerHordeAutostart) return;

    this.multiplayerHordeAutostartAccumulator += Math.max(0, dt);
    if (this.multiplayerHordeAutostartAccumulator <= 0) return;

    this.pendingMultiplayerHordeAutostart = false;
    this.multiplayerHordeAutostartAccumulator = 0;
    this.tryStartHordeEncounter();
  }

  setScriptedLevelSystem(scriptedLevelSystem: ScriptedLevelSystem | null): void {
    this.scriptedLevelSystem = scriptedLevelSystem;
  }

  setStopInputSending(handler: () => void): void {
    this.stopInputSending = handler;
  }

  dispose(): void {
    while (this.runtimeDisposers.length > 0) {
      this.runtimeDisposers.pop()?.();
    }
    this.debugConsoleManager?.destroy();
    this.debugConsoleManager = null;
    this.destroyDebugWeaponEntity();
    this.playerPossessionService.dispose();
    this.pendingMultiplayerHordeAutostart = false;
    this.multiplayerHordeAutostartAccumulator = 0;
    this.spawnDiagnosticLogTimes.clear();
  }

  attachCollisionResolver(): void {
    this.networkSyncSystem.setCollisionResolver((context) => this.resolveLocalMovement(context));
  }

  getLocalPlayerAuthorityCoordinator(): LocalPlayerAuthorityCoordinator {
    return this.localPlayerAuthorityCoordinator;
  }

  getLocalPlayerBootstrapCoordinator(): LocalPlayerBootstrapCoordinator {
    return this.localPlayerBootstrapCoordinator;
  }

  logSpawnDiagnostic(message: string, details: Record<string, unknown> = {}): void {
    logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, message, details);
  }

  warnSpawnDiagnostic(message: string, details: Record<string, unknown> = {}): void {
    warnSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, message, details);
  }

  private tryStartHordeEncounter(): boolean {
    if (!this.hordeStartReady || this.hordeStarted) return false;
    if (getControllerGameModeHelper() !== 'horde') return false;

    console.log('[ClientWorldRuntimeCoordinator] Starting Horde wave sequence');
    this.hordeStarted = true;
    this.pendingMultiplayerHordeAutostart = false;
    this.multiplayerHordeAutostartAccumulator = 0;
    (gameBus as any).emit('hordeStartRequested');
    this.gameHUD.showNotification('Zombie Horde started!', 5);
    return true;
  }

  getLocalFreeplayPlayerId(): string {
    return ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
  }

  getActiveRuntimePlayerId(): string | null {
    if (this.mpClient.connected && this.mpClient.playerId) {
      return this.mpClient.playerId;
    }
    return this.engineController.is('in_game')
      ? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID
      : null;
  }

  getActiveLevelGroup(): THREE.Group | null {
    return this.activeLevelGroup;
  }

  getPinnedPlayerSpawnPosition(): { x: number; y: number; z: number } | null {
    const entities = Engine.getEntityManager()?.getEntities() ?? [];
    const marker = entities.find((entity) => {
      const typeLower = (entity.type ?? '').toLowerCase();
      if (typeLower === 'playerspawnpoint' || typeLower === 'prefab_playerspawnpoint') return true;

      const prefabData = entity.getComponent('prefab')?.data as { metadata?: { gameplay?: { markerType?: unknown } } } | undefined;
      return prefabData?.metadata?.gameplay?.markerType === 'player_spawn';
    });
    if (!marker) return null;
    const position = marker.getPosition();
    // Placed spawn markers are frequently dropped at ground level (y=0); clamp to
    // standing eye height so pawns don't spawn embedded in the floor.
    const PLAYER_SPAWN_MIN_HEIGHT = 1.6;
    return { x: position.x, y: Math.max(position.y, PLAYER_SPAWN_MIN_HEIGHT), z: position.z };
  }

  setActiveLevelGroup(group: THREE.Group | null): void {
    this.activeLevelGroup = group;
    // Ensure the level group is mounted to the engine scene so it renders
    const engineScene = Engine.getEngineScene();
    if (engineScene && group) {
      // Check if the group is already a child of the scene
      const alreadyChild = engineScene.children.some(
        (child: THREE.Object3D) => child === group || (child as THREE.Group).id === group.id
      );
      if (!alreadyChild) {
        engineScene.add(group);
        console.log('[ClientWorldRuntime] Added level group to engine scene for rendering');
      }
    }
  }

  setActiveMapCollisionLayout(mapId: string, sessionId: string): void {
    this.collisionAuthoritySystem.setStaticLayout(mapId, sessionId);
  }

  syncCollisionAuthorityDynamicCollider(authorityId: string, localEntityId: string): void {
    this.worldObjectAuthorityService.syncDynamicCollider(authorityId, localEntityId);
  }

  rehydrateEditorPlacedColliders(): void {
    const entities = Engine.getEntityManager()?.getEntities() ?? [];
    for (const entity of entities) {
      const placement = entity.getComponent('editorPlacement')?.data as { serialize?: unknown } | undefined;
      if (placement?.serialize !== true) continue;
      if (!entity.hasComponent('collider')) continue;
      this.worldObjectAuthorityService.trackLocalPlacement(entity.id);
    }
  }

  getWorldObjectAuthorityService(): WorldObjectAuthorityService {
    return this.worldObjectAuthorityService;
  }

  getCollisionAuthoritySystem(): CollisionAuthoritySystem {
    return this.collisionAuthoritySystem;
  }

  getWorldObjectAuthorityDiagnostics(): Record<string, unknown> {
    return this.worldObjectAuthorityService.getDiagnostics() as Record<string, unknown>;
  }

  clearActiveLevel(): void {
    const scene = Engine.getEngineScene();
    if (scene && this.activeLevelGroup) {
      scene.remove(this.activeLevelGroup);
    }
    this.activeLevelGroup = clearActiveLevelHelper({
      activeLevelGroup: this.activeLevelGroup,
      scriptedLevelSystem: this.scriptedLevelSystem,
      collisionAuthoritySystem: this.collisionAuthoritySystem,
      unregisterStaticLevelGeometryFromCulling: (group) => this.unregisterStaticLevelGeometryFromCulling(group),
    });
  }

  resetGameplayWorld(): void {
    this.clearActiveLevel();
    this.spawnSystem.clearSpawnPoints();
    this.corridor2DTestSceneBootstrapped = false;
  }

  hardResetRuntimeState(reason: string, options?: { allowInGame?: boolean }): void {
    const allowInGame = options?.allowInGame === true;
    const lifecyclePhase = typeof window !== 'undefined'
      ? (window as any).lifecycleOrchestrator?.getPhase?.() ?? null
      : null;
    
    if (!allowInGame && (lifecyclePhase === 'PLAY_ACTIVE' || this.engineController.is('in_game'))) {
      warnSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'Reset blocked: Active Play Session', {
        reason,
        lifecyclePhase,
        engineState: this.engineController.is('in_game') ? 'in_game' : 'inactive',
      });
      return;
    }

    logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'RUNTIME RESET', { reason, allowInGame });
    hardResetRuntimeStateHelper({
      stopInputSending: () => this.stopInputSending(),
      localPlayerBootstrapCoordinator: this.localPlayerBootstrapCoordinator,
      playerModelSystem: this.playerModelSystem,
      globalWorldLightManager: this.globalWorldLightManager,
      setPendingPlayLightingFallbackRequired: (value) => { this.pendingPlayLightingFallbackRequired = value; },
      clearActiveLevel: () => this.clearActiveLevel(),
      vfxMaker: this.vfxMaker,
      worldObjectAuthorityService: this.worldObjectAuthorityService,
      cleanupGeneratedMapArtifacts: (reasonToClean) => this.cleanupGeneratedMapArtifacts(reasonToClean),
      characterActorSystem: this.characterActorSystem,
      abilitySystem: this.abilitySystem,
      dummyEnemySystem: this.dummyEnemySystem,
      weaponSystem: this.weaponSystem,
      inventorySystem: this.inventorySystem,
      healthSystem: this.healthSystem,
      gameModeManager: this.gameModeManager,
      prefabSystem: this.prefabSystem,
      networkSyncSystem: this.networkSyncSystem,
      collisionAuthoritySystem: this.collisionAuthoritySystem,
      spawnSystem: this.spawnSystem,
      setCorridor2DTestSceneBootstrapped: (value) => { this.corridor2DTestSceneBootstrapped = value; },
      gameBus,
    }, reason);
  }

  onWorldBufferApplied(): void {
    this.pendingPlayLightingFallbackRequired = !this.globalWorldLightManager.hasAuthoredSceneLights();
  }

  onSceneLoadComplete(reason: string): void {
    const requiresFallbackLighting = this.pendingPlayLightingFallbackRequired
      || !this.globalWorldLightManager.hasAuthoredSceneLights();

    if (requiresFallbackLighting) {
      this.globalWorldLightManager.ensurePlayLighting(reason);
    } else {
      this.globalWorldLightManager.clearFallbackLights();
    }
    this.pendingPlayLightingFallbackRequired = false;

    this.networkSyncSystem.reconcile(`scene_load_complete:${reason}`);
    this.networkSyncSystem.syncTransform(`scene_load_complete:${reason}`);
    this.playerModelSystem.syncVisualTransformsNow();
  }

  registerStaticLevelGeometryForCulling(group: THREE.Group): void {
    const culling = Engine.getCullingSystem();
    if (!culling) return;
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const registrationId = `static_level:${group.uuid}:${object.uuid}`;
      object.userData.cullingRegistrationId = registrationId;
      culling.registerForCulling(object, registrationId);
    });
  }

  unregisterStaticLevelGeometryFromCulling(group: THREE.Group): void {
    const culling = Engine.getCullingSystem();
    if (!culling) return;
    group.traverse((object) => {
      const registrationId = typeof object.userData.cullingRegistrationId === 'string'
        ? object.userData.cullingRegistrationId
        : null;
      if (!registrationId) return;
      culling.unregisterForCulling(registrationId);
      delete object.userData.cullingRegistrationId;
    });
  }

  resolveLocalMovement(context: {
    currentPosition: { x: number; y: number; z: number };
    desiredMovement: { x: number; y: number; z: number };
    radius: number;
    height?: number;
  }): { x: number; y: number; z: number } {
    return this.collisionAuthoritySystem.resolveMovement(
      context.currentPosition,
      context.desiredMovement,
      context.radius,
      { height: context.height },
    );
  }

  getLocalPlayerEntity() {
    return ClientWorldRuntimeCoordinator.findExistingLocalPlayerEntity();
  }

  getKernelBridge(): KernelBridgeAdapter | null {
    return this.kernelBridge;
  }

  ensureLocalPlayerEntity() {
    const playerId = this.mpClient.playerId || ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    return this.localPlayerAuthorityCoordinator.ensureLocalPlayerEntity(playerId);
  }

  findReusablePlayerEntity() {
    return this.playerPossessionService.findReusablePlayerEntity();
  }

  possessLocalPlayerFromEditorCamera(): boolean {
    const result = this.playerPossessionService.possessFromEditorCamera();
    if (!result.success) {
      this.warnSpawnDiagnostic('Editor possession failed', { reason: result.reason });
    }
    return result.success;
  }

  releasePossessedPlayerToEditor(): boolean {
    const result = this.playerPossessionService.releaseToEditorMode();
    if (!result.success) {
      this.warnSpawnDiagnostic('Editor release failed', { reason: result.reason });
    }
    return result.success;
  }

  bindNetworkSyncLocalPlayer(playerId: string, authorityMode: 'local' | 'remote'): void {
    this.assertSpawnSystemsReady('bindNetworkSyncLocalPlayer', { strict: true });
    logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'PLAYER SPAWN REQUEST', {
      source: 'bind_network_sync_local_player',
      playerId,
      authorityMode,
      entityId: this.getLocalPlayerEntity()?.id ?? null,
    });
    this.localPlayerAuthorityCoordinator.bind(playerId, authorityMode);
  }

  injectAuthoritativeSnapshotBinding(
    localPlayerId: string | null,
    entities: Array<{ id: string; isPlayerControlled?: boolean }>,
  ): void {
    this.localPlayerAuthorityCoordinator.injectAuthoritativeSnapshotBinding(localPlayerId, entities);
  }

  isLocalPlayerInputMeshReady(playerId: string): boolean {
    return this.localPlayerAuthorityCoordinator.isInputReady(playerId);
  }

  grantFireball(playerId: string): void {
    this.ensurePlayerRuntimeState(playerId);
  }

  runDebugBootSequence(): void {
    runClientDebugBootSequence(this.getDebugActionContext());
  }

  destroyDebugWeaponEntity(): void {
    if (!this.debugWeaponEntityId) return;
    Engine.getEntityManager()?.destroyEntity(this.debugWeaponEntityId);
    this.debugWeaponEntityId = null;
  }

  syncCameraToLocalPlayerEntity(): void {
    ensureClientDebugLocalPlayerAudioListener(this.getDebugActionContext());
    syncCameraToLocalPlayerEntityHelper({
      engineController: this.engineController,
      networkSyncSystem: this.networkSyncSystem,
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      localStandCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_STAND_CAMERA_OFFSET,
      localCrouchCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_CROUCH_CAMERA_OFFSET,
      cameraMode: 'thirdperson', // default to third-person; can be overridden per-mode
    });
  }

  syncKernelPlayerPosition(playerId: string, position: { x: number; y: number; z: number }): void {
    this.kernelBridge?.setPlayerPosition?.(playerId, position);
  }

  syncPlayControllerToLocalRotation(): void {
    syncPlayControllerToLocalRotationHelper({
      engineController: this.engineController,
      networkSyncSystem: this.networkSyncSystem,
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      localStandCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_STAND_CAMERA_OFFSET,
      localCrouchCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_CROUCH_CAMERA_OFFSET,
      cameraMode: 'thirdperson',
    });
  }

  findLocalAuthoritativeSnapshotEntity(
    entities: AuthoritativeSnapshotSummaryPayload['entities'],
    playerId: string | null = this.mpClient.playerId,
  ): AuthoritativeSnapshotSummaryPayload['entities'][number] | null {
    return this.localPlayerBootstrapCoordinator.findLocalAuthoritativeSnapshotEntity(entities, playerId);
  }

  summarizeAuthoritativeSnapshot(payload: AuthoritativeSnapshotSummaryPayload): AuthoritativeSnapshotSummary {
    return this.localPlayerBootstrapCoordinator.summarizeAuthoritativeSnapshot(payload);
  }

  updateAuthoritativeSnapshotTracking(payload: AuthoritativeSnapshotSummaryPayload): void {
    this.localPlayerBootstrapCoordinator.updateAuthoritativeSnapshotTracking(payload);
  }

  syncLocalPlayerToAuthoritativeSpawn(
    position: { x: number; y: number; z: number },
    rotation?: { x: number; y: number; z: number },
    options: { source?: string; tick?: number | null; forced?: boolean } = {},
  ): void {
    this.localPlayerBootstrapCoordinator.syncLocalPlayerToAuthoritativeSpawn(position, rotation, options);
  }

  requestAuthoritativeSpawnSync(): void {
    this.localPlayerBootstrapCoordinator.requestAuthoritativeSpawnSync();
  }

  assertSpawnSystemsReady(source: string, options: { strict?: boolean } = {}): boolean {
    const missing: string[] = [];
    if (!this.networkSyncSystem || typeof this.networkSyncSystem.applyAuthoritativeSnapshot !== 'function') missing.push('NetworkSyncSystem');
    if (!this.prefabSystem || typeof this.prefabSystem.createByEntityType !== 'function') missing.push('PrefabSystem');
    if (!this.playerModelSystem || typeof this.playerModelSystem.syncFromPayload !== 'function') missing.push('PlayerModelSystem');
    if (missing.length === 0) return true;

    const detail = { source, missing };
    if (options.strict) {
      throw new Error(`[SpawnDiagnostics] Spawn pipeline not ready at ${source}: ${missing.join(', ')}`);
    }
    warnSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'spawn pipeline not ready', detail);
    return false;
  }

  private getPlayerRuntimeStateContext(): PlayerRuntimeStateContext {
    return {
      mpClientConnected: this.mpClient.connected,
      mpClientPlayerId: this.mpClient.playerId ?? null,
      localFreeplayPlayerId: ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID,
      getActiveRuntimePlayerId: () => this.getActiveRuntimePlayerId(),
      gameHUD: this.gameHUD,
      inventorySystem: this.inventorySystem,
      weaponSystem: this.weaponSystem,
      gasBridge: this.gasBridge,
      engineGameModes: this.engineGameModes,
      abilitySystem: this.abilitySystem,
      adaptiveRuntime: this.adaptiveRuntime,
      gameModeManager: this.gameModeManager,
      stateManager: this.stateManager,
      healthSystem: this.healthSystem,
      kernelBridge: this.kernelBridge,
    };
  }

  registerArenaSpawnPoints(kind: 'test' | 'default' | 'forest'): void {
    registerArenaSpawnPointsHelper(this.getSpawnHelpersContext(), kind);
  }

  registerScriptedSpawnPoints(levelId: string): { x: number; y: number; z: number } {
    return registerScriptedSpawnPointsHelper(this.getSpawnHelpersContext(), levelId);
  }

  restoreRuntimeSnapshot(snapshot: unknown, syncEditorPrefabLibrary: () => void): void {
    restoreRuntimeSnapshotHelper(this.getSpawnHelpersContext(), snapshot, syncEditorPrefabLibrary);
  }

  isEditorEditableEntity(entity: Entity): boolean {
    return isEditorEditableEntityHelper(entity);
  }

  private getSpawnHelpersContext() {
    return {
      spawnSystem: this.spawnSystem,
      scriptedLevelSystem: this.scriptedLevelSystem,
      weaponSystem: this.weaponSystem,
      inventorySystem: this.inventorySystem,
      prefabSystem: this.prefabSystem,
      healthSystem: this.healthSystem,
    };
  }

  private getLevelBuilderContext(): LevelBuilderContext {
    return {
      scriptedLevelSystem: this.scriptedLevelSystem,
      registerStaticLevelGeometryForCulling: (group) => this.registerStaticLevelGeometryForCulling(group),
      tagGeneratedBoundsEntity: (entity, layer) => this.tagGeneratedBoundsEntity(entity, layer),
    };
  }

  private getDebugActionContext(): DebugActionContext {
    return createDebugActionContext({
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      getActiveRuntimePlayerId: () => this.getActiveRuntimePlayerId(),
      abilitySystem: this.abilitySystem,
      pathfindingSystem: this.pathfindingSystem,
      dummyEnemySystem: this.dummyEnemySystem,
      spawnSystem: this.spawnSystem,
      networkSyncSystem: this.networkSyncSystem,
      updateDebugStatus: (message) => this.debugConsoleManager?.setStatus(message),
      grantPlayerFireball: (playerId) => this.grantFireball(playerId),
      getCurrentDebugWeaponEntityId: () => this.debugWeaponEntityId,
      setCurrentDebugWeaponEntityId: (id) => { this.debugWeaponEntityId = id; },
    });
  }

  setLocalPlayerDebugVisualVisible(visible: boolean, reason: string): void {
    const localPlayerEntity = this.getLocalPlayerEntity();
    this.playerModelSystem.setLocalAvatarVisible(visible);
    if (!localPlayerEntity) return;
    setInvisible(localPlayerEntity, this.stateManager, !visible);
  }

  ensurePlayerRuntimeState(playerId: string): void {
    ensurePlayerRuntimeStateHelper(this.getPlayerRuntimeStateContext(), playerId);
  }

  syncHealthChannelsFromGAS(playerId: string): void {
    syncHealthChannelsFromGASHelper(this.getPlayerRuntimeStateContext(), playerId);
  }

  syncGasVitalsFromHealth(playerId: string): void {
    syncGasVitalsFromHealthHelper(this.getPlayerRuntimeStateContext(), playerId);
  }

  syncKernelHealthChannels(
    playerId: string,
    vitals: { health?: number; maxHealth?: number },
  ): void {
    syncKernelHealthChannelsHelper(this.getPlayerRuntimeStateContext(), playerId, vitals);
  }

  syncActiveHealthChannels(): void {
    syncActiveHealthChannelsHelper(this.getPlayerRuntimeStateContext());
  }

  getHealthChannelHpSummary(): string {
    return getHealthChannelHpSummaryHelper(this.getPlayerRuntimeStateContext());
  }

  getHealthChannelShieldSummary(): string {
    return getHealthChannelShieldSummaryHelper(this.getPlayerRuntimeStateContext());
  }

  getHealthChannelGasSummary(): string {
    return getHealthChannelGasSummaryHelper(this.getPlayerRuntimeStateContext());
  }

  private resolveEntityMesh(entityId: string): THREE.Mesh | null {
    return resolveEntityMeshHelper(entityId, this.playerModelSystem);
  }

  private ensureLevelMountedToEngineScene(levelGroup: THREE.Group, reason: string): THREE.Group {
    const engineScene = Engine.getEngineScene();
    if (!engineScene) {
      throw new Error(`[ClientWorldRuntimeCoordinator] Engine scene unavailable while mounting level (${reason})`);
    }

    if (levelGroup.parent !== engineScene) {
      engineScene.add(levelGroup);
      console.info('[ClientWorldRuntimeCoordinator] Mounted level group to active engine scene', {
        reason,
        levelName: levelGroup.name || null,
        sceneChildren: engineScene.children.length,
      });
    }

    return levelGroup;
  }

  buildMatchLevel(sessionId: string, map = 'forest_arena'): THREE.Group {
    const level = buildMatchLevelHelper({
      scriptedLevelSystem: this.scriptedLevelSystem,
      setActiveMapCollisionLayout: (layout, id) => this.setActiveMapCollisionLayout(layout, id),
      buildForestArena: (id) => this.buildForestArena(id),
      buildFlatTestMap: (id) => this.buildFlatTestMap(id),
      buildRTSTestMap: (id) => this.buildRTSTestMap(id),
    }, sessionId, map);
    return this.ensureLevelMountedToEngineScene(level, `build_match:${map}`);
  }

  buildMinimalTestArena(sessionId: string): THREE.Group {
    const level = buildMinimalTestArenaHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_minimal_test_arena');
  }

  buildFlatTestMap(sessionId: string, includeGround = true): THREE.Group {
    const level = buildFlatTestMapHelper(this.getLevelBuilderContext(), sessionId, includeGround);
    return this.ensureLevelMountedToEngineScene(level, 'build_flat_test_map');
  }

  private buildRTSTestMap(sessionId: string): THREE.Group {
    const level = buildRTSTestMapHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_rts_test_map');
  }

  buildHordeArena(sessionId: string): THREE.Group {
    const level = buildHordeArenaHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_horde_arena');
  }

  private buildForestArena(sessionId: string): THREE.Group {
    const level = buildForestArenaHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_forest_arena');
  }

  private buildDefaultArena(sessionId: string): THREE.Group {
    const level = buildDefaultArenaHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_default_arena');
  }

  private getHalfExtentsFromRenderData(renderData: Record<string, unknown> | undefined): { x: number; y: number; z: number } {
    return getHalfExtentsFromRenderDataHelper(renderData);
  }

  private cleanupGeneratedMapArtifacts(reason: string): void {
    cleanupGeneratedMapArtifactsHelper(this.mapGeneratorCleanupService, reason);
  }

  private tagGeneratedBoundsEntity(entity: Entity, layer: MapGeneratorCleanupLayer): void {
    tagGeneratedBoundsEntityHelper(this.mapGeneratorCleanupService, entity, layer);
  }
}