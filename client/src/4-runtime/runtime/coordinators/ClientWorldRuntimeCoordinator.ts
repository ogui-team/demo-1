import * as THREE from 'three';
import * as Engine from '../../../0-foundation/foundation/Engine';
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
import { getGeneratedItemTexture } from '../../ui/GeneratedItemTextures';
import { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import { createInteractableComponent } from '../../../2-systems/gameplay/systems/components/InteractableComponent';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import type { CharacterActorSystem } from '../../../2-systems/gameplay/game/CharacterActorSystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/PrefabSystem';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/SpawnSystem';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { Camera2DSystem } from '../../../2-systems/gameplay/systems/2d/Camera2DSystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/WeaponSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/InventorySystem';
import type { GASBridge } from '../../../2-systems/gameplay/systems/gas/GASBridge';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { AdaptiveRuntimeLayer } from '../../../2-systems/gameplay/systems/AdaptiveRuntimeLayer';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { RTSCameraSystem } from '../../../2-systems/gameplay/modes/rts/systems/RTSCameraSystem';
import { createRenderComponent } from '../../../2-systems/gameplay/game/components/RenderComponent';
import type { StateManager } from '../../../0-foundation/foundation/state/StateManager';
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
  createCameraSyncReconciler,
  syncCameraToLocalPlayerEntity as syncCameraToLocalPlayerEntityHelper,
  syncPlayControllerToLocalRotation as syncPlayControllerToLocalRotationHelper,
} from './ClientWorldRuntimeCoordinatorCameraSync';
import {
  ensureLocalPlayerAudioListener as ensureClientDebugLocalPlayerAudioListener,
  type DebugActionContext,
} from './ClientWorldRuntimeCoordinatorDebugActions';
import {
  destroyDebugWeaponEntity,
  runDebugBootSequence,
} from './ClientWorldRuntimeCoordinatorDebugManager';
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
import type { DummyEnemySystem } from '../../../2-systems/gameplay/systems/DummyEnemySystem';
import type { PathfindingSystem } from '../../../2-systems/gameplay/systems/PathfindingSystem';
import type { VFXMaker } from '../../../2-systems/gameplay/systems/VFXMaker';
import type { MeshBindingTable } from '../../../2-systems/render/MeshBindingTable';
import { getTropicalHorrorArchetype } from '@engine/2-systems/ArchetypeDefinitions';
import { SCHEMA_PATHS } from '../../../0-foundation/foundation/state/hydrateStateManager';
import { PlayerPossessionService } from '../PlayerPossessionService';
import { GlobalWorldLightManager } from '../GlobalWorldLightManager';
import {
  MapGeneratorCleanupService,
  type MapGeneratorCleanupLayer,
} from '../MapGeneratorCleanupService';

interface KernelBridgeAdapter {
  getPlayerHandle(playerId: string): number | null;
  syncPlayerVitals(playerId: string, vitals: { hp?: number; maxHp?: number }): boolean;
  bindEntityMesh(entityId: string, handle: number, mesh: THREE.Object3D): void;
  getMeshBindingTable(): MeshBindingTable;
}

type SessionAuthorityIntent = 'restore-local-gameplay' | 'disconnect-cleanup' | 'round-ended';

interface EngineControllerAdapter {
  is(state: string): boolean;
  setCameraAuthority?(authority: 'menu' | 'game' | 'editor' | 'snapshot'): void;
  setHudMode?(mode: 'play' | 'spectator' | 'editor' | 'hidden' | 'loading', reason?: string): void;
  setHudVisible?(visible: boolean, reason?: string): void;
  requestSessionAuthorityIntent?(intent: SessionAuthorityIntent, reason?: string): void;
}

interface ClientWorldRuntimeCoordinatorConfig {
  stateManager: StateManager;
  engineController: EngineControllerAdapter;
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
  rtsCameraSystem?: RTSCameraSystem | null;
}

export class ClientWorldRuntimeCoordinator {
  static readonly LOCAL_FREEPLAY_PLAYER_ID = 'local_freeplay_player';
  // ─ CAMERA HEIGHT OFFSETS ─
  // CRITICAL FIX: Calculate from physics constants instead of hardcoding
  // Entity position is at center of collision sphere
  // Eye offset = eye height - collision radius to get eye position above entity center
  private static readonly LOCAL_STAND_CAMERA_OFFSET = 
    PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT - PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS; // 1.65 - 0.8 = 0.85
  // Crouch eye position is near top of crouch capsule (half-height)
  // Reduce by small amount to position eye slightly below top to prevent clipping through ceiling
  private static readonly LOCAL_CROUCH_CAMERA_OFFSET = 
    PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT - 0.15; // ~0.75 - realistic eye position in crouch

  private static findExistingLocalPlayerEntity() {
    const entities = Engine.getEntityManager()?.getEntities() ?? [];
    const byPlayerComponent = entities.find((entity) => entity.hasComponent('PlayerComponent'));
    if (byPlayerComponent) {
      return byPlayerComponent;
    }

    const byLocalPlayer = entities.find((entity) => entity.hasComponent('localPlayer'));
    if (byLocalPlayer) {
      return byLocalPlayer;
    }

    const byAvatar = entities.find((entity) => {
      if (!entity.hasComponent('dodPlayerAvatar')) {
        return false;
      }
      return (entity.type ?? '').toLowerCase().includes('local');
    });

    return byAvatar ?? null;
  }

  private readonly stateManager: StateManager;
  private readonly engineController: EngineControllerAdapter;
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
  private rtsCameraSystem: RTSCameraSystem | null;

  private _activeMode: 'editor' | 'rts' = 'editor';
  private _isTransitioning = false;
  private _latestRTSTransitionId = 0;
  private _previousHudMode: unknown = null;
  private _previousHudVisible: unknown = null;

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
  private debugLocalReconciliationEnabled = false;
  private debugVisualCorrectionEnabled = false;
  private debugReconciliationOverrideEnabled = false;
  private readonly spawnDiagnosticLogTimes = new Map<string, number>();
  private readonly runtimeDisposers: Array<() => void> = [];
  private readonly playerPossessionService: PlayerPossessionService;
  private readonly globalWorldLightManager: GlobalWorldLightManager;
  private readonly mapGeneratorCleanupService: MapGeneratorCleanupService;
  private pendingPlayLightingFallbackRequired = false;
  private localHordeTeam: 'human' | 'vampire' = 'human';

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
    this.rtsCameraSystem = config.rtsCameraSystem ?? null;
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
    this.localHordeTeam = this.readInitialHordeTeam();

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

    this.runtimeDisposers.push(createCameraSyncReconciler({
      engineController: this.engineController,
      networkSyncSystem: this.networkSyncSystem,
      localStandCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_STAND_CAMERA_OFFSET,
      localCrouchCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_CROUCH_CAMERA_OFFSET,
      isLocalPlayerActualized: () => {
        const actualizationState = this.localPlayerBootstrapCoordinator.getActualizationState();
        return actualizationState === 'actualized' || actualizationState === 'forced';
      },
      requestRestoreLocalGameplay: (reason) => this.engineController.requestSessionAuthorityIntent?.('restore-local-gameplay', reason),
      syncPlayControllerToLocalRotation: () => this.syncPlayControllerToLocalRotation(),
      syncCameraToLocalPlayerEntity: () => this.syncCameraToLocalPlayerEntity(),
    }));

    this.runtimeDisposers.push(...createClientWorldRuntimeCoordinatorRuntimeDisposers({
      mpClient: this.mpClient,
      getLastPrefabRecoveryRequestAt: () => this.lastPrefabRecoveryRequestAt,
      setLastPrefabRecoveryRequestAt: (value) => { this.lastPrefabRecoveryRequestAt = value; },
      spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes,
      engineController: this.engineController,
      runDebugBootSequence: () => runDebugBootSequence(this.getDebugManagerContext()),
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

    // Bind Horde prefab visuals to kernel handles when spawned so visual prefabs
    // follow kernel-driven movement and migration. Also adopt the prefab entity
    // into DummyEnemySystem so hit feedback, collision, and death cleanup work.
    this.runtimeDisposers.push(gameBus.on('HORDE_PREFAB_SPAWNED', (payload: { handle: number; entityId: string; poolIndex?: number; assetId?: string }) => {
      try {
        if (!this.kernelBridge) return;
        const { handle, entityId, assetId } = payload as any;

        // 1) Adopt the prefab entity into DummyEnemySystem ownership
        const dummyEnemySystem = (globalThis as any).__dummyEnemySystem;
        if (dummyEnemySystem && typeof dummyEnemySystem.adoptPrefabVisualEntity === 'function') {
          dummyEnemySystem.adoptPrefabVisualEntity(handle, entityId);
        }

        // 2) Bind the prefab mesh to the kernel handle for position sync
        const mesh = this.resolveEntityMesh(entityId);
        if (mesh) {
          try {
            this.kernelBridge.bindEntityMesh(entityId, handle, mesh);
            console.log('[ClientWorldRuntimeCoordinator] Bound horde prefab mesh', assetId, 'entity', entityId, '→ handle', handle);
            return;
          } catch (err) {
            console.warn('[ClientWorldRuntimeCoordinator] Failed to bind horde prefab mesh', err);
          }
        }
        // Retry shortly in case mesh wasn't ready/parented yet (one quick retry)
        setTimeout(() => {
          try {
            const meshRetry = this.resolveEntityMesh(entityId);
            if (meshRetry) {
              this.kernelBridge?.bindEntityMesh(entityId, handle, meshRetry);
              console.log('[ClientWorldRuntimeCoordinator] Bound horde prefab mesh (retry)', assetId, 'entity', entityId, '→ handle', handle);
            } else {
              console.warn('[ClientWorldRuntimeCoordinator] Could not find mesh to bind for horde prefab', assetId, entityId);
            }
          } catch (err) {
            console.warn('[ClientWorldRuntimeCoordinator] Retry bind error for horde prefab', err);
          }
        }, 60);
      } catch (err) {
        console.warn('[ClientWorldRuntimeCoordinator] HORDE_PREFAB_SPAWNED handler error', err);
      }
    }));

    this.networkSyncSystem.setLocalReconciliationEnabled(this.debugLocalReconciliationEnabled);
    this.networkSyncSystem.setVisualCorrectionEnabled(this.debugVisualCorrectionEnabled);
    this.networkSyncSystem.setReconciliationOverrideEnabled(this.debugReconciliationOverrideEnabled);
  }

  update(dt: number): void {
    if (!this.pendingMultiplayerHordeAutostart) {
      return;
    }

    this.multiplayerHordeAutostartAccumulator += Math.max(0, dt);
    if (this.multiplayerHordeAutostartAccumulator <= 0) {
      return;
    }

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
    destroyDebugWeaponEntity(this.getDebugManagerContext());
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
    if (this.getControllerGameMode() !== 'horde') return false;

    console.log('[ClientWorldRuntimeCoordinator] Starting Horde wave sequence');
    this.hordeStarted = true;
    this.pendingMultiplayerHordeAutostart = false;
    this.multiplayerHordeAutostartAccumulator = 0;
    gameBus.emit('hordeStartRequested', {});
    this.gameHUD.showNotification('Zombie Horde started!', 5);
    return true;
  }

  public grantFireball(playerId: string | null): void {
    if (!playerId) return;
    const tags = new Set(this.abilitySystem.getConditionTags(playerId));
    tags.add('HasFireball');
    this.abilitySystem.setConditionTags(playerId, [...tags]);
  }

  getLocalFreeplayPlayerId(): string {
    return ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
  }

  getActiveRuntimePlayerId(): string | null {
    if (this.mpClient.connected && this.mpClient.playerId) {
      return this.mpClient.playerId;
    }
    if (this.engineController.is('in_game') || this.engineController.is('starting')) {
      return ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    }
    return null;
  }

  getActiveLevelGroup(): THREE.Group | null {
    return this.activeLevelGroup;
  }

  getPinnedPlayerSpawnPosition(): { x: number; y: number; z: number } | null {
    const entities = Engine.getEntityManager()?.getEntities() ?? [];
    const marker = entities.find((entity) => {
      const typeLower = (entity.type ?? '').toLowerCase();
      if (typeLower === 'playerspawnpoint' || typeLower === 'prefab_playerspawnpoint') {
        return true;
      }

      const prefabData = entity.getComponent('prefab')?.data as { metadata?: { gameplay?: { markerType?: unknown } } } | undefined;
      return prefabData?.metadata?.gameplay?.markerType === 'player_spawn';
    });
    if (!marker) {
      return null;
    }
    const position = marker.getPosition();
    return { x: position.x, y: position.y, z: position.z };
  }

  setActiveLevelGroup(group: THREE.Group | null): void {
    this.activeLevelGroup = group;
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
    
    // ─ RESET-GUARD: Engine im PLAY_ACTIVE Zustand darf nicht resetet werden
    if (!allowInGame && (lifecyclePhase === 'PLAY_ACTIVE' || this.engineController.is('in_game'))) {
      warnSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'Reset blocked: Active Play Session', {
        reason,
        lifecyclePhase,
        engineState: this.engineController.is('in_game') ? 'in_game' : 'inactive',
        caller: new Error().stack?.split('\n')[2]?.trim() ?? 'unknown',
      });
      return;
    }

    if (this._activeMode === 'rts') {
      this.exitRTSMode();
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
      warnSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'PLAYER POSSESSION SKIPPED', { reason: result.reason ?? 'unknown' });
      return false;
    }

    logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'PLAYER POSSESSION APPLIED', {
      entityId: result.entityId,
      source: 'editor_camera',
    });
    return true;
  }

  releasePossessedPlayerToEditor(): boolean {
    const result = this.playerPossessionService.releaseToEditorMode();
    this.cleanupEditorTransitionRuntimeState();
    if (!result.success) {
      warnSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'PLAYER RELEASE TO EDITOR SKIPPED', { reason: result.reason ?? 'unknown' });
      return false;
    }

    logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'PLAYER RELEASED TO EDITOR', {
      entityId: result.entityId,
      source: 'editor_transition',
    });
    return true;
  }

  materializeEditorPlayerMarker(): string | null {
    return this.playerPossessionService.materializeEditorMarker();
  }

  bindRTSCameraSystem(cameraSystem: RTSCameraSystem | null): void {
    this.rtsCameraSystem = cameraSystem;
  }

  public async enterRTSMode(): Promise<void> {
    if (this._activeMode === 'rts' || this._isTransitioning) {
      return;
    }

    if (!this.rtsCameraSystem) {
      console.warn('[ClientWorldRuntimeCoordinator] Cannot enter RTS mode without RTS camera system.');
      return;
    }

    this._isTransitioning = true;
    const transitionId = ++this._latestRTSTransitionId;
    this._activeMode = 'rts';

    this.playerPossessionService.suspendEditorPossessionListener();
    this.engineController.setCameraAuthority?.('game');
    Engine.getPlayController()?.disable();
    this._previousHudMode = this.stateManager.getRaw('ui.hud.mode');
    this._previousHudVisible = this.stateManager.getRaw('hud.visible');
    this.engineController.setHudMode?.('hidden', 'rts-mode-enter');
    this.engineController.setHudVisible?.(false, 'rts-mode-enter');
    this.stateManager.set('ui.hud.mode', 'hidden');
    this.stateManager.set('hud.visible', false);
    this.rtsCameraSystem.setActive(true);
    this.rtsCameraSystem.forceUpdateTick();

    try {
      let warmupAttempts = 0;
      const maxWarmupAttempts = 5;

      while (!this.rtsCameraSystem.isWarmupCompleted() && warmupAttempts < maxWarmupAttempts) {
        if (transitionId !== this._latestRTSTransitionId) {
          return;
        }

        await this._yieldToNextEngineTick();
        warmupAttempts += 1;
      }

      if (transitionId !== this._latestRTSTransitionId) {
        return;
      }

      if (!this.rtsCameraSystem.isWarmupCompleted()) {
        console.warn('[ClientWorldRuntimeCoordinator] RTS camera warmup timed out. Aborting RTS transition.');
        this.exitRTSMode();
        return;
      }

      const provider = this.rtsCameraSystem.getCameraTransformProvider();
      const result = this.playerPossessionService.possessFromProvider(provider);
      if (!result.success) {
        warnSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'RTS MODE POSSESSION FAILED', { reason: result.reason ?? 'unknown' });
        this.exitRTSMode();
        return;
      }

      logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'RTS MODE POSSESSION APPLIED', {
        entityId: result.entityId,
        source: 'rts_camera',
      });
    } finally {
      this._isTransitioning = false;
    }
  }

  public exitRTSMode(): void {
    this._activeMode = 'editor';
    this._latestRTSTransitionId += 1;
    this._isTransitioning = false;

    if (this.rtsCameraSystem) {
      this.rtsCameraSystem.setActive(false);
    }

    this.playerPossessionService.clearActiveProvider();
    this.playerPossessionService.resumeEditorPossessionListener();
    this.engineController.setCameraAuthority?.('game');
    Engine.getPlayController()?.enable();
    this.engineController.setHudMode?.(typeof this._previousHudMode === 'string' ? this._previousHudMode as ('play' | 'spectator' | 'editor' | 'hidden' | 'loading') : 'play', 'rts-mode-exit');
    this.engineController.setHudVisible?.(typeof this._previousHudVisible === 'boolean' ? this._previousHudVisible : true, 'rts-mode-exit');
    this.stateManager.set('ui.hud.mode', typeof this._previousHudMode === 'string' ? this._previousHudMode : 'play');
    this.stateManager.set('hud.visible', typeof this._previousHudVisible === 'boolean' ? this._previousHudVisible : true);
  }

  private _yieldToNextEngineTick(): Promise<void> {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(() => resolve());
      } else {
        setTimeout(() => resolve(), 0);
      }
    });
  }

  private cleanupEditorTransitionRuntimeState(): void {
    cleanupEditorTransitionRuntimeStateHelper({
      stopInputSending: () => this.stopInputSending(),
      localPlayerBootstrapCoordinator: this.localPlayerBootstrapCoordinator,
      playerModelSystem: this.playerModelSystem,
      globalWorldLightManager: this.globalWorldLightManager,
      setPendingPlayLightingFallbackRequired: (value) => { this.pendingPlayLightingFallbackRequired = value; },
      cleanupGeneratedMapArtifacts: (reasonToClean) => this.cleanupGeneratedMapArtifacts(reasonToClean),
      collisionAuthoritySystem: this.collisionAuthoritySystem,
      networkSyncSystem: this.networkSyncSystem,
      gameBus,
    } as EditorTransitionRuntimeResetContext);
  }

  private cleanupGeneratedMapArtifacts(reason: string): void {
    cleanupGeneratedMapArtifactsHelper(this.mapGeneratorCleanupService, reason);
  }

  private tagGeneratedBoundsEntity(entity: Entity, layer: MapGeneratorCleanupLayer): void {
    tagGeneratedBoundsEntityHelper(this.mapGeneratorCleanupService, entity, layer);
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

  private ensureLocalPlayerAudioListener(): void {
    ensureClientDebugLocalPlayerAudioListener(this.getDebugActionContext());
  }

  syncCameraToLocalPlayerEntity(): void {
    if (this._activeMode === 'rts') {
      return;
    }
    this.ensureLocalPlayerAudioListener();
    syncCameraToLocalPlayerEntityHelper({
      engineController: this.engineController,
      networkSyncSystem: this.networkSyncSystem,
      localStandCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_STAND_CAMERA_OFFSET,
      localCrouchCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_CROUCH_CAMERA_OFFSET,
    });
  }

  syncPlayControllerToLocalRotation(): void {
    if (this._activeMode === 'rts') {
      return;
    }
    syncPlayControllerToLocalRotationHelper({
      engineController: this.engineController,
      networkSyncSystem: this.networkSyncSystem,
      localStandCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_STAND_CAMERA_OFFSET,
      localCrouchCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_CROUCH_CAMERA_OFFSET,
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

  ensureCorridor2DTestScene(): void {
    if (this.mpClient.connected) return;

    ensureCorridor2DTestSceneHelper({
      getEntityManager: () => Engine.getEntityManager(),
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      prefabSystem: this.prefabSystem,
      camera2DSystem: this.camera2DSystem,
      isBootstrapped: this.corridor2DTestSceneBootstrapped,
      setBootstrapped: (value) => { this.corridor2DTestSceneBootstrapped = value; },
    });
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
    });
  }

  private getDebugManagerContext() {
    return {
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      getActiveRuntimePlayerId: () => this.getActiveRuntimePlayerId(),
      abilitySystem: this.abilitySystem,
      networkSyncSystem: this.networkSyncSystem,
      engineController: this.engineController,
      gameHUD: this.gameHUD,
      debugConsoleManager: this.debugConsoleManager,
      setDebugConsoleManager: (manager: ReturnType<typeof createClientDebugConsoleManager> | null) => {
        this.debugConsoleManager = manager;
      },
      debugWeaponEntityId: this.debugWeaponEntityId,
      setDebugWeaponEntityId: (id: string | null) => {
        this.debugWeaponEntityId = id;
      },
      debugLocalReconciliationEnabled: this.debugLocalReconciliationEnabled,
      setDebugLocalReconciliationEnabled: (value: boolean) => {
        this.debugLocalReconciliationEnabled = value;
      },
      debugVisualCorrectionEnabled: this.debugVisualCorrectionEnabled,
      setDebugVisualCorrectionEnabled: (value: boolean) => {
        this.debugVisualCorrectionEnabled = value;
      },
      debugReconciliationOverrideEnabled: this.debugReconciliationOverrideEnabled,
      setDebugReconciliationOverrideEnabled: (value: boolean) => {
        this.debugReconciliationOverrideEnabled = value;
      },
      getDebugActionContext: () => this.getDebugActionContext(),
    };
  }

  setLocalPlayerDebugVisualVisible(visible: boolean, reason: string): void {
    const localPlayerEntity = this.getLocalPlayerEntity();
    this.playerModelSystem.setLocalAvatarVisible(visible);
    if (!localPlayerEntity) return;
    setInvisible(localPlayerEntity, this.stateManager, !visible);
    logSpawnDiagnosticHelper({ spawnDiagnosticLogTimes: this.spawnDiagnosticLogTimes }, 'LOCAL PLAYER VISUAL STATE', {
      entityId: localPlayerEntity.id,
      visible,
      reason,
    });
  }

  getLocalHordeTeam(): 'human' | 'vampire' {
    return this.localHordeTeam;
  }

  applyLocalHordeTeam(team: 'human' | 'vampire'): void {
    this.localHordeTeam = team;
    this.stateManager.set('lobby.localPlayer.team', team);
    this.stateManager.set('player.local.team', team);

    if (team === 'vampire') {
      this.playerModelSystem.setLocalAppearance({
        bodyColor: 0x5b2638,
        accentColor: 0xb84461,
        legColor: 0x2a1922,
      });
      this.gameHUD.setTeam('red');
    } else {
      this.playerModelSystem.setLocalAppearance({
        bodyColor: 0x2f4f7f,
        accentColor: 0x8ec5ff,
        legColor: 0x1d2538,
      });
      this.gameHUD.setTeam('blue');
    }

    this.setLocalPlayerDebugVisualVisible(true, `horde_team:${team}`);
  }

  spawnDebugWall(): void {
    const em = Engine.getEntityManager();
    if (!em) return;

    const anchor = this.getLocalSpawnAnchor();
    const entity = em.createEntity('HordeDebug_Wall', {
      position: { x: anchor.x + 3, y: 1.5, z: anchor.z + 1 },
      rotation: { x: 0, y: 0, z: 0 },
    });
    entity.addComponent({
      name: 'render',
      data: createRenderComponent('box', 0x7d6a52, { width: 3.2, height: 3, depth: 0.65 }),
    });
    entity.addComponent({
      name: 'collider',
      data: { shape: 'box', width: 3.2, height: 3, depth: 0.65, isStatic: true },
    });
    Engine.getEntityRenderer()?.syncEntity(entity);
    this.gameHUD.showNotification('Debug wall spawned', 2);
  }

  spawnDebugGoldGenerator(): void {
    const em = Engine.getEntityManager();
    if (!em) return;

    const anchor = this.getLocalSpawnAnchor();
    const entity = em.createEntity('HordeDebug_GoldGenerator', {
      position: { x: anchor.x - 3, y: 1, z: anchor.z + 1 },
      rotation: { x: 0, y: 0, z: 0 },
    });
    entity.addComponent({
      name: 'render',
      data: createRenderComponent('cylinder', 0xd4af37, { radiusTop: 0.8, radiusBottom: 1.1, height: 2, radialSegments: 6 }),
    });
    entity.addComponent({
      name: 'horde_debug_gold_generator',
      data: { goldPerSecond: 5 },
    });
    Engine.getEntityRenderer()?.syncEntity(entity);
    this.gameHUD.showNotification('Gold generator spawned (debug)', 2);
  }

  private readInitialHordeTeam(): 'human' | 'vampire' {
    const raw = this.stateManager.getRaw('lobby.localPlayer.team');
    return raw === 'vampire' ? 'vampire' : 'human';
  }

  private getLocalSpawnAnchor(): { x: number; y: number; z: number } {
    const local = this.getLocalPlayerEntity();
    if (!local) {
      return { x: 0, y: 0, z: 0 };
    }
    return local.getPosition();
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

  private resolveEntityMesh(entityId: string): THREE.Object3D | null {
    return resolveEntityMeshHelper(entityId, this.playerModelSystem);
  }

  syncAdaptiveRuntime(): void {
    const runtimePlayerId = this.getActiveRuntimePlayerId();
    if (!runtimePlayerId) return;
    this.adaptiveRuntime.syncRuntimeState({
      playerId: runtimePlayerId,
      health: this.healthSystem.getHp(runtimePlayerId),
      maxHealth: this.healthSystem.getMaxHp(runtimePlayerId),
      shield: this.healthSystem.getShield(runtimePlayerId),
      activeGameMode: this.getControllerGameMode() ?? 'freeplay',
      displayName: runtimePlayerId === ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID ? 'Freeplay' : runtimePlayerId,
    });
  }

  registerArenaSpawnPoints(kind: 'test' | 'default' | 'forest'): void {
    registerArenaSpawnPointsHelper({
      spawnSystem: this.spawnSystem,
      scriptedLevelSystem: this.scriptedLevelSystem,
      weaponSystem: this.weaponSystem,
      inventorySystem: this.inventorySystem,
      prefabSystem: this.prefabSystem,
      healthSystem: this.healthSystem,
    }, kind);
  }

  private getControllerGameMode(): string | null {
    return getControllerGameModeHelper();
  }

  registerScriptedSpawnPoints(levelId: string): { x: number; y: number; z: number } {
    return registerScriptedSpawnPointsHelper({
      spawnSystem: this.spawnSystem,
      scriptedLevelSystem: this.scriptedLevelSystem,
      weaponSystem: this.weaponSystem,
      inventorySystem: this.inventorySystem,
      prefabSystem: this.prefabSystem,
      healthSystem: this.healthSystem,
    }, levelId);
  }

  restoreRuntimeSnapshot(snapshot: unknown, syncEditorPrefabLibrary: () => void): void {
    restoreRuntimeSnapshotHelper({
      spawnSystem: this.spawnSystem,
      scriptedLevelSystem: this.scriptedLevelSystem,
      weaponSystem: this.weaponSystem,
      inventorySystem: this.inventorySystem,
      prefabSystem: this.prefabSystem,
      healthSystem: this.healthSystem,
    }, snapshot, syncEditorPrefabLibrary);
  }

  isEditorEditableEntity(entity: { type: string; hasComponent(name: string): boolean }): boolean {
    return isEditorEditableEntityHelper(entity);
  }

  buildMatchLevel(sessionId: string, map = 'forest_arena'): THREE.Group {
    return buildMatchLevelHelper({
      scriptedLevelSystem: this.scriptedLevelSystem,
      setActiveMapCollisionLayout: (layout, id) => this.setActiveMapCollisionLayout(layout, id),
      buildForestArena: (id) => this.buildForestArena(id),
      buildFlatTestMap: (id) => this.buildFlatTestMap(id),
      buildRTSTestMap: (id) => this.buildRTSTestMap(id),
      buildHordeArena: (id) => this.buildHordeArena(id),
    }, sessionId, map);
  }

  buildMinimalTestArena(sessionId: string): THREE.Group {
    return buildMinimalTestArenaHelper(this.getLevelBuilderContext(), sessionId);
  }

  buildFlatTestMap(sessionId: string, includeGround = true): THREE.Group {
    return buildFlatTestMapHelper(this.getLevelBuilderContext(), sessionId, includeGround);
  }

  private buildRTSTestMap(sessionId: string): THREE.Group {
    return buildRTSTestMapHelper(this.getLevelBuilderContext(), sessionId);
  }

  buildHordeArena(sessionId: string): THREE.Group {
    return buildHordeArenaHelper(this.getLevelBuilderContext(), sessionId);
  }

  private buildForestArena(sessionId: string): THREE.Group {
    return buildForestArenaHelper(this.getLevelBuilderContext(), sessionId);
  }

  private buildDefaultArena(sessionId: string): THREE.Group {
    return buildDefaultArenaHelper(this.getLevelBuilderContext(), sessionId);
  }

  private getHalfExtentsFromRenderData(renderData: Record<string, unknown> | undefined): { x: number; y: number; z: number } {
    return getHalfExtentsFromRenderDataHelper(renderData);
  }

  private hashSeed(str: string): number {
    let hash = 5381;
    for (let index = 0; index < str.length; index += 1) hash = ((hash << 5) + hash) ^ str.charCodeAt(index);
    return hash >>> 0;
  }
}
