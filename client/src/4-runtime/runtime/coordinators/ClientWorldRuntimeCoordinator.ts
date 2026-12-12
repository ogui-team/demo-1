import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getCamera } from '@engine/2-systems/render/Camera';
import { onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { levelClock } from '@engine/4-runtime/runtime/foundation/LevelClock';
import { disposeWorldGroup } from './AureliaWorldResources';
// The spawn-resolver installer lives on the facade but is a WORLD concern, so it
// is imported by name rather than reached for through the namespace — and the
// namespace import above would otherwise be the only way to reach it, which is
// how a world builder ends up depending on the whole facade for one function.
import { setActiveSpawnResolver, getWeaponPresentationSystem } from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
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
import type { TerrainHeightSampler } from '../../../3-network/network/CollisionAuthoritySystem';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';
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
import { loadSettingsState, saveSettingsState } from '../../ui/SettingsPanel';
// `beginHeightMemo` is a VALUE import, unlike the `import type` lines above it.
// It opens a build-scoped cache and has to be called, not merely referenced.
import { beginHeightMemo, setWorldSeed } from './AureliaFrontierTerrain';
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
  drawCameraDebugLine as drawCameraDebugLineHelper,
  syncCameraToLocalPlayerEntity as syncCameraToLocalPlayerEntityHelper,
  syncPlayControllerToLocalRotation as syncPlayControllerToLocalRotationHelper,
  THIRD_PERSON_BOOM_DISTANCE,
  THIRD_PERSON_BOOM_HEIGHT,
} from './ClientWorldRuntimeCoordinatorCameraSync';
import { UnifiedCameraSystem } from '../../../2-systems/gameplay/modes/rts/systems/UnifiedCameraSystem';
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
  buildDriftBombClassicMapHelper,
  buildSunwellCatacombs as buildSunwellCatacombsHelper,
  createEditorGroundGroup,
  type LevelBuilderContext,
} from './ClientWorldRuntimeCoordinatorLevelBuilders';
import { publishEditorGroundCollision } from './EditorGroundCollision';
import { buildAureliaFrontierWorld } from './AureliaFrontierWorldBuilder';
import { AureliaEnvironmentController } from './AureliaEnvironmentController';
import { WeatherSystem } from '@engine/2-systems/render/weather/WeatherSystem';
import { getAtmosphericSkyControl } from '@engine/2-systems/render/sky/AtmosphericSkyControl';
import { AureliaZoneEditor } from '../../editor/AureliaZoneEditor';
import { EditorOverlayVisibility } from '../../editor/EditorOverlayVisibility';
import {
  AURELIA_SPAWN_CLEARANCE,
  getAureliaTerrainHeight,
  getAureliaWalkableSurfaceHeight,
  isAureliaWalkable,
  resolveAureliaAnchorPositions,
  enableRuntimeForestDensityCache,
  enableRuntimeTerrainHeightCache,
} from './AureliaFrontierTerrain';
import { AURELIA_STARTING_SPAWN } from '@shared/contracts';
import { disposeFoliageCardTextures } from '@engine/2-systems/render/world/FoliageCards3D';
// The floating-origin shifter, reached through its static accessor rather than
// injected: the level group has to follow every rebase, and a reference captured at
// construction would be the one the editor swaps out on mode change. See
// `applyRenderOriginToLevelGroup`.
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import { createWaypointDiscoveryState, discoverWaypoint, getDiscoveredWaypointDefs, hasDiscoveredWaypoint } from '@shared/contracts';
import type { FrontierWaypoint, WaypointDiscoveryState, FRONTIER_WAYPOINTS, PlayerRespawnAnchor } from '@shared/contracts';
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
import { readSpawnTeamFromEntity } from '../../../2-systems/gameplay/game/components/SpawnPointComponent';
import { StaticLevelHierarchyMarkers } from '../StaticLevelHierarchyMarkers';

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
  showLoadingScreen?: () => void;
}

export class ClientWorldRuntimeCoordinator {
  static readonly LOCAL_FREEPLAY_PLAYER_ID = 'local_freeplay_player';
  private static readonly LOCAL_STAND_CAMERA_OFFSET = 
    PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT;
  private static readonly LOCAL_CROUCH_CAMERA_OFFSET = 
    1.10;

  /**
   * Which parts of the frontier world build have completed.
   *
   * WHY THIS EXISTS — a launch that fails SILENTLY and in the WRONG PLACE
   * ------------------------------------------------------------------
   * A frontier launch was observed reaching `state: 'in_game'` with the world
   * fully built (the level group carries 129 top-level nodes) and with ZERO
   * entities — not even a player — while the loading overlay stayed parked at
   * "Ready 100%". No exception, no rejection, no log line.
   *
   * The scene contents prove the build completed, which places the abort
   * strictly after it. But everything after the build lives in
   * `GameLaunchCoordinator.finishAureliaFrontierLaunch`, behind a chain of
   * awaits, and nothing in that chain reports progress. `buildAureliaFrontierAsync`
   * was already the one stage that DID surface progress — it is the only reason
   * the 100% was reached at all rather than hanging at 5%.
   *
   * So this records the milestones a failure can be localised against. It does
   * not attempt to repair anything: a trace that changed the state it measured
   * would be worse than no trace, because the next reading would be of a
   * different launch.
   */
  private readonly launchTrace: string[] = [];

  /**
   * Records a launch step. Called by the build itself and, via the launch
   * coordinator's config port, by the post-build `await` chain.
   */
  markLaunchStep(step: string): void {
    this.launchTrace.push(step);
  }

  /** Read-only view of the completed launch steps, newest last. */
  getLaunchTrace(): readonly string[] {
    return [...this.launchTrace];
  }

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
  private readonly unifiedCameraSystem: UnifiedCameraSystem;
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
  private readonly showLoadingScreenFn: (() => void) | undefined;

  private activeLevelGroup: THREE.Group | null = null;
  /**
   * The floating-origin revision the level group was last offset for.
   *
   * -1 means "never", which is deliberately not a valid revision: `RenderOriginShift`
   * starts at 0, so 0 is a real state that has to be applied rather than skipped.
   */
  private levelGroupOriginRevision = -1;
  /**
   * The offset currently applied to the level group, as `group.position`.
   *
   * Needed because a rebase moves the group by a DELTA from wherever it already was, and
   * the cull centres baked onto the meshes have to be moved by the same delta. Reading
   * `originShift.getOriginX()` afresh gives the absolute value, which is only correct on
   * the first rebase.
   */
  private levelGroupOrigin = { x: 0, y: 0, z: 0 };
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
  /**
   * Resolver for the object the frontier smith's glow light parents itself to.
   *
   * Injected from bootstrap rather than constructed here, because the
   * `WeaponPresentationSystem` needs a live camera before the coordinator
   * exists. Held as a thunk so the director can resolve it lazily, and null
   * until something registers one — the glow then simply stays off instead of
   * parenting a light to nothing.
   */
  private weaponViewModelAnchorResolver: (() => THREE.Object3D | null) | null = null;

  /** Waypoint discovery state — mirrors server authoritative ledger. */
  private readonly waypointDiscoveryState: WaypointDiscoveryState = createWaypointDiscoveryState();

  // Remote-authority reconciliation is the STANDARD netcode path: without it,
  // the local player's position is never corrected from server snapshots
  // (applySnapshot preserves position, positionError is zeroed and returned),
  // freezing the local player while the server moves it. Default ON; the
  // debug console can still toggle it for experiments.
  //
  // THE FIRST TWO ARE ONE SWITCH. This pair already cost a session, because
  // they read like independent experiments and are not: turning the first one
  // on only makes `applyAuthoritativeSnapshot` ARM `runtime.positionError` and
  // warn about the drift — the only code that ever APPLIES that error to the
  // entity is `applyPositionErrorDecay`, whose first statement is
  // `if (!context.visualCorrectionEnabled) return`.
  //
  // So `false` below does not "turn off a cosmetic effect". It leaves the
  // arming half live and the applying half dead: `positionErrorDecayRemaining`
  // is never decremented (it is re-armed to 100 ms on every snapshot), the
  // entity never moves, `correctionDistance` is recomputed each snapshot from
  // that frozen entity, and `[PERF_WARNING] Physics Desync Detected` fires on
  // its 8-frame streak for the entire session at a constant value — a warning
  // about work the gate will never do. Reported from a two-client playtest as
  // `correctionDistance ≈ 2.200` against a 0.05 threshold that never closed,
  // and reproduced end to end by
  // `test/network/VisualCorrectionConvergence.test.ts`.
  //
  // If a genuinely separated pair is ever needed again, the guard has to move
  // with it: while visual correction is off, the drift warning must not fire
  // either, because a warning nobody can act on is how this stayed invisible.
  private debugLocalReconciliationEnabled = true;
  private debugVisualCorrectionEnabled = true;
  private debugReconciliationOverrideEnabled = false;
  private readonly spawnDiagnosticLogTimes = new Map<string, number>();
  private readonly runtimeDisposers: Array<() => void> = [];
  private readonly playerPossessionService: PlayerPossessionService;
  private readonly globalWorldLightManager: GlobalWorldLightManager;
  private readonly mapGeneratorCleanupService: MapGeneratorCleanupService;
  private readonly staticLevelHierarchyMarkers: StaticLevelHierarchyMarkers;
  /**
   * Owns the world's lights and fog. The engine's global light/fog setters
   * cannot reach them because the the world world builder creates its own.
   */
  private readonly environmentController = new AureliaEnvironmentController();
  // NO sky coordinator here. The atmospheric sky is owned by
  // `startAtmosphericSky` (RuntimeOverlayCoordinator), which wires the dome
  // TOGETHER with its world-lighting tandem, weather, time-of-day and
  // night-sky reporting — the two halves of the atmosphere are one feature and
  // one writer. This coordinator used to construct a second, RAW coordinator
  // with its construction-time defaults and no time-of-day ever set, and two
  // domes in one scene meant the unwired one's black shader won. The sky's
  // default-on/off gate lives there, next to the day/night stand-down.
  /**
   * Viewport-local precipitation (rain / snow). Created per the world build and
   * disposed with the level, so weather never survives a world teardown and
   * never paints over the menu or another map.
   */
  private weatherSystem: WeatherSystem | null = null;
  private weatherDisposer: (() => void) | null = null;
  /**
   * When true, the hub level stays mounted between sessions instead of being
   * torn down on every mode switch. Weather, sky and chat keep running while
   * players join and leave.
   */
  private persistentHubActive = false;
  /**
   * Cancellation for the in-flight frontier/hub build, if any.
   * `clearActiveLevel` aborts it: a build the user has left must unwind at
   * its next stage checkpoint instead of mounting a world nobody is in.
   */
  private frontierBuildAbort: AbortController | null = null;
  /**
   * Projects the world's authored zones into the ECS as editable entities with
   * ground rings, so a zone can be selected, moved, and re-tuned without
   * editing the zone table by hand.
   */
  private readonly zoneEditor: AureliaZoneEditor;
  /**
   * Keeps the authoring overlays (zone rings, spawner gizmos) out of the way
   * while the game is being played.
   *
   * Owned here rather than in the world builder or the zone editor because both
   * of those are torn down and rebuilt on every editor/play cycle, and a
   * subscription that lives in a rebuilt object is a subscription that
   * accumulates one dead listener per cycle. This coordinator is constructed
   * once per page load, so the listener is registered once and lives as long as
   * the world does.
   */
  private readonly editorOverlayVisibility: EditorOverlayVisibility;

  private pendingPlayLightingFallbackRequired = false;

  constructor(config: ClientWorldRuntimeCoordinatorConfig) {
    if (typeof window !== "undefined") {
      // The `window.__atmosphericSky` debug handle is gone with the second
      // coordinator: it pointed at the UNWIRED one, so anyone reaching for it
      // was reading a dome that had no time-of-day and was not the one on
      // screen. A debug handle that points at the wrong object is worse than
      // no handle at all.
    }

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
    this.showLoadingScreenFn = config.showLoadingScreen;
    this.playerPossessionService = new PlayerPossessionService({
      networkSyncSystem: this.networkSyncSystem,
      getMapRootNode: () => this.activeLevelGroup,
      // The editor→play handoff writes the spawn through `forceLocalState`,
      // which only touches the entity store. The kernel buffer that actually
      // places the player's mesh needs the same seed, or possession leaves the
      // pawn at the world origin. Same reason as
      // `syncLocalPlayerToAuthoritativeSpawn`: two stores, one fact.
      syncKernelPlayerPosition: (playerId, position) => {
        this.kernelBridge?.setPlayerPosition?.(playerId, position);
      },
      getLocalPlayerId: () => this.getActiveRuntimePlayerId(),
    });
    this.globalWorldLightManager = new GlobalWorldLightManager({
      getScene: () => Engine.getEngineScene(),
    });
    this.mapGeneratorCleanupService = new MapGeneratorCleanupService({
      getEntityManager: () => Engine.getEntityManager(),
      worldObjectAuthorityService: this.worldObjectAuthorityService,
    });
    this.zoneEditor = new AureliaZoneEditor({
      getEntityManager: () => Engine.getEntityManager() as never,
      getScene: () => Engine.getEngineScene(),
      // The hierarchy panel rebuilds from the entity manager, so a zone
      // appearing or disappearing has to be announced or the row list goes
      // stale until the next unrelated refresh.
      notifyHierarchyChanged: () => gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', {
        source: 'aurelia-zone-editor',
      }),
    });
    this.editorOverlayVisibility = new EditorOverlayVisibility({
      getScene: () => Engine.getEngineScene(),
      isPlayMode: () => Engine.isEngineInPlayMode(),
    });
    // Registered right here, once. `runtimeDisposers` is drained LIFO by
    // `dispose()`, which the outer `TeardownRegistry` drives, so the listener
    // cannot outlive the coordinator.
    //
    // `Engine.getModeManger` is spelled without the second `a` in the API. That
    // is not a typo I am reproducing by accident — it is the existing exported
    // name, and calling the correctly-spelled one would be a type error rather
    // than a fix.
    const modeManager = Engine.getModeManger?.() ?? null;
    if (modeManager) {
      const detachEditorOverlays = this.editorOverlayVisibility.attach(modeManager);
      this.runtimeDisposers.push(detachEditorOverlays);
    } else {
      // No mode manager means no mode CHANGES, so the initial apply is the only
      // one that will ever happen. Say so: silently doing nothing would leave a
      // client that is in play mode showing the overlays for the whole session
      // and give a reader nothing to diagnose.
      console.warn(
        '[EditorOverlays] No mode manager bound; overlays will follow the mode only at startup.',
      );
      this.editorOverlayVisibility.apply();
    }
    this.staticLevelHierarchyMarkers = new StaticLevelHierarchyMarkers({
      getEntityManager: () => Engine.getEntityManager(),
      notifyHierarchyChanged: () => gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', {
        source: 'static-level-markers',
      }),
      // Nest category markers under their level marker so the Scene Hierarchy
      // renders `Level` > `Trees`/`Rocks`/... instead of a flat sibling list.
      reparentEntity: (entityId, parentId) => {
        Engine.getSceneGraph()?.reparent(entityId, parentId);
      },
    });

    // Install the player spawn resolver BEFORE the local player is spawned.
    // The answer (the starting-spawn point plus the analytic surface height) is
    // pure data about (x, z) and needs no world geometry, so it is safe to
    // register here rather than gating it behind the async world build. Without
    // it, findSpawnPosition's base falls to { x: 0, y: 1, z: 0 } — the keep
    // centre — and the player spawns in the wrong place until a later pass
    // (noclip / a respawn / the server correction) relocates them.
    this.registerAureliaSpawnPoints();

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
    const handleMultiplayerGameStart = async (_data: { map?: string; sessionId?: string; mode?: string }) => {
      // THE LAUNCH ALREADY OWNS THIS WORLD — DO NOT CLEAR IT.
      //
      // The playOnline frontier/hub path builds and mounts the world BEFORE it
      // connects (`preserveActiveWorld`). By the time GAME_START arrives the
      // level is already live, so clearing it here removes the world the player
      // is standing in (the "loads into the skybox / map is gone" bug) and
      // `runMultiplayerMatchLaunch` skips its rebuild for the same reason, so
      // nothing brings it back. Only clear when no level group is mounted yet
      // (the server-browser path, where `runMultiplayerMatchLaunch` owns the
      // build and paints the overlay from here).
      const activeGroup = this.activeLevelGroup;
      if (activeGroup !== null && activeGroup.children.length > 0) {
        return;
      }
      // Leaving the persistent hub: allow the level and player state to be
      // torn down. Without this, clearActiveLevel and hardResetRuntimeState
      // return early and the previous hub's blue background, sword and pill
      // stay on screen through the multiplayer build.
      this.persistentHubActive = false;
      // Paint the loading overlay immediately so the player never sees the
      // empty scene (blue background, sword, pill) during the sync-gate/build gap.
      this.showLoadingScreenFn?.();
      this.clearActiveLevel();
      // Player models (sword, pill, avatar) are NOT part of the level group, so
      // clearActiveLevel leaves them on screen. Drop them now so the player never
      // sees the previous session's held items during the sync-gate/build gap.
      this.playerModelSystem.clearAll();
      return;
    };

    this.mpClient.on('game_start', handleMultiplayerGameStart);
    this.runtimeDisposers.push(() => this.mpClient.off('game_start', handleMultiplayerGameStart));

    this.networkSyncSystem.setLocalReconciliationEnabled(this.debugLocalReconciliationEnabled);
    this.networkSyncSystem.setVisualCorrectionEnabled(this.debugVisualCorrectionEnabled);
    this.networkSyncSystem.setReconciliationOverrideEnabled(this.debugReconciliationOverrideEnabled);

    // ── M6: Unified camera (RTS ↔ third-person) ─────────────────────────────
    // Owns the camera in third-person and hybrid modes. RTS mode is owned by
    // RTSGamemodeOrchestrator (which constructs its own UnifiedCameraSystem in
    // 'rts' mode). This instance handles third-person boom and hybrid
    // zones; bounds are unused in those modes but required by the constructor.
    this.unifiedCameraSystem = new UnifiedCameraSystem({
      bounds: { minX: -1024, minZ: -1024, maxX: 1024, maxZ: 1024 },
      settings: { boomDistance: loadSettingsState().cameraBoomDistance },
    });
    this.unifiedCameraSystem.setTerrainHeightProvider(() => 0);
  }

  update(dt: number): void {

    // Every frame, ahead of everything else: a level group that is one frame behind
    // the origin is a visible pop, and this is a revision compare in the common case.
    this.applyRenderOriginToLevelGroup();

    // M6: pump the unified camera for third-person / hybrid modes every frame.
    const cameraMode = this.resolveLocalCameraMode();
    const isThirdPerson = cameraMode === 'thirdperson' || cameraMode === 'hybrid';

    // In third-person / hybrid the local avatar body is visible and the
    // first-person weapon view model is hidden. In first-person it is the
    // reverse: the body stays hidden (unless free-look is active) and the
    // weapon view model is shown.
    //
    // WHICH of the two is drawn is decided AFTER the camera has moved, from the
    // boom length the camera was actually placed with (`getBoomBlend`), not from
    // the settings enum. The smooth zoom passes through first person on its way
    // out, and a visibility flag read before that move would draw the avatar at
    // the camera's near plane for the frames in between.
    const weaponPresentation = getWeaponPresentationSystem();
    if (weaponPresentation) {
      // ADS owns the zoom target; the camera owns the smoothing.
      this.unifiedCameraSystem.setAds(weaponPresentation.isAdsActive());
    }

    if (isThirdPerson) {
      const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
      const localEntity = this.getLocalPlayerEntity();
      const playerPosition = localTransform?.position ?? localEntity?.getPosition();
      const playViewRotation = Engine.getPlayController()?.getViewRotation();
      if (playerPosition && playViewRotation) {
        this.unifiedCameraSystem.update(dt, playerPosition, playViewRotation);
      }
    }

    const firstPersonView = !isThirdPerson || this.unifiedCameraSystem.getBoomBlend() <= 0.35;
    this.playerModelSystem?.setLocalAvatarVisible(!firstPersonView);
    if (weaponPresentation) weaponPresentation.setViewModelVisible(firstPersonView);

    if (!this.pendingMultiplayerHordeAutostart) return;

    this.multiplayerHordeAutostartAccumulator += Math.max(0, dt);
    if (this.multiplayerHordeAutostartAccumulator <= 0) return;

    this.pendingMultiplayerHordeAutostart = false;
    this.multiplayerHordeAutostartAccumulator = 0;
    this.tryStartHordeEncounter();
  }

  /**
   * Keep the static level group in the same space as everything else the rebase moves.
   *
   * THE BUG THIS FIXES
   * -----------------
   * The floating origin works by subtracting the origin from the CAMERA inside the render
   * window (`RenderOriginShift.beginRenderFrame`) and restoring it afterwards. Three
   * consumers follow it into render space: the camera, the entity meshes (via the
   * kernel's render-space `syncMeshes`), and the streamed terrain chunks
   * (`TerrainChunkScheduler` re-applies on `originShift.revision`).
   *
   * The STATIC level group did not. It is built once, with its vertices in absolute
   * world coordinates — the the world heightfield is a single baked mesh spanning
   * +/-512 m — and `activeLevelGroup` was only ever mounted and unmounted, never
   * offset. So after the first rebase past the 256 m band the player was drawn over
   * world origin while the world stayed where it was. Three symptoms, one cause:
   *
   *  - you are teleported into the middle of the citadel, which is exactly where world
   *    origin is, while your logical position never changed;
   *  - the ground appears to drop away, because the camera has moved and it has not;
   *  - trees and props vanish at particular camera angles, because their bounding
   *    spheres are world-space while the camera sits at render-space ~0, so which
   *    batches fall outside the frustum depends on where you are looking.
   *
   * It is a no-op until the first rebase, which is why it looks like spawn works and
   * then stops working once you have walked far enough.
   *
   * WHY THE WHOLE GROUP AND NOT THE TERRAIN MESH
   * --------------------------------------------
   * The group holds the terrain, the ocean plane, the roads, the instanced tree and
   * rock batches and every settlement. Offsetting one child would leave the others
   * behind, and the instanced batches are the ones with the wrong bounds. One
   * transform on the parent fixes all of them together, and it costs one comparison
   * per frame plus one write per rebase.
   *
   * `revision` is the guard rather than a distance check: it changes only on an actual
   * rebase, so this is inert on every other frame and cannot drift against the
   * shifter's own idea of where the origin is.
   */
  private applyRenderOriginToLevelGroup(): void {
    const group = this.activeLevelGroup;
    if (group === null) return;
    const originShift = OriginRebaseSystem.currentOriginShift();
    if (originShift === null) return;
    if (originShift.revision === this.levelGroupOriginRevision) return;

    const previous = this.levelGroupOrigin;
    this.levelGroupOriginRevision = originShift.revision;
    const ox = -originShift.getOriginX();
    const oy = -originShift.getOriginY();
    const oz = -originShift.getOriginZ();
    group.position.set(ox, oy, oz);
    this.levelGroupOrigin = { x: ox, y: oy, z: oz };

    // THE CULL CENTRES HAVE TO MOVE WITH THE GEOMETRY.
    //
    // `WorldInstancedProps` bakes `userData.cullCenter` from build-time world
    // coordinates, and `CullingSystem` compares the camera against it as an
    // override in place of the bounding-sphere centre. Those centres are data on the
    // mesh, not part of its transform, so moving the parent does NOT move them — and
    // this is the second half of the bug the parent offset fixes.
    //
    // With the group shifted and the centres left behind, the distance test compares a
    // render-space camera (~0 after a rebase) against world-space centres spread over
    // +/-512 m. The two disagree about where everything is, so batches that are plainly
    // in front of you fail the test and the whole scene — terrain, treeline, mountains —
    // disappears at once, which is what "all objects vanish" looks like. Applying the
    // DELTA rather than the absolute value keeps this correct across consecutive
    // rebases: storing the offset and re-deriving from the previous one would
    // accumulate, and reading `cullCenter` as if it were still in world space is the
    // bug.
    const dx = ox - previous.x;
    const dy = oy - previous.y;
    const dz = oz - previous.z;
    if (dx === 0 && dy === 0 && dz === 0) return;

    group.traverse((object) => {
      const centre = (object as THREE.Object3D).userData?.cullCenter as
        | { x?: number; y?: number; z?: number }
        | undefined;
      if (centre === undefined) return;
      // A malformed centre is left exactly as it is. `CullingSystem` already ignores a
      // non-finite one rather than reading it as the origin, so repairing it here would
      // be inventing data the builder never produced.
      if (typeof centre.x !== 'number' || typeof centre.y !== 'number' || typeof centre.z !== 'number') return;
      centre.x += dx;
      centre.y += dy;
      centre.z += dz;
    });
  }

  setScriptedLevelSystem(scriptedLevelSystem: ScriptedLevelSystem | null): void {
    this.scriptedLevelSystem = scriptedLevelSystem;
  }

  setStopInputSending(handler: () => void): void {
    this.stopInputSending = handler;
  }

  dispose(): void {
    this.uninstallWeatherSystem();
    // No sky teardown here: the sky belongs to `startAtmosphericSky`, and its
    // disposer is the overlay coordinator's. Tearing down a coordinator this
    // class no longer owns would dispose the dome out from under the writer
    // that still drives it.

    // M6: tear down the unified camera system.
    this.unifiedCameraSystem.dispose();

    while (this.runtimeDisposers.length > 0) {
      this.runtimeDisposers.pop()?.();
    }
    this.debugConsoleManager?.destroy();
    this.debugConsoleManager = null;
    this.destroyDebugWeaponEntity();
    this.playerPossessionService.dispose();
    this.staticLevelHierarchyMarkers.clearAll();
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

  /**
   * Surfaces a transient HUD message on behalf of a bound port.
   *
   * The frontier director points its `notify` callbacks (alchemy outcomes,
   * bounty payouts, cloak refusals) at `worldRuntime.showNotification?.(...)`.
   * No such method existed, so the optional call swallowed the call and every
   * one of those messages was dropped without a trace — the smith reported a
   * successful enhancement to nobody.
   *
   * This is the same path the coordinator already uses internally for the
   * horde announcement, exposed once rather than re-implemented, so the HUD
   * remains the single owner of message presentation.
   */
  showNotification(message: string, seconds: number): void {
    this.gameHUD.showNotification(message, seconds);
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
    const candidates = entities.filter((entity) => {
      const typeLower = (entity.type ?? '').toLowerCase();
      // Legacy possession capsules are never authored spawn points.
      if (typeLower === 'editorplayermarker' || entity.hasComponent('editorPlayerMarker')) return false;
      if (typeLower === 'playerspawnpoint' || typeLower === 'prefab_playerspawnpoint') return true;

      const prefabData = entity.getComponent('prefab')?.data as { metadata?: { gameplay?: { markerType?: unknown } } } | undefined;
      const markerType = prefabData?.metadata?.gameplay?.markerType;
      return typeof markerType === 'string' && markerType.includes('spawn');
    });
    if (candidates.length === 0) return null;

    // A disabled or team-restricted marker must not win the pinned spawn.
    const activeMode = getControllerGameModeHelper();
    const eligible = candidates.filter((entity) => {
      const data = entity.getComponent('spawnPoint')?.data as {
        enabled?: unknown;
        modeFilter?: unknown;
        team?: unknown;
      } | undefined;
      if (data?.enabled === false) return false;
      // Bind before testing: `Array.isArray(data?.modeFilter)` narrows the
      // filter value, not `data`, so `data.modeFilter` stayed possibly-undefined.
      const modeFilter = data?.modeFilter;
      if (Array.isArray(modeFilter) && modeFilter.length > 0) {
        const modes = modeFilter.map((mode) => String(mode).toLowerCase());
        if (!modes.includes(String(activeMode ?? '').toLowerCase())) return false;
      }
      return true;
    });

    // Prefer a neutral marker; a team-specific one is only used when the mode
    // has no neutral spawn authored.
    const resolved = eligible.length > 0 ? eligible : candidates;
    const marker = resolved.find((entity) => readSpawnTeamFromEntity(entity) === 'neutral') ?? resolved[0];
    const localPosition = marker.getPosition();
    const worldPosition = Engine.getSceneGraph()?.getWorldTransform(marker.id)?.position ?? localPosition;
    // Preserve the marker's authored world Y. Launch-time ground validation adds
    // standing clearance, while clamping here can hide a real hierarchy offset.
    return { x: worldPosition.x, y: worldPosition.y, z: worldPosition.z };
  }

  /**
   * Registers every placed spawn marker entity with the SpawnSystem, keeping
   * its authored team in the spawn tags so mode code can select by team.
   * Returns how many markers were registered.
   */
  registerPlacedSpawnMarkers(activeMode?: string | null): number {
    const entities = Engine.getEntityManager()?.getEntities() ?? [];
    let registered = 0;

    for (const entity of entities) {
      if (entity.hasComponent('editorPlayerMarker')) continue;
      const hasSpawnComponent = entity.hasComponent('spawnPoint');
      const typeLower = (entity.type ?? '').toLowerCase();
      const prefabData = entity.getComponent('prefab')?.data as {
        tags?: unknown;
        metadata?: { gameplay?: { markerType?: unknown } };
      } | undefined;
      const markerType = prefabData?.metadata?.gameplay?.markerType;
      const isSpawnMarker = hasSpawnComponent
        || typeLower.includes('spawnpoint')
        || typeLower.includes('spawn_point')
        || (typeof markerType === 'string' && markerType.includes('spawn'));
      if (!isSpawnMarker) continue;

      const data = entity.getComponent('spawnPoint')?.data as {
        enabled?: unknown;
        weight?: unknown;
        radius?: unknown;
        modeFilter?: unknown;
      } | undefined;
      if (data?.enabled === false) continue;

      // Bind before testing: `Array.isArray(data?.modeFilter)` narrows the
      // filter value, not `data`, so `data.modeFilter` stayed possibly-undefined.
      const rawModeFilter = data?.modeFilter;
      const modeFilter = Array.isArray(rawModeFilter) ? rawModeFilter : [];
      if (modeFilter.length > 0) {
        const modes = modeFilter.map((mode) => String(mode).toLowerCase());
        if (!modes.includes(String(activeMode ?? getControllerGameModeHelper() ?? '').toLowerCase())) {
          continue;
        }
      }

      const team = readSpawnTeamFromEntity(entity);
      const worldTransform = Engine.getSceneGraph()?.getWorldTransform(entity.id);
      const position = worldTransform?.position ?? entity.getPosition();
      const weight = typeof data?.weight === 'number' && Number.isFinite(data.weight) ? data.weight : 1;
      const radius = typeof data?.radius === 'number' && Number.isFinite(data.radius) ? data.radius : 1.5;

      this.spawnSystem.registerSpawnPoint({
        id: `placed_${entity.id}`,
        position: { x: position.x, y: position.y, z: position.z },
        weight,
        radius,
        tags: team === 'neutral' ? ['player', 'spawn'] : ['player', 'spawn', team],
      });
      registered += 1;
    }

    if (registered > 0) {
      console.info('[ClientWorldRuntime] Registered placed spawn markers', { registered, activeMode: activeMode ?? null });
    }
    return registered;
  }

  /**
   * The default world's ground surface, for callers that must rebuild it.
   *
   * One function, two callers: `WorldBuildService.restoreAuthoredGroundIfMissing`,
   * which runs after BOTH the play-mode scene rebuild and the editor restore.
   * The editor preview and play mode therefore render the SAME terrain, built by
   * the same function — see `createEditorGroundGroup`'s docblock for why that
   * matters.
   *
   * Whoever builds the surface also publishes it as the collision floor. That is
   * not a side effect bolted on: the play path installs a collision LAYOUT, and a
   * layout is a table entry baked for a different map (28 m arena, walls at
   * ±14 m) while this world is 500 m of authored ground. See
   * `publishEditorGroundCollision` for what that did to the player.
   */
  createDefaultGroundGroup(): THREE.Group {
    const group = createEditorGroundGroup();
    publishEditorGroundCollision(this.collisionAuthoritySystem, group);
    return group;
  }

  setActiveLevelGroup(group: THREE.Group | null): void {
    const engineScene = Engine.getEngineScene();
    // Detach the previous level group from the scene so it cannot linger and
    // double-render (e.g. duplicate ground planes after play-mode entry).
    if (this.activeLevelGroup && this.activeLevelGroup !== group) {
      this.staticLevelHierarchyMarkers.clearLevelGroup(this.activeLevelGroup);
      if (engineScene) {
        engineScene.remove(this.activeLevelGroup);
      }
    }
    // A NEW group starts un-offset, so the cached revision must not be allowed to
    // suppress the first application. -1 is not a reachable revision. The offset goes
    // back to zero with it, because this group's cull centres are baked in build-time
    // world coordinates and have had no delta applied yet.
    const previous = this.levelGroupOrigin;
    this.levelGroupOriginRevision = -1;
    this.levelGroupOrigin = { x: 0, y: 0, z: 0 };
    // CRITICAL: reset the group's actual position AND undo the cullCenter shifts
    // accumulated during the previous play session. `applyRenderOriginToLevelGroup`
    // walked every object and shifted `userData.cullCenter` by `-origin`; without
    // undoing that here, centres remain at (world - origin) after play→editor.
    // CullingSystem then renders bounding spheres at wrong positions, causing
    // objects to appear displaced (e.g. at Y=270 above the ground) and making
    // them unselectable because the selection raycast misses the wrong bounds.
    if (group) {
      group.position.set(0, 0, 0);
      const dx = -previous.x;
      const dy = -previous.y;
      const dz = -previous.z;
      if (dx !== 0 || dy !== 0 || dz !== 0) {
        group.traverse((object) => {
          const centre = object.userData?.cullCenter;
          if (centre && typeof centre.x === 'number' && typeof centre.y === 'number' && typeof centre.z === 'number') {
            centre.x += dx;
            centre.y += dy;
            centre.z += dz;
          }
        });
      }
    }
    this.activeLevelGroup = group;
    // Ensure the level group is mounted to the engine scene so it renders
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

    // A hard runtime reset clears the whole EntityManager. Re-registering here
    // guarantees the static-level hierarchy markers exist for whichever level
    // ends up active, regardless of the build/reset ordering of the caller.
    this.staticLevelHierarchyMarkers.registerLevelGroup(group);
  }

  setActiveMapCollisionLayout(mapId: string, sessionId: string): void {
    this.collisionAuthoritySystem.setStaticLayout(mapId, sessionId);
  }

  syncCollisionAuthorityDynamicCollider(authorityId: string, localEntityId: string): void {
    this.worldObjectAuthorityService.syncDynamicCollider(authorityId, localEntityId);
  }

  /**
   * Rebuild the navigation grid from the collider entities currently in the
   * scene.
   *
   * Public so the editor -> play resume path can call it at the right moment.
   * The grid is derived state: it is a rasterisation of every `collider`
   * component in the entity manager, so it is only valid for the collider set
   * that existed when it was built. `applyActiveWorldBuffer` destroys and
   * recreates those entities, which silently invalidates the grid — it keeps
   * marking the previous session's buildings as solid, including the cell the
   * player is standing in. Rebuilding is cheap (one pass over the entities)
   * and must always be the LAST step of a world restore.
   */
  rebuildNavMesh(): void {
    this.pathfindingSystem.rebuildNavMesh();
  }

  /**
   * Drive the world's lighting and atmosphere.
   *
   * Exposed so the admin panel's environment sliders act on the world the
   * player is actually looking at. `visibilityMeters` is the distance at which
   * fog becomes opaque, which is the anti-sniping control: dropping it to ~50
   * hides distant enemies behind weather rather than behind a rules change.
   */
  setWorldEnvironment(darkness: number, visibilityMeters: number): void {
    this.environmentController.setEnvironment(darkness, visibilityMeters);
  }

  getEnvironmentController(): AureliaEnvironmentController {
    return this.environmentController;
  }

  /**
   * Re-project the zone editor entities onto the restored scene. The resume
   * path recreates the world from the buffer, which destroys the previous zone
   * entities; without this the Scene Hierarchy would show no zones at all until
   * the next cold build.
   *
   * The `apply()` afterwards is not optional bookkeeping. `sync()` creates a
   * FRESH overlay group with the default `visible = true`, and the world is
   * rebuilt on every editor/play cycle — so it routinely appears long after the
   * mode listener last fired. Without this call a client that entered play mode
   * first and built the world second would show the rings for the whole
   * session, which is the exact bug the overlay gate exists to prevent.
   */
  resyncAureliaZoneEditor(): void {
    this.zoneEditor.sync(this.activeLevelGroup ?? undefined);
    this.editorOverlayVisibility.apply();
  }

  getAureliaZoneEditor(): AureliaZoneEditor {
    return this.zoneEditor;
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

  /**
   * Re-registers the active level group with the static-level hierarchy markers.
   *
   * The editor -> play fast path restores the world from the active world
   * buffer, which reinstates the Three.js scene graph but NOT the ECS marker
   * entities. `purgeRuntimeEntitiesForEditorRestore()` had already destroyed
   * them, and `registerLevelGroup` only runs from the cold-build mount path, so
   * the second and later P cycles came back with an almost empty hierarchy
   * (only Sky Light / Skybox / World Floor).
   *
   * The buffer restore rebuilds the group, so `activeLevelGroup` may no longer
   * be the object that is actually in the scene. Adopt the level-shaped group
   * that is really mounted, then re-register it.
   */
  reregisterStaticLevelHierarchyMarkers(): void {
    const scene = Engine.getEngineScene();
    if (!scene) return;
    const mounted = scene.children.find((child) => (
      child.name.startsWith('aurelia_frontier')
      || child.name.startsWith('forest_arena')
      || (child as THREE.Group).userData?.worldProfile === 'aurelia-frontier'
    )) as THREE.Group | undefined;
    const levelGroup = mounted ?? this.activeLevelGroup;
    if (!levelGroup) return;
    this.activeLevelGroup = levelGroup;
    this.staticLevelHierarchyMarkers.registerLevelGroup(levelGroup);
  }

  /**
   * Restores the per-world state that the editor -> play fast path skipped.
   *
   * `applyActiveWorldBuffer()` reinstates the scene graph and ECS entities but
   * not the things the COLD build derives from the level. Skipping them caused
   * two confirmed regressions on the second and later P cycles:
   *
   * 1. Black sky. `buildAureliaFrontierWorld` sets `scene.background` and
   *    `scene.fog` on the scene it builds into, but the buffer restore swaps in
   *    a freshly rebuilt scene root whose background is null. Nothing set it
   *    back, so the world rendered against the renderer clear colour.
   * 2. Enemies frozen in place with an empty A* path. The nav grid is built
   *    from the level's static colliders via `rebuildNavMesh()`, which only the
   *    cold build calls. With an empty grid, `findPath` returned [] and
   *    `isWalkableWorld` rejected every candidate, so the chase AND the
   *    edge-slide fallback both produced zero velocity.
   * 3. Player could not move after respawn. `clearActiveLevel()` calls
   *    `setTerrainHeightSampler(null)`, and the cold build is what re-installs
   *    the analytic the world heightfield. Without it the player had no ground to
   *    stand on and respawned on a default fallback position.
   */
  restoreGeneratedWorldEnvironment(): void {
    const scene = Engine.getEngineScene();
    if (!scene) return;
    // the world's authored atmosphere. Restored explicitly because the buffer
    // round-trip drops scene-level background/fog. Same colour and density the
    // world builder authors: the fog is the colour far geometry fades INTO, so a
    // fog that disagrees with the sky paints a band at the horizon.
    if (!scene.background) {
      scene.background = new THREE.Color(0x8fb5c8);
    }
    if (!scene.fog) {
      (scene as THREE.Scene & { fog?: THREE.FogExp2 }).fog = new THREE.FogExp2(0x8fb5c8, 0.009);
    }

    // Re-install the analytic terrain heightfield so movement collision, spawn
    // ground-correction, and the editor terrain pen all agree again. Both the
    // shared placement query and the collision authority need it: the first
    // for spawn ground-correction, the second for the movement floor and the
    // ocean/thicket walkability gate.
    TerrainHeightProvider.setBaseProvider(getAureliaTerrainHeight);
    this.setTerrainHeightSampler({
      sample: (x, z) => getAureliaTerrainHeight(x, z),
      isWalkable: (x, z) => isAureliaWalkable(x, z),
    });

    // Rebuild the nav grid from the restored static colliders so A* and the
    // walkability checks work again.
    this.pathfindingSystem.rebuildNavMesh();
    // The restore installed new lights and a new fog object, so the operator's
    // darkness/visibility settings have to be re-applied on top of them.
    this.environmentController.reapply();
    // The buffer restore destroyed the previous zone projections along with the
    // rest of the runtime entities, so rebuild them or the Scene Hierarchy
    // comes back with no zone rows.
    this.zoneEditor.sync(this.activeLevelGroup ?? undefined);

    this.registerAureliaSpawnPoints();
  }

  /**
   * Register the world's single player spawn point at the central meadow.
   *
   * This must be a separate, re-callable step rather than a side effect of the
   * world build. `hardResetRuntimeState` calls `spawnSystem.clearSpawnPoints()`,
   * and the cold launch runs that reset BEFORE the build — but the resume path
   * and several editor transitions run it after. When that ordering slipped,
   * the registration was wiped and `SpawnSystem.findSpawnPosition` fell through
   * to its hard-coded `{x: 0, y: 1, z: 0}` base, which is the middle of the
   * Crownspire citadel. One call, invoked from every the world launch path, keeps
   * that from recurring.
   */
  private registerAureliaSpawnPoints(): void {
    this.spawnSystem.clearSpawnPoints();
    const startX = AURELIA_STARTING_SPAWN.x;
    const startZ = AURELIA_STARTING_SPAWN.z;
    const startY = getAureliaWalkableSurfaceHeight(startX, startZ) + AURELIA_SPAWN_CLEARANCE;
    this.spawnSystem.registerSpawnPoint({
      id: 'aurelia-start',
      position: {
        x: startX,
        // The walkable SURFACE, not the bare terrain. The starting meadow has no
        // structures over it so the two agree today, but a spawn seated on bare
        // terrain anywhere a building stands would be placed inside its floor.
        y: startY,
        z: startZ,
      },
      weight: 1,
      radius: 2.4,
      tags: ['player', 'aurelia', 'aurelia_start'],
    });

    // AND the position a player with no memory is placed at.
    //
    // Registering the spawn POINT is not enough, and the difference between the
    // two is the whole bug. `findSpawnPosition` consults registered points only
    // when it is asked to, and `spawnPlayer` is called for the local player
    // WITHOUT a position — so the registered point was never consulted and the
    // fallback ran. Registering both makes the placement a property of the world
    // rather than a guess made somewhere without the terrain.
    //
    // Resolved LAZILY, from the same two numbers, because this method can be
    // called again when the world is rebuilt and the answer has to follow the
    // terrain rather than the values captured at the first call.
    //
    // Cleared on teardown by the returned disposer; leaving it installed would
    // make the next world spawn its player in the previous one's meadow.
    // `?.()` and not a bare call: the field is nullable because a world that was
    // never built never installed one, and `registerAureliaSpawnPoints` can run
    // before the first install on a cold start. A bare call here would throw on
    // exactly the path that is meant to be the safe one.
    this.clearActiveSpawnResolver?.();
    this.clearActiveSpawnResolver = setActiveSpawnResolver(() => ({
      x: AURELIA_STARTING_SPAWN.x,
      y: getAureliaWalkableSurfaceHeight(AURELIA_STARTING_SPAWN.x, AURELIA_STARTING_SPAWN.z) + AURELIA_SPAWN_CLEARANCE,
      z: AURELIA_STARTING_SPAWN.z,
    }));
  }

  /** Disposer for the installed spawn resolver. Null until one is installed. */
  private clearActiveSpawnResolver: (() => void) | null = null;

  getWorldObjectAuthorityService(): WorldObjectAuthorityService {
    return this.worldObjectAuthorityService;
  }

  getCollisionAuthoritySystem(): CollisionAuthoritySystem {
    return this.collisionAuthoritySystem;
  }

  /**
   * True when the nav grid considers this world XZ standable. This is the
   * single authority on "may the player stand here" and already encodes the
   * the world ocean, old-growth thicket, and level-barrier exclusions, so spawn
   * selection must query it rather than re-deriving the rules.
   */
  isWorldPositionWalkable(position: { x: number; y: number; z: number }): boolean {
    return this.pathfindingSystem.isWalkableWorld(position);
  }

  /**
   * Move a requested position to the nearest standable footing.
   *
   * A position inside a blocked region is a soft-lock, not a cosmetic problem:
   * `CollisionAuthoritySystem.resolveMovement` refuses the horizontal component
   * and keeps only `desiredMovement.y`, so the player can jump forever but can
   * never walk out. Both the initial spawn and the post-death respawn can land
   * in one — an anchor's authored XZ can sit inside a building footprint, and
   * the nav grid marks those cells blocked. This is the single remedy both
   * callers use so the rule can never drift between them.
   *
   * Returns the original position when nothing walkable is found nearby, and
   * never throws: a nav grid that is not built yet legitimately reports
   * everything blocked, which must degrade to today's behaviour rather than
   * abort a spawn.
   */
  findNearestWalkablePosition(
    origin: { x: number; y: number; z: number },
    maxRadius: number = 45,
  ): { x: number; y: number; z: number } {
    const isWalkable = (candidate: { x: number; y: number; z: number }): boolean => {
      try {
        if (!this.pathfindingSystem.isWalkableWorld(candidate)) return false;
        // The nav grid is the authority on REGIONS (ocean, thicket, level
        // barrier), but it is stamped from colliders on a debounce and is not
        // yet authoritative at the moment a spawn is chosen. It therefore says
        // "walkable" for a point that is inside a building.
        //
        // The collision authority is the authority on whether the player can
        // actually MOVE from here, and it is consulted on every single step.
        // Asking it too turns the soft-lock this method exists to prevent —
        // spawn inside geometry, `resolveMovement` refuses every candidate, the
        // player walks nowhere — from a possibility into something the spawn can
        // simply walk out of.
        return this.collisionAuthoritySystem.isPositionValid(
          candidate,
          PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS,
          // Static geometry only: a mob walking past must not make the spawn
          // point look blocked, or the player would be shoved around by enemies
          // that are about to move anyway.
          { includeNonDeterministic: false },
        );
      } catch {
        return true;
      }
    };

    // RE-SEAT Y ON THE INPUT POSITION TOO, not only on the ring candidates below.
    //
    // The ring search learned this lesson and wrote it down at L1174-1178 — testing a
    // ring point at the origin's altitude throws away good footing on any slope. The
    // FIRST test, the one that decides the common case, never did it: it returns the
    // origin's Y verbatim, so when the spawn XZ is already walkable (which it usually
    // is) the caller's ground-corrected Y was thrown away here.
    //
    // Which is how a player ended up inside the citadel. `validateSpawnAgainstGround`
    // probes by raycasting, and after a floating-origin rebase its WORLD-space ray
    // misses the RENDER-space terrain entirely and falls back to `y = 1`. That wrong Y
    // reached here, `isWalkable` was asked about the XZ only and said yes, and the
    // bad altitude was returned as though it had been validated.
    //
    // The surface height here is ANALYTIC (`getAureliaWalkableSurfaceHeight`), not a
    // scene raycast, so it is world-space data and needs no origin compensation. That
    // makes it the trustworthy answer even where the raycast is not.
    const originOnSurface = {
      x: origin.x,
      y: getAureliaWalkableSurfaceHeight(origin.x, origin.z) + AURELIA_SPAWN_CLEARANCE,
      z: origin.z,
    };
    if (isWalkable(originOnSurface)) return originOnSurface;

    // Widen the ring geometrically out to maxRadius. the world's blocked regions
    // (ocean west, old-growth east) span tens of metres, so a fixed short
    // search would fail on the far side of a town.
    const RING_RADII = [2, 4, 8, 12, 20, 30, 45];
    for (const radius of RING_RADII) {
      if (radius > maxRadius) break;
      const steps = Math.max(8, Math.round(radius * 2));
      for (let step = 0; step < steps; step++) {
        const angle = (step / steps) * Math.PI * 2;
        // Re-seat Y on the walkable surface BEFORE the test, not after it: the
        // offset ring point is almost certainly not at the origin's altitude, and
        // `isPositionValid` rejects a capsule whose feet are meaningfully below
        // the ground under it. Testing at the origin's height first would throw
        // away perfectly good footing on any slope for the wrong reason.
        const candidateX = origin.x + Math.cos(angle) * radius;
        const candidateZ = origin.z + Math.sin(angle) * radius;
        const candidate = {
          x: candidateX,
          y: getAureliaWalkableSurfaceHeight(candidateX, candidateZ) + AURELIA_SPAWN_CLEARANCE,
          z: candidateZ,
        };
        if (!isWalkable(candidate)) continue;
        return candidate;
      }
    }

    return { x: origin.x, y: originOnSurface.y, z: origin.z };
  }

  getWeaponSystem(): WeaponSystem {
    return this.weaponSystem;
  }

  /**
   * Registers the resolver for the held-weapon view model root.
   *
   * Exists because `FrontierAlchemySystem` parents its pooled plus-glow
   * `PointLight` to the object it is handed, and that object is now reachable
   * for the first time: the view model lives in the rendered scene instead of
   * under the (unrendered) engine camera.
   */
  setWeaponViewModelAnchorResolver(resolver: (() => THREE.Object3D | null) | null): void {
    this.weaponViewModelAnchorResolver = resolver;
  }

  /** The object the plus-glow should follow, or null when nothing is held. */
  getWeaponViewModelAnchor(): THREE.Object3D | null {
    return this.weaponViewModelAnchorResolver?.() ?? null;
  }

  getNetworkSyncSystem(): NetworkSyncSystem {
    return this.networkSyncSystem;
  }

  getHealthSystem(): HealthSystem {
    return this.healthSystem;
  }

  getWorldObjectAuthorityDiagnostics(): Record<string, unknown> {
    return this.worldObjectAuthorityService.getDiagnostics() as Record<string, unknown>;
  }

  clearActiveLevel(): void {
    // Cancel any in-flight world build first: leaving mid-load must unwind
    // the builder at its next checkpoint, not mount a level after exit.
    // (When the hub is already mounted there is no build in flight and
    // this is a no-op.)
    this.frontierBuildAbort?.abort();
    this.frontierBuildAbort = null;
    // The persistent hub stays mounted between sessions: never tear it down,
    // and keep its weather running.
    if (this.persistentHubActive) return;

    // Precipitation belongs to the level that is going away; remove it before
    // the meshes it draws on disappear so nothing keeps painting over the
    // empty scene.
    this.uninstallWeatherSystem();

    // Drop the zone projections first: their entities are `serialize: true`, so
    // a later buffer restore would otherwise stack a second set of zone rows on
    // top of the ones already restored from the snapshot.
    this.zoneEditor.clear();
    const scene = Engine.getEngineScene();
    if (scene && this.activeLevelGroup) {
      // Drop the hierarchy markers BEFORE disposing the meshes they describe,
      // otherwise the panel can render rows for geometry that is gone.
      this.staticLevelHierarchyMarkers.clearLevelGroup(this.activeLevelGroup);
      scene.remove(this.activeLevelGroup);
    }
    this.activeLevelGroup = clearActiveLevelHelper({
      activeLevelGroup: this.activeLevelGroup,
      scriptedLevelSystem: this.scriptedLevelSystem,
      collisionAuthoritySystem: this.collisionAuthoritySystem,
      unregisterStaticLevelGeometryFromCulling: (group) => this.unregisterStaticLevelGeometryFromCulling(group),
    });
    // Safety net: scripted-level paths bypass the branch above, so make sure
    // no marker row can survive a level teardown.
    this.staticLevelHierarchyMarkers.clearAll();
    // The heightfield belonged to the level that just went away. Leaving it
    // installed would give the next map the world's ground, slope limit, and
    // ocean gate, so it is always cleared with the level.
    this.setTerrainHeightSampler(null);
    TerrainHeightProvider.setActiveMesh(null);
    // The spawn resolver belonged to the level that just went away. Left
    // installed, the next world would place its player at a position derived
    // from THIS world's terrain sampler — which is already being cleared above,
    // so it would silently read whatever the fallback says and reproduce the
    // origin bug the resolver exists to fix.
    if (this.clearActiveSpawnResolver !== null) {
      this.clearActiveSpawnResolver();
      this.clearActiveSpawnResolver = null;
    }
    // Foliage card textures are a module-level cache shared by every level, so
    // without this they survived each teardown and the 1024m world's 9000
    // cards leaked a texture set on every play/leave cycle. The cache is
    // populated lazily, so the next build simply regenerates what it needs.
    disposeFoliageCardTextures();
  }

  /**
   * Route a Scene Hierarchy visibility toggle for a static level marker row to
   * the underlying level-group meshes. Returns false for non-marker entities.
   */
  setStaticLevelMarkerVisible(entityId: string, visible: boolean): boolean {
    return this.staticLevelHierarchyMarkers.setMarkerVisible(entityId, visible);
  }

  resetGameplayWorld(): void {
    // The persistent hub stays mounted: never reset its level.
    if (this.persistentHubActive) return;
    this.clearActiveLevel();
    this.spawnSystem.clearSpawnPoints();
    this.corridor2DTestSceneBootstrapped = false;
  }

  hardResetRuntimeState(reason: string, options?: { allowInGame?: boolean; preserveWorld?: boolean }): void {
    // The persistent hub stays mounted: never reset its level. Other resets
    // (player state, inventory, etc.) still run through the helper below.
    if (this.persistentHubActive) return;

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
    }, reason, { preserveWorld: options?.preserveWorld === true });
  }

  onWorldBufferApplied(): void {
    this.pendingPlayLightingFallbackRequired = !this.globalWorldLightManager.hasAuthoredSceneLights();
  }

  /**
   * Editor world restored: never create player capsules. Only purge legacy
   * EditorPlayerMarker capsules left by older builds so the authored
   * player_spawn_point remains the single spawn authority.
   */
  onEditorWorldRestored(): void {
    this.playerPossessionService.materializeEditorMarker();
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

    // The nav grid is DERIVED state: a rasterisation of the `collider`
    // components that existed when it was last built. Every level build just
    // replaced those entities, so the grid currently describes the world the
    // player just left.
    //
    // The visible consequence was the "enemies turn to face me and stand
    // still" report, and it is not obvious from the outside: `findPath` answers
    // `[]` as soon as either endpoint sits in a cell the stale grid calls
    // blocked, so the mob falls back to a straight line at the player, and the
    // per-step walkability gate then rejects every step of that line. The mob
    // keeps its facing (the visual layer always faces the player) and never
    // arrives — which reads as "the AI is broken" rather than "the map data is
    // one level old".
    //
    // `restoreGeneratedWorldEnvironment` already rebuilds for exactly this
    // reason (see its comment list); this is the same obligation for every
    // other level path, and one pass over the entities is cheap.
    this.rebuildNavMesh();

    this.networkSyncSystem.reconcile(`scene_load_complete:${reason}`);
    this.networkSyncSystem.syncTransform(`scene_load_complete:${reason}`);
    this.playerModelSystem.syncVisualTransformsNow();
  }

  registerStaticLevelGeometryForCulling(group: THREE.Group): void {
    const culling = Engine.getCullingSystem();
    if (!culling) return;
    group.traverse((object) => {
      // InstancedMeshes already carry their own cull data (cullCenter,
      // cullRadius, cullMaxDistance, frustumCulled=true) baked by
      // AureliaInstancedProps.build(). Registering them again creates
      // redundant cull entries that the CullingSystem processes every pass
      // (every 0.1s), multiplying the entry count by ~23 and costing
      // milliseconds per frame. Skip them — three.js's own frustum test
      // plus the per-object cullMaxDistance already handles them.
      if (object instanceof THREE.InstancedMesh) return;
      if (object instanceof THREE.Mesh) {
        const registrationId = `static_level:${group.uuid}:${object.uuid}`;
        object.userData.cullingRegistrationId = registrationId;
        culling.registerForCulling(object, registrationId, 'render');
      } else if (object instanceof THREE.Sprite && typeof object.userData.cullMaxDistance === 'number') {
        const registrationId = `static_level:${group.uuid}:${object.uuid}`;
        object.userData.cullingRegistrationId = registrationId;
        culling.registerForCulling(object, registrationId, 'render');
      }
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
    // Capture the camera and remove runtime pawns before resetting bindings.
    const result = this.playerPossessionService.releaseToEditorMode();
    const cleanupContext: EditorTransitionRuntimeResetContext = {
      stopInputSending: () => this.stopInputSending(),
      localPlayerBootstrapCoordinator: this.localPlayerBootstrapCoordinator,
      playerModelSystem: this.playerModelSystem,
      globalWorldLightManager: this.globalWorldLightManager,
      setPendingPlayLightingFallbackRequired: (value) => { this.pendingPlayLightingFallbackRequired = value; },
      cleanupGeneratedMapArtifacts: (reason) => this.cleanupGeneratedMapArtifacts(reason),
      collisionAuthoritySystem: this.collisionAuthoritySystem,
      networkSyncSystem: this.networkSyncSystem,
      vfxMaker: this.vfxMaker,
      gameBus,
    };
    // A missing pawn can still leave a stale controller/network player binding.
    cleanupEditorTransitionRuntimeStateHelper(cleanupContext);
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

  /**
   * Grant the fireball to a player who has just picked up the tome.
   *
   * IT USED TO BE A NO-OP. The body was `this.ensurePlayerRuntimeState(playerId)`
   * — the one thing in this class that is already guaranteed to have run, because
   * the player exists in order to hold the item. So the call read as a grant, was
   * wired to the right event, and did nothing at all: the pickup path was
   * complete, the tag never arrived, and `ability_fireball`'s `requiredTags` gate
   * silently refused every cast. A function whose name promises one thing and
   * whose body does another is the §3 "field that lies" shape, with the added
   * property that it lies to every reader who trusts the name.
   *
   * What it does now is the tag, and only the tag. The ABILITY half needs no
   * granting at all: the tome is what arms it. `AbilitySystem._rebuildArmed` walks
   * the equipped Spellbook slot and puts `ability_fireball` on the primary arm,
   * and that happens inside `syncItemGrants`, which the pickup path already calls
   * through `gasBridge.onPickup`. So the tag is the missing half, and granting it
   * from here rather than from the item store keeps the two halves from needing a
   * third owner.
   *
   * Idempotent: `addConditionTag` is a set insert, so a second tome adds nothing
   * and the tag is never double-held.
   */
  grantFireball(playerId: string): void {
    this.ensurePlayerRuntimeState(playerId);
    // Membership-only check: a null ability system means the GAS is not wired
    // yet, and granting into a null is the crash this whole path exists to avoid.
    const abilitySystem = this.abilitySystem;
    if (!abilitySystem) {
      console.warn('[ClientWorldRuntimeCoordinator] grantFireball: no ability system, tag not granted');
      return;
    }
    abilitySystem.addConditionTag(playerId, 'HasFireball');
  }

  runDebugBootSequence(): void {
    runClientDebugBootSequence(this.getDebugActionContext());
  }

  destroyDebugWeaponEntity(): void {
    if (!this.debugWeaponEntityId) return;
    Engine.getEntityManager()?.destroyEntity(this.debugWeaponEntityId);
    this.debugWeaponEntityId = null;
  }

  /**
   * Resolves the camera presentation for the local player.
   *
   * WAS: `this.mpClient.connected && this.mpClient.inGame ? 'firstperson' : 'thirdperson'`
   * — a multiplayer-connection test standing in for a camera decision. The
   * mapping was also inverted with respect to how the two modes are meant to
   * feel, and because the world Frontier is offline (the launch disconnects any
   * multiplayer session, see `GameLaunchCoordinator.runAureliaFrontierLaunch`),
   * *every* solo session resolved to the third-person boom. The boom parks the
   * camera 4 m behind and 1.8 m above the capsule while discarding the
   * `lookAtTarget` it computes, so the view sat beside the player rather than
   * behind them and drifted as the capsule turned — the "camera is not flush
   * with me" symptom.
   *
   * The playable modes (the world Frontier, freeplay, horde, scripted) are first
   * person, so the camera rides inside the capsule's head. RTS is the one mode
   * that installs `RTSCameraSystem`, which writes the camera itself every
   * frame; it keeps the boom slot so the two do not fight over the transform.
   */
  private resolveLocalCameraMode(): 'firstperson' | 'thirdperson' | 'hybrid' {
    // M6: hybrid zones use the hybrid camera mode (third-person boom
    // with first-person FOV). RTS uses thirdperson. Everything else is
    // firstperson — unless the player has chosen a camera mode in settings.
    if (getControllerGameModeHelper() === 'rts') return 'thirdperson';
    return loadSettingsState().cameraMode;
  }

  /**
   * Nudge the third-person boom distance and persist it.
   *
   * The zoom bindings are continuous (each press, or each key-repeat, moves the
   * distance), so the settings value has to survive a reload or every session
   * restarts at the default. Returns the new distance in metres.
   */
  adjustCameraBoom(delta: number): number {
    const next = this.unifiedCameraSystem.adjustBoomTarget(delta);
    const settings = loadSettingsState();
    if (settings.cameraBoomDistance !== next) {
      saveSettingsState({ ...settings, cameraBoomDistance: next });
    }
    return next;
  }

  syncCameraToLocalPlayerEntity(): void {
    ensureClientDebugLocalPlayerAudioListener(this.getDebugActionContext());

    // M6: third-person and hybrid modes are owned by UnifiedCameraSystem.
    // First-person continues to use the legacy helper path.
    const cameraMode = this.resolveLocalCameraMode();
    const isThirdPerson = cameraMode === 'thirdperson' || cameraMode === 'hybrid';

    // In third-person / hybrid the local avatar body is visible and the
    // first-person weapon view model is hidden. In first-person it is the
    // reverse: the body stays hidden (unless free-look is active) and the
    // weapon view model is shown.
    //
    // This is a placement pass (spawn, possession), not the per-frame loop, so
    // it advances the camera by dt = 0: the boom target is recorded and the
    // position is written, but nothing is interpolated. Visibility still comes
    // from the boom length afterwards, so a spawn that lands inside ADS does not
    // draw the avatar at the near plane.
    const weaponPresentation = getWeaponPresentationSystem();
    if (weaponPresentation) {
      this.unifiedCameraSystem.setAds(weaponPresentation.isAdsActive());
    }

    if (isThirdPerson) {
      const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
      const localEntity = this.getLocalPlayerEntity();
      const playerPosition = localTransform?.position ?? localEntity?.getPosition() ?? { x: 0, y: 0, z: 0 };
      const playViewRotation = Engine.getPlayController()?.getViewRotation();
      this.unifiedCameraSystem.update(0, playerPosition, playViewRotation);

      const debugRotation = playViewRotation ?? { x: 0, y: 0, z: 0 };
      const debugForward = new THREE.Vector3(
        Math.sin(debugRotation.y) * Math.cos(debugRotation.x),
        Math.sin(debugRotation.x),
        -Math.cos(debugRotation.y) * Math.cos(debugRotation.x),
      ).normalize();
      drawCameraDebugLineHelper(
        new THREE.Vector3(
          playerPosition.x,
          playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
          playerPosition.z,
        ),
        debugForward,
        150,
      );

      const firstPersonView = this.unifiedCameraSystem.getBoomBlend() <= 0.35;
      this.playerModelSystem?.setLocalAvatarVisible(!firstPersonView);
      weaponPresentation?.setViewModelVisible(firstPersonView);
      return;
    }

    this.playerModelSystem?.setLocalAvatarVisible(false);
    weaponPresentation?.setViewModelVisible(true);

    syncCameraToLocalPlayerEntityHelper({
      engineController: this.engineController,
      networkSyncSystem: this.networkSyncSystem,
      getLocalPlayerEntity: () => this.getLocalPlayerEntity(),
      localStandCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_STAND_CAMERA_OFFSET,
      localCrouchCameraOffset: ClientWorldRuntimeCoordinator.LOCAL_CROUCH_CAMERA_OFFSET,
      cameraMode: cameraMode,
      // Same source the third-person system is constructed from -- one setting,
      // one boom, whichever path places the camera.
      cameraBoomDistance: loadSettingsState().cameraBoomDistance,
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
      cameraMode: this.resolveLocalCameraMode(),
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

  /**
   * Seed BOTH position stores, then hand off to the possession logic.
   *
   * WHY THE KERNEL SEED BELONGS HERE
   * -------------------------------
   * The player's position lives in two stores, and they are seeded by two
   * different mechanisms:
   *
   *  - the ENTITY store, written by `forceLocalState` inside
   *    `LocalPlayerBootstrapCoordinator`, and
   *  - the DOD KERNEL position buffer, which is what `syncMeshes` reads to place
   *    the player's own mesh (`MeshBindingTable.syncFromPositionBuffer`) and what
   *    `MovementIntegrateSystem` integrates velocity into.
   *
   * The kernel entity is created by `reservePlayerHandle` during `bindLocalPlayer`,
   * and that creator hard-codes the origin: `ensurePlayerHandle(playerId, 0, 0, 0)`.
   * Nothing in the bind path knows the spawn position, so the kernel entry starts at
   * (0, 0, 0) and STAYS there unless somebody writes it.
   *
   * This method is the only choke point every launch path funnels through
   * (`GameLaunchCoordinator` calls it for the frontier, freeplay, horde,
   * scripted, rts and drift_bomb modes), so seeding here covers all of them at
   * once. The two call sites that used to do this by hand — the drift-bomb spawn
   * (`gameModeContextSetup`) and the frontier respawn
   * (`WorldFrontierRuntimeDirector.respawn`) — were the only paths that got it
   * right, which is why an offline launch produced a camera at the authored
   * meadow with the player's own capsule sitting at the world origin. Worse, the
   * offline input path (`MultiplayerRuntimeCoordinator`, the `!connected` branch)
   * feeds the kernel velocity every frame, so the capsule did not merely sit still:
   * it walked away from the origin in a direction unrelated to where the player was
   * looking.
   *
   * The id resolution deliberately mirrors `resolveLaunchPlayerId`, because the
   * kernel handle is keyed by the SAME id `bindLocalPlayer` registered. Writing the
   * seed under any other key would silently create or miss a handle and leave the
   * origin in place.
   */
  syncLocalPlayerToAuthoritativeSpawn(
    position: { x: number; y: number; z: number },
    rotation?: { x: number; y: number; z: number },
    options: { source?: string; tick?: number | null; forced?: boolean } = {},
  ): void {
    const kernelPlayerId = this.getActiveRuntimePlayerId() ?? this.getLocalFreeplayPlayerId();
    this.syncKernelPlayerPosition(kernelPlayerId, position);
    this.localPlayerBootstrapCoordinator.syncLocalPlayerToAuthoritativeSpawn(position, rotation, options);
  }

  requestAuthoritativeSpawnSync(): void {
    this.localPlayerBootstrapCoordinator.requestAuthoritativeSpawnSync();
  }

  /**
   * Is the world ready to accept a spawn / replication packet from `source`?
   *
   * WHAT THIS USED TO CHECK, AND WHY IT WAS WORTHLESS
   * -------------------------------------------------
   * It tested that `networkSyncSystem`, `prefabSystem` and `playerModelSystem`
   * existed and had three methods. All three are `private readonly` fields
   * assigned unconditionally in the constructor from a required config, with
   * no optional construction path and no reassignment. So `missing` was always
   * empty, this always returned `true`, and the `warnSpawnDiagnostic` line
   * below was unreachable.
   *
   * That mattered because this is the ONE instrument in the spawn path whose
   * job is to say "a replication subsystem is not ready". It could not print.
   * A reader chasing "remote avatars never appear" would find a clean
   * diagnostics stream and conclude the snapshot path was fine — which is
   * exactly the wrong conclusion, and the reason the actual causes (a remote
   * human culled by the relevance radius, and a stale-prune gated on a
   * non-empty peer set) stayed invisible.
   *
   * WHAT IT CHECKS NOW
   * ------------------
   * The one thing that genuinely arrives late: the engine scene the avatar
   * groups are added to. An avatar group added to a scene that does not exist
   * yet is silently un-drawable, and that looks exactly like "the partner never
   * arrived" from the outside.
   *
   * It deliberately does NOT test the local player id. A snapshot can legitimately
   * arrive before the id is bound — the id is often resolved FROM the snapshot —
   * so gating on it would drop exactly the packets this path exists to apply.
   *
   * The constructor-injected systems are still checked, but as a cheap
   * invariant rather than the headline: if one of them ever became optional
   * they would now be reported instead of crashing the first snapshot.
   */
  assertSpawnSystemsReady(source: string, options: { strict?: boolean } = {}): boolean {
    const missing: string[] = [];
    if (!this.networkSyncSystem || typeof this.networkSyncSystem.applyAuthoritativeSnapshot !== 'function') missing.push('NetworkSyncSystem');
    if (!this.prefabSystem || typeof this.prefabSystem.createByEntityType !== 'function') missing.push('PrefabSystem');
    if (!this.playerModelSystem || typeof this.playerModelSystem.syncFromPayload !== 'function') missing.push('PlayerModelSystem');
    if (!Engine.getEngineScene()) missing.push('EngineScene');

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

  registerArenaSpawnPoints(
    kind: 'test' | 'default' | 'forest',
    groundHeightAt?: (x: number, z: number) => number,
  ): void {
    registerArenaSpawnPointsHelper(this.getSpawnHelpersContext(), kind, groundHeightAt);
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
      // The one field that turns the batch path ON. Without this line the world
      // builder's `collisionAuthority` is always undefined, it silently takes the
      // ECS-entity branch, and the static-collider phase goes back to creating
      // three thousand entities — which is the 95–99 % loading bar, unchanged,
      // with nothing in the log to say so.
      collisionAuthority: this.collisionAuthoritySystem,
      healthSystem: this.healthSystem,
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
    this.playerModelSystem?.setLocalAvatarVisible(visible);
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

    // Surface the authored static level contents (trees, rocks, ground, …) in
    // the ECS-driven Scene Hierarchy as locked read-only markers.
    this.staticLevelHierarchyMarkers.registerLevelGroup(levelGroup);

    return levelGroup;
  }

  /**
   * Compile every shader program the mounted scene needs NOW, while the
   * loading surface is still up.
   *
   * Measured in freeplay (2026-12-12): programs otherwise linked lazily
   * across the first ~15 s of play — 277 `linkProgram` calls, ~88% of CPU
   * in `getProgramInfoLog` during the window — because each material
   * variant compiles on first render, and entities/materials activate
   * progressively after the mount. The player pays that as hitches in
   * the first seconds of every session. `renderer.compile` walks the
   * scene and links everything reachable; shadow-depth variants still
   * compile on first shadow render, but the main-pass storm is gone.
   * Best-effort: a warm-up failure must never block entering the level.
   */
  private warmShaderPrograms(): void {
    try {
      const renderer = Engine.getEngineRenderer();
      const camera = Engine.getEngineCamera();
      const scene = Engine.getEngineScene();
      if (!renderer || !camera || !scene) return;
      const startedAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      renderer.compile(scene, camera);
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
      if (elapsed > 50) {
        console.log(`[WorldBuild] shader warm-up: ${elapsed.toFixed(0)}ms`);
      }
    } catch (error) {
      console.warn('[WorldBuild] shader warm-up failed (continuing):', error);
    }
  }

  buildMatchLevel(sessionId: string, map = 'forest_arena'): THREE.Group {
    // Level enter: level time restarts from zero and does not advance
    // until the level mounts (sync path below, or the async frontier
    // build's mount point) — loading time is not level time.
    levelClock.reset();
    if (map === 'aurelia_frontier') {
      // the world generation is staged and async so the loading overlay can paint.
      // The real group is produced later by the promise, which adopts it via
      // setActiveLevelGroup. The synchronous contract still has to return a
      // Group, so hand back a detached placeholder that is NOT mounted: mounting
      // an empty group would mount a second, bogus "active level" and make the
      // finished level get torn down on the next clearActiveLevel().
      this.setActiveMapCollisionLayout(map, sessionId);
      // THE SPAWN ANSWER MUST NOT WAIT FOR THE GEOMETRY.
      //
      // Callers of this method place the local player synchronously the moment
      // it returns — `handleMultiplayerGameStart` ends in
      // `ensureLocalPlayerEntity()` — while the real build only starts here as
      // a floating promise. Until that promise lands, `registerAureliaSpawnPoints`
      // has not run: no registered point, no resolver, so
      // `SpawnSystem.findSpawnPosition` falls through its whole chain to
      // `{x:0,y:1,z:0}` — the middle of the Crownspire keep — and the server
      // then corrects the player ~220 m out to the Sunwell ring on every
      // reconciliation (measured: correctionDistance 221.01, three times in the
      // first minute of a two-client playtest, with the SpawnSystem warning
      // firing exactly once at the origin spawn).
      //
      // Safe before the build because none of it needs the world: the point and
      // the resolver are `WORLD_STARTING_SPAWN` plus the ANALYTIC surface
      // height, a pure function of (x, z) that does not read the terrain the
      // builder is about to create. The async build calls this again when it
      // finishes, which is idempotent (clear + re-register the same point) and
      // keeps the resolver following the terrain across rebuilds.
      this.registerAureliaSpawnPoints();
      void this.buildAureliaFrontierAsync(sessionId);
      return new THREE.Group();
    }
    const level = buildMatchLevelHelper({
      scriptedLevelSystem: this.scriptedLevelSystem,
      setActiveMapCollisionLayout: (layout, id) => this.setActiveMapCollisionLayout(layout, id),
      buildAureliaFrontier: (id) => this.buildAureliaFrontier(id),
      buildForestArena: (id) => this.buildForestArena(id),
      buildFlatTestMap: (id) => this.buildFlatTestMap(id),
      buildRTSTestMap: (id) => this.buildRTSTestMap(id),
      buildDriftBombClassicMap: (id) => this.buildDriftBombClassicMap(id),
      buildSunwellCatacombs: (id) => this.buildSunwellCatacombs(id),
    }, sessionId, map);
    const mountedLevel = this.ensureLevelMountedToEngineScene(level, `build_match:${map}`);
    // WORLD_READY for the synchronous maps: level time starts at the mount.
    levelClock.start();
    this.warmShaderPrograms();
    return mountedLevel;
  }

  /**
   * Builds the the world world, reporting progress and yielding a frame between
   * stages. Resolves with the mounted level group.
   */
  async buildAureliaFrontierAsync(sessionId: string, worldSeed?: number, reportBuildProgress?: (label: string, progress: number) => Promise<void> | void): Promise<THREE.Group> {
    // Level enter for direct awaited callers (the `buildMatchLevel` route
    // already reset at its entry; resetting again here is a no-op at 0).
    // Level time stays at zero until the mount point below.
    levelClock.reset();
    // THE BUILD MEMO LIVES HERE, in a try/finally, rather than inside the
    // builder.
    //
    // The builder asks for the terrain height and the forest density roughly
    // forty thousand times — fifteen thousand prop candidates, each sampling the
    // density and then a clearance test that samples the terrain again — and each
    // sample is four fbm octaves plus a ridge. Cached at half-metre granularity
    // for the duration of the build, that collapses by about an order of
    // magnitude.
    //
    // Owned by the CALLER because the builder is one thousand lines long and a
    // `finally` at its far end is a line that will eventually be lost in a merge.
    // Opening and closing it across 8 lines here makes the lifetime of the cache
    // obvious and impossible to split, and the token guarantees it closes even
    // when the build throws — a memo left installed would answer with
    // pre-edit terrain for the rest of the session, which reads as "the terrain
    // pen stopped working" and has nothing to do with the pen.
    const buildStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const endHeightMemo = beginHeightMemo();
    let level: THREE.Group;
    this.markLaunchStep('aurelia:build:start');
    const buildAbort = new AbortController();
    this.frontierBuildAbort = buildAbort;
    try {
      if (worldSeed !== undefined && worldSeed !== 0) {
        setWorldSeed(worldSeed);
      }
      level = await buildAureliaFrontierWorld({
        ...this.getLevelBuilderContext(),
        tagGeneratedBoundsEntity: (entity, layer) => this.tagGeneratedBoundsEntity(entity, layer),
        registerTerrainHeightSampler: (sampler) => this.setTerrainHeightSampler(sampler),
        reportBuildProgress,
        signal: buildAbort.signal,
      }, sessionId);
    } catch (error) {
      if (buildAbort.signal.aborted) {
        console.log('[WorldBuild] Frontier build cancelled (level left mid-load); returning detached placeholder');
        return new THREE.Group();
      }
      throw error;
    } finally {
      endHeightMemo();
      if (this.frontierBuildAbort === buildAbort) this.frontierBuildAbort = null;
    }
    // Abort raced past the builder's last checkpoint: the group exists but
    // nobody is entering it. Dispose it instead of mounting an orphan.
    if (buildAbort.signal.aborted) {
      disposeWorldGroup(level);
      console.log('[WorldBuild] Frontier build aborted after completion; disposed instead of mounting');
      return new THREE.Group();
    }
    enableRuntimeForestDensityCache();
    enableRuntimeTerrainHeightCache();
    const buildElapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - buildStart;
    console.log(`[WorldBuild] generation took ${buildElapsed.toFixed(1)} ms`);
    // the world is a discovery game, so there is exactly ONE place the player
    // can start: the central meadow. The other anchors remain valid respawn
    // targets (the death director uses WORLD_RESPAWN_ANCHORS) but are not
    // registered as spawn points, so the world is entered from one known place
    // and the rest is uncovered by walking.
    this.markLaunchStep('aurelia:build:generated');
    this.registerAureliaSpawnPoints();
    this.markLaunchStep('aurelia:build:spawnPointsRegistered');
    const navStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    this.pathfindingSystem.rebuildNavMesh();
    const navElapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - navStart;
    console.log(`[WorldBuild] nav mesh rebuild ${navElapsed.toFixed(1)} ms`);
    this.markLaunchStep('aurelia:build:navMeshRebuilt');
    // The world builder just installed a fresh set of lights and a fresh
    // FogExp2 with authored daytime values. Re-apply the operator's current
    // environment settings on top, otherwise building or restoring the world
    // silently resets darkness and visibility back to noon.
    this.environmentController.reapply();
    // Viewport precipitation: snow above the snow line, rain below. Defer
    // installation so the first frame paints before weather emitters are built.
    setTimeout(() => {
      try { this.installWeatherSystem(); } catch { /* best-effort */ }
    }, 0);
    // Project the authored zones into the ECS so they are visible and editable
    // in the editor. Done after the level is mounted so the rings can be
    // parented under it and torn down with it.
    const mountStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const mounted = this.ensureLevelMountedToEngineScene(level, 'build_aurelia_frontier');
    this.zoneEditor.sync(mounted);
    // The world builder and `sync()` have both just created FRESH overlay
    // groups with the default `visible = true`. This build runs after the mode
    // was chosen, so no mode listener has fired since — without this call the
    // rings and the ~35 spawner gizmos are drawn over the game for the rest of
    // the session. See `resyncAureliaZoneEditor` for the same reasoning on the
    // resume path.
    this.editorOverlayVisibility.apply();
    const mountElapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - mountStart;
    console.log(`[WorldBuild] mount+overlays ${mountElapsed.toFixed(1)} ms`);
    this.markLaunchStep('aurelia:build:editorOverlaysApplied');
    // The async build resolves after whoever kicked it off already called
    // setActiveLevelGroup with a placeholder. Claim ownership of the real
    // group now so clearActiveLevel() detaches and un-markers THIS level
    // instead of leaving the finished level orphaned in the scene.
    this.setActiveLevelGroup(mounted);
    this.markLaunchStep('aurelia:build:mounted');
    // WORLD_READY: the async build took as long as it took; level time
    // starts NOW, at the mount — not when the build began.
    levelClock.start();
    this.warmShaderPrograms();
    return mounted;
  }

  /**
   * Installs viewport rain/snow for the the world frontier. The emitter origin
   * follows the camera every frame; region (snow vs rain) is derived from the
   * terrain height under the player, so the high ridges snow while the
   * lowlands rain. Disposed with the level via `uninstallWeatherSystem`.
   */
  private installWeatherSystem(): void {
    this.uninstallWeatherSystem();
    const scene = Engine.getEngineScene();
    const camera = Engine.getEngineCamera();
    if (!scene || !camera) return;

    // Drive precipitation from the live sky weather preset so rain/snow only
    // falls when the sky actually calls for it (storm_front, overcast_mist).
    // Without this the weather system defaulted to always-on rain at full
    // intensity — the "black rain" that tanked performance and painted over
    // every map regardless of the sky preset.
    const skyControl = getAtmosphericSkyControl();
    const skyWeather = skyControl ? skyControl.getWeather() : null;

    this.weatherSystem = new WeatherSystem({
      scene,
      camera,
      getPlayerPosition: () => {
        const entity = this.getLocalPlayerEntity?.();
        const pos = entity?.getPosition?.();
        return pos ? { x: pos.x, y: pos.y, z: pos.z } : null;
      },
      getTerrainHeight: (x, z) => TerrainHeightProvider.sample(x, z),
      snowThreshold: 30,
    });

    this.weatherSystem.setWeatherPreset(skyWeather);
    this.weatherDisposer = this.weatherSystem.attach((cb) => onUpdate(cb));
  }

  /**
   * Removes the weather emitters from the scene and stops the per-frame pump.
   * Called on every level teardown so precipitation cannot outlive its world.
   */
  private uninstallWeatherSystem(): void {
    this.weatherDisposer?.();
    this.weatherDisposer = null;
    this.weatherSystem?.dispose();
    this.weatherSystem = null;
  }

  /**
   * Fire-and-forget build used by the synchronous level-builder contract. New
   * call sites should prefer {@link buildAureliaFrontierAsync} so they can await
   * the group and surface build progress.
   */
  buildAureliaFrontier(sessionId: string): THREE.Group {
    // Same placeholder contract as buildMatchLevel: the real group arrives via
    // the promise and adopts itself through setActiveLevelGroup.
    void this.buildAureliaFrontierAsync(sessionId);
    return new THREE.Group();
  }

  /**
   * Builds the persistent the world hub: the same world as the frontier, but the
   * level stays mounted between sessions instead of being torn down on every
   * mode switch. Weather, sky and chat keep running while players join and
   * leave. Returns the mounted level group.
   *
   * When the hub is already mounted (`persistentHubActive`), returns the
   * existing group without rebuilding — the persistent hub's whole point is
   * that it outlives its population, so re-entering must not regenerate the
   * 10 km world.
   */
  async buildPersistentHub(sessionId: string, reportBuildProgress?: (label: string, progress: number) => Promise<void> | void): Promise<THREE.Group> {
    if (this.persistentHubActive && this.activeLevelGroup) {
      this.markLaunchStep('hub:build:reused');
      await reportBuildProgress?.('Hub ready', 1);
      console.log('[WorldBuild] (hub) reused existing persistent hub');
      // Re-entering the persistent hub resumes its clock; it does not
      // restart a level that never stopped existing.
      levelClock.start();
      return this.activeLevelGroup;
    }
    levelClock.reset();

    const buildStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const endHeightMemo = beginHeightMemo();
    let level: THREE.Group;
    this.markLaunchStep('hub:build:start');
    const hubBuildAbort = new AbortController();
    this.frontierBuildAbort = hubBuildAbort;
    try {
      level = await buildAureliaFrontierWorld({
        ...this.getLevelBuilderContext(),
        tagGeneratedBoundsEntity: (entity, layer) => this.tagGeneratedBoundsEntity(entity, layer),
        registerTerrainHeightSampler: (sampler) => this.setTerrainHeightSampler(sampler),
        reportBuildProgress,
        signal: hubBuildAbort.signal,
      }, sessionId);
    } catch (error) {
      if (hubBuildAbort.signal.aborted) {
        console.log('[WorldBuild] (hub) build cancelled (left mid-load); returning detached placeholder');
        return new THREE.Group();
      }
      throw error;
    } finally {
      endHeightMemo();
      if (this.frontierBuildAbort === hubBuildAbort) this.frontierBuildAbort = null;
    }
    if (hubBuildAbort.signal.aborted) {
      disposeWorldGroup(level);
      console.log('[WorldBuild] (hub) build aborted after completion; disposed instead of mounting');
      return new THREE.Group();
    }
    enableRuntimeForestDensityCache();
    enableRuntimeTerrainHeightCache();
    const buildElapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - buildStart;
    console.log(`[WorldBuild] (hub) generation took ${buildElapsed.toFixed(1)} ms`);
    this.markLaunchStep('hub:build:generated');
    this.registerAureliaSpawnPoints();
    this.markLaunchStep('hub:build:spawnPointsRegistered');
    const navStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    this.pathfindingSystem.rebuildNavMesh();
    const navElapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - navStart;
    console.log(`[WorldBuild] (hub) nav mesh rebuild ${navElapsed.toFixed(1)} ms`);
    this.markLaunchStep('hub:build:navMeshRebuilt');
    this.environmentController.reapply();
    const mountStart = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const mounted = this.ensureLevelMountedToEngineScene(level, 'build_aurelia_hub');
    this.zoneEditor.sync(mounted);
    this.editorOverlayVisibility.apply();
    const mountElapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - mountStart;
    console.log(`[WorldBuild] (hub) mount+overlays ${mountElapsed.toFixed(1)} ms`);
    this.markLaunchStep('hub:build:editorOverlaysApplied');
    // Install weather once, deferred so the first frame paints before emitters are built.
    // (The frontier async path does the same; the duplicate install that lived here before
    // doubled emitter setup cost and could flicker precipitation.)
    setTimeout(() => {
      try { this.installWeatherSystem(); } catch { /* best-effort */ }
    }, 0);
    this.persistentHubActive = true;
    this.setActiveLevelGroup(mounted);
    this.markLaunchStep('hub:build:mounted');
    levelClock.start();
    this.warmShaderPrograms();
    return mounted;
  }

  /**
   * Installs (or clears) the terrain heightfield used as the movement floor.
   * Non-terrain maps must clear it, or box-based collision would inherit
   * the world's ground and slope rules.
   */
  setTerrainHeightSampler(sampler: TerrainHeightSampler | null): void {
    this.collisionAuthoritySystem.setTerrainHeightSampler(sampler);
    // The nav grid must be gated by the same terrain, otherwise the two
    // disagree: the player would be turned back at the water while agents
    // pathed straight through it. The sampler shape is identical, so the same
    // object is passed to both.
    this.pathfindingSystem.setTerrainSampler(sampler);
  }

  getTerrainHeightSampler(): TerrainHeightSampler | null {
    return this.collisionAuthoritySystem.getTerrainHeightAt(0, 0) === null
      ? null
      : {
        sample: (x, z) => this.collisionAuthoritySystem.getTerrainHeightAt(x, z) ?? 0,
      };
  }

  buildMinimalTestArena(sessionId: string): THREE.Group {
    const level = buildMinimalTestArenaHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_minimal_test_arena');
  }

  buildFlatTestMap(sessionId: string, includeGround = true, name?: string): THREE.Group {
    const level = buildFlatTestMapHelper(this.getLevelBuilderContext(), sessionId, includeGround, name);
    return this.ensureLevelMountedToEngineScene(level, 'build_flat_test_map');
  }

  private buildRTSTestMap(sessionId: string): THREE.Group {
    const level = buildRTSTestMapHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_rts_test_map');
  }

  buildDriftBombClassicMap(sessionId: string): THREE.Group {
    const level = buildDriftBombClassicMapHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_drift_bomb_classic');
  }

  buildSunwellCatacombs(sessionId: string): THREE.Group {
    const level = buildSunwellCatacombsHelper(this.getLevelBuilderContext(), sessionId);
    return this.ensureLevelMountedToEngineScene(level, 'build_sunwell_catacombs');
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

  // Waypoint methods — client reads discovered waypoints from the shared
  // ledger, and teleports by sending an action to the server (multiplayer)
  // or moving the local entity directly (singleplayer).
  getDiscoveredWaypoints(): readonly FrontierWaypoint[] {
    const playerId = this.getActiveRuntimePlayerId() ?? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    return getDiscoveredWaypointDefs(this.waypointDiscoveryState, playerId);
  }

  /** Mark a waypoint as discovered for the local player. */
  markWaypointDiscovered(waypointId: string): boolean {
    const playerId = this.getActiveRuntimePlayerId() ?? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    return discoverWaypoint(this.waypointDiscoveryState, playerId, waypointId);
  }

  /** Check if the local player has discovered a waypoint. */
  hasDiscoveredWaypoint(waypointId: string): boolean {
    const playerId = this.getActiveRuntimePlayerId() ?? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    return hasDiscoveredWaypoint(this.waypointDiscoveryState, playerId, waypointId);
  }

teleportToWaypoint(target: FrontierWaypoint): FrontierWaypoint | null {
    // In multiplayer, send a teleport action to the server.
    // In singleplayer, move the local player entity directly.
    const player = this.getLocalPlayerEntity?.();
    if (!player) return null;
    const { setPosition } = require('@engine/1-kernel/core/public-api') as typeof import('@engine/1-kernel/core/public-api');
    const ground = this.collisionAuthoritySystem.getTerrainHeightAt?.(target.x, target.z) ?? 1;
    setPosition(player, this.stateManager, { x: target.x, y: ground + 1.0, z: target.z });
    return target;
  }

  /**
   * Set or clear the local player's personal respawn anchor.
   *
   * Delegates to `SpawnSystem`, which stores one anchor per `playerId` and
   * consults it in `findSpawnPosition` before the world origin. Passing
   * `null` clears the anchor so the player respawns at the default ring.
   */
  setRespawnAnchor(anchor: PlayerRespawnAnchor | null): void {
    const playerId = this.getActiveRuntimePlayerId() ?? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    this.spawnSystem.setPlayerRespawnAnchor(playerId, anchor);
  }

  /** The local player's current respawn anchor, if any. */
  getRespawnAnchor(): PlayerRespawnAnchor | null {
    const playerId = this.getActiveRuntimePlayerId() ?? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    return this.spawnSystem.getPlayerRespawnAnchor(playerId);
  }
}
