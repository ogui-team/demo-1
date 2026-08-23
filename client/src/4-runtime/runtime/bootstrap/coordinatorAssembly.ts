import type { ClientWorldRuntimeCoordinator } from '../coordinators/ClientWorldRuntimeCoordinator';
import { RuntimeOverlayCoordinator } from '../coordinators/RuntimeOverlayCoordinator';
import { createMultiplayerRuntimeCoordinator, createRuntimeAuxiliaryAssembly, type MultiplayerRuntimeCoordinator, type RuntimeAuxiliaryAssembly } from './runtimeAssemblies';
import { LifecycleOrchestrator } from '../../debug/LifecycleOrchestrator';
import { createSessionLifecycleCoordinator } from './createSessionLifecycleCoordinator';
import { createGameLaunchCoordinator } from './createGameLaunchCoordinator';
import { createEditorAuthorityCoordinator } from '../EditorAuthorityCoordinator';
import { bootstrapPhase6_CoordinatorWiring } from './phases';
import type { Phase6Result } from './phases';
import type { PhaseContext } from '../BootstrapKit';
import { completePhase6CoordinatorWiring } from './phase6CoordinatorWiring';
import type { EditorAuthorityCoordinator } from '../EditorAuthorityCoordinator';
import type { GameLaunchCoordinator } from './createGameLaunchCoordinator';
import type { SessionLifecycleCoordinator } from './createSessionLifecycleCoordinator';

export interface CoordinatorAssemblyContext {
  readonly phaseCtx: PhaseContext;
  readonly phaseResults: Map<string, unknown>;
  readonly engine: {
    getPlayController: () => unknown | null;
    getEngineRenderer: () => { domElement: HTMLCanvasElement | null } | null;
    timer: { setTimeout: (fn: () => void, ms: number) => unknown };
    time: { now: () => number; date: () => Date };
  };
  readonly modeManager: unknown;
  readonly stateManager: unknown;
  readonly engineController: unknown;
  readonly mpClient: {
    on: (event: string, handler: (payload: unknown) => void) => () => void;
    off: (event: string, handler: () => void) => void;
    connected?: boolean;
    playerId?: string | null;
  };
  readonly gameBus: { on: (event: string, handler: (payload: unknown) => void) => () => void };
  readonly worldRuntime: ClientWorldRuntimeCoordinator;
  readonly runtimeDiagnosticsCoordinator: unknown;
  readonly liveCullingSystem: unknown;
  readonly gameHUD: unknown;
  readonly healthSystem: unknown;
  readonly audioManager: unknown;
  readonly gameModeManager: unknown;
  readonly engineGameModes: unknown;
  readonly runtimeMetricsReporterRef: () => unknown;
  readonly physicsSystem: unknown;
  readonly getActiveRuntimePlayerId: () => string | null;
  readonly syncLocalPlayerToAuthoritativeSpawn: (position: { x: number; y: number; z: number }, rotation: unknown) => void;
  readonly worldObjectAuthorityService: unknown;
  readonly spawnSystem: unknown;
  readonly inventorySystem: unknown;
  readonly weaponSystem: unknown;
  readonly undoRedoSystem: unknown;
  readonly prefabSystem: unknown;
  readonly saveLoadManager: unknown;
  readonly replaySystem: unknown;
  readonly networkSyncSystem: {
    getLastAppliedSnapshotTick: () => string | null;
  };
  readonly editorMenu: unknown;
  readonly syncEditorPrefabLibrary: () => void;
  readonly setLastEditorSnapshot: (snapshot: unknown) => void;
  readonly search: string;
  readonly serverHttpUrl: string;
  readonly serverWsUrl: string;
  readonly launchActions: {
    startLocalFreeplay: () => void;
    startEngineShowcase: () => void;
    startScriptedLevel: (levelId: string) => void;
    hostMultiplayer: (config: unknown) => void;
    joinMultiplayer: (config: unknown) => void;
  };
  readonly createUiCompositionCoordinator: () => unknown;
  readonly auxiliaryAssemblyRef: () => RuntimeAuxiliaryAssembly | null;
  readonly worldRuntimeRef: ClientWorldRuntimeCoordinator;
  readonly debugManager: unknown;
  readonly menuIdentitySystem: unknown;
  readonly lifecycleOrchestratorRef: (orchestrator: LifecycleOrchestrator) => void;
  readonly playerModelSystem: unknown;
  readonly weaponPresentationSystem: unknown;
  readonly characterActorSystem: unknown;
  readonly adaptiveRuntime: unknown;
  readonly audioSystem: unknown;
  readonly vfxMaker: unknown;
  readonly vfxSystem: unknown;
  readonly abilitySystem: unknown;
  readonly hordeSystem: unknown;
  readonly pathfindingSystem: unknown;
  readonly spatialGridSystem: unknown;
  readonly visibilitySystem: unknown;
  readonly contentPipeline: {
    applyNetworkProductionSync: (data: unknown) => { accepted: boolean; reason?: string };
  };
  readonly getFocusPosition: () => { x: number; y: number; z: number } | null;
  readonly netGraphBridge: unknown;
  readonly hitFeedbackBridge: unknown;
  readonly runtimeIssueInspectorBridge: unknown;
  readonly worldObjectAuthorityDiagnostics: () => unknown;
  readonly spriteSystems: {
    spriteAtlasSystem: { update: () => void };
    camera2DSystem: unknown;
    spriteAnimationSystem: unknown;
    physics2DSystem: unknown;
    input2DAdapterSystem: unknown;
    tilemapSystem: unknown;
    parallax2DSystem: unknown;
    spriteRenderSystem: unknown;
    ui2DSystem: unknown;
  };
  readonly collisionAuthoritySystem: unknown;
  readonly foliageSystem: unknown;
  readonly foliageEntityBridgeSystem: unknown;
  readonly ui2DSystem: unknown;
  readonly materialManager: unknown;
  readonly featureManager: { enable: (feature: string) => void; disable: (feature: string) => void };
  readonly objectCreator: unknown;
  readonly gasBridge: unknown;
  readonly kernelMovementIntegration: unknown;
  readonly inventoryHudSyncHub: unknown;
  readonly dodStateBridge: unknown;
  readonly teardownRegistry: { register: (fn: () => void) => void };
  readonly runtimeTeardownRegistry: { register: (fn: () => void) => void };
  readonly getSystem: (key: string) => unknown;
  readonly stateHydrationGuard: { read: (path: string) => unknown };
  readonly SCHEMA_PATHS: {
    playerAppearance: (playerId: string) => string;
    PLAYER_LOCAL_APPEARANCE: string;
    LOBBY_LOCAL_PLAYER_APPEARANCE: string;
    PLAYER_LOCAL_ARCHETYPE: string;
  };
  readonly STATE_LOADING: unknown;
  readonly selectedArchetypeId: { current: string | null };
  readonly applyLocalArchetypeSelection: (archetypeId: string) => string;
  readonly applyArchetypePresentation: (archetypeId: string, options?: { announce?: boolean }) => void;
  readonly cloneTropicalHorrorArchetypeAppearance: (archetypeId: string) => unknown;
  readonly defaultServerHttpUrl: string;
  readonly defaultServerWsUrl: string;
  readonly pendingMatchResetMode: { current: string | null };
  readonly setPendingMatchResetMode: (mode: string) => void;
  readonly systemRegistry: unknown;
  readonly appSystemContext: unknown;
  readonly dodInspectorPlugin: unknown;
  readonly editorShellPlugin: unknown;
  readonly authPlugin: unknown;
  readonly runtimeMixerPlugin: unknown;
  readonly scriptedLevelSystem: unknown;
  readonly inventoryGridManager: unknown;
  readonly sceneSerializationSystem: {
    deserializeScene: (data: unknown, options: { authority: string; skipAuthoritySync: boolean }) => void;
  };
  readonly titanContentPipeline: unknown;
  readonly worldBuildService: unknown;
  readonly rendererRebindService: unknown;
  readonly prefabPlacementSystem: unknown;
  readonly physicsSystemRef: unknown;
  readonly worldObjectAuthorityServiceRef: unknown;
  readonly mpClientRef: unknown;
  readonly gameModeManagerRef: unknown;
  readonly gameHUDRef: unknown;
  readonly engineGameModesRef: unknown;
  readonly multiplayerRuntimeRef: { current: MultiplayerRuntimeCoordinator | null };
  readonly sessionLifecycleCoordinatorRef: { current: SessionLifecycleCoordinator | null };
  readonly gameLaunchCoordinatorRef: { current: GameLaunchCoordinator | null };
  readonly editorAuthorityCoordinatorRef: { current: EditorAuthorityCoordinator | null };
  readonly runtimeOverlayCoordinatorRef: { current: RuntimeOverlayCoordinator | null };
  readonly hitFeedbackBridgeRef: { current: unknown };
  readonly onInitialMapSync: ({ mapData }: { mapData: unknown }) => void;
  readonly registerRuntimeSystems: (options: {
    mpClient: unknown;
    gameModeManager: unknown;
    gameHUD: unknown;
    stateManager: unknown;
    systemContext: unknown;
    collisionAuthoritySystem: unknown;
    worldObjectAuthorityService: unknown;
    characterActorSystem: unknown;
    physicsSystem: unknown;
    spriteAtlasSystem: unknown;
    camera2DSystem: unknown;
    featureManager: { enable: (feature: string) => void; disable: (feature: string) => void };
    gameModeSystem: unknown;
    playerModelSystem: unknown;
    weaponSystem: unknown;
    healthSystem: unknown;
    physics2DSystem: unknown;
    input2DAdapterSystem: unknown;
    spriteAnimationSystem: unknown;
    objectCreator: unknown;
    prefabSystem: unknown;
    abilitySystem: unknown;
    weaponPresentationSystem: unknown;
    spawnSystem: unknown;
    hordeSystem: unknown;
    undoRedoSystem: unknown;
    inventorySystem: unknown;
    tilemapSystem: unknown;
    parallax2DSystem: unknown;
    spriteRenderSystem: unknown;
    foliageSystem: unknown;
    foliageEntityBridgeSystem: unknown;
    ui2DSystem: unknown;
    adaptiveRuntime: unknown;
    materialManager: unknown;
    audioManager: unknown;
    audioSystem: unknown;
    vfxSystem: unknown;
    pathfindingSystem: unknown;
    debugManager: unknown;
    dodInspectorPlugin: unknown;
    editorShellPlugin: unknown;
    authPlugin: unknown;
    runtimeMixerPlugin: unknown;
    scriptedLevelSystem: unknown;
  }) => void;
  readonly setupGameModeContext: (options: {
    engineGameModes: unknown;
    gameModeManager: unknown;
    worldRuntime: ClientWorldRuntimeCoordinator;
    healthSystem: unknown;
    spawnSystem: unknown;
    playerModelSystem: unknown;
    stateManager: unknown;
  }) => void;
  readonly registerSaveLoadHandlers: (options: {
    saveLoadManager: unknown;
    weaponSystem: unknown;
    inventorySystem: unknown;
    prefabSystem: unknown;
    engineGameModes: unknown;
  }) => void;
  readonly bootstrapRuntimeMetricsReporter: (options: {
    runtimeDiagnosticsCoordinator: unknown;
    sessionLifecycleCoordinator: unknown;
    liveCullingSystem: unknown;
    worldRuntime: ClientWorldRuntimeCoordinator;
    multiplayerRuntime: unknown;
    setRuntimeMetricsReporter: (reporter: unknown) => void;
  }) => void;
  readonly bootstrapRuntimeEventHandlers: (options: {
    worldRuntime: ClientWorldRuntimeCoordinator;
    weaponSystem: unknown;
    stateManager: unknown;
    networkSyncSystem: unknown;
    mpClient: unknown;
    gameModeManager: unknown;
    replaySystem: unknown;
    debugManager: unknown;
    runtimeOverlayCoordinator: RuntimeOverlayCoordinator;
    gasBridge: unknown;
  }) => void;
  readonly bootstrapDebugTestEntitiesIfEnabled: () => void;
  readonly telemetryService: { track: (event: string, data?: unknown) => void; flush: () => Promise<void> } | null;
  readonly gameplayDebugAutostart: { enabled: boolean; backend?: string; seed?: string } | null;
  readonly Engine: {
    start: () => void;
    getPlayController: () => unknown | null;
    getEngineRenderer: () => { domElement: HTMLCanvasElement | null } | null;
    getSystemRegistry: () => unknown;
    getInventoryGridManager: () => unknown;
    getVisibilitySystem: () => unknown;
    getSpatialGridSystem: () => unknown;
    getEngineController: () => unknown;
    getEngineScene: () => unknown;
    getEngineCamera: () => unknown;
    getSceneGraph: () => unknown;
    getEntityManager: () => unknown;
    getToolbarSystem: () => unknown | null | undefined;
    getBiomeSystem: () => unknown | null | undefined;
    getWallDraftingTool: () => unknown | null | undefined;
    getSelectionSystem: () => unknown | null;
    getEditorToolCoordinator: () => unknown | null;
    getComponentInspector: () => unknown | null;
    getPrefabPlacementSystem: () => unknown | null;
    getEditorPainterSystem: () => unknown | null;
    getTriggerVolumeTool: () => unknown | null;
    getGizmoSystem: () => unknown | null;
    getInputRouter: () => unknown | null;
    getInputManager: () => unknown | null;
    getEngineMode: () => 'editor' | 'play' | undefined;
    getNetworkManager: () => unknown | null;
    bindExternalSystemContext: (id: string, system: unknown, capabilities?: Partial<{ update: (dt: number) => void }>) => void;
    registerRuntimeSystem: (id: string, system: unknown, phase?: string) => void;
    setEngineFogDensity: (density: number) => void;
    setEngineFogColor: (color: unknown) => void;
    setEngineFogEnabled: (enabled: boolean) => void;
    setSceneRoot: (root: unknown) => void;
    snapshotEngineSceneRoot: (filter: (object: unknown) => boolean) => unknown;
  };
}

export interface CoordinatorAssemblyResult {
  readonly runtimeOverlayCoordinator: RuntimeOverlayCoordinator;
  readonly multiplayerRuntime: MultiplayerRuntimeCoordinator;
  readonly lifecycleOrchestrator: LifecycleOrchestrator;
  readonly editorAuthorityCoordinator: EditorAuthorityCoordinator;
  readonly sessionLifecycleCoordinator: SessionLifecycleCoordinator;
  readonly gameLaunchCoordinator: GameLaunchCoordinator;
  readonly auxiliaryAssembly: RuntimeAuxiliaryAssembly;
  readonly phase6Result: Phase6Result;
  readonly hitFeedbackBridge: unknown;
  readonly onInitialMapSync: ({ mapData }: { mapData: unknown }) => void;
}

export function bootstrapCoordinatorAssembly(ctx: CoordinatorAssemblyContext): CoordinatorAssemblyResult {
  const {
    phaseCtx,
    phaseResults,
    engine,
    modeManager,
    stateManager,
    engineController,
    mpClient,
    gameBus,
    worldRuntime,
    runtimeDiagnosticsCoordinator,
    liveCullingSystem,
    gameHUD,
    audioManager,
    gameModeManager,
    engineGameModes,
    runtimeMetricsReporterRef,
    physicsSystem,
    getActiveRuntimePlayerId,
    syncLocalPlayerToAuthoritativeSpawn,
    worldObjectAuthorityService,
    spawnSystem,
    inventorySystem,
    weaponSystem,
    undoRedoSystem,
    prefabSystem,
    saveLoadManager,
    replaySystem,
    networkSyncSystem,
    editorMenu,
    syncEditorPrefabLibrary,
    setLastEditorSnapshot,
    search,
    serverHttpUrl,
    serverWsUrl,
    launchActions,
    createUiCompositionCoordinator,
    auxiliaryAssemblyRef,
    worldRuntimeRef,
    debugManager,
    menuIdentitySystem,
    lifecycleOrchestratorRef,
    worldBuildService,
    rendererRebindService,
    playerModelSystem,
    weaponPresentationSystem,
    characterActorSystem,
    adaptiveRuntime,
    audioSystem,
    vfxMaker,
    vfxSystem,
    abilitySystem,
    hordeSystem,
    pathfindingSystem,
    spatialGridSystem,
    visibilitySystem,
    contentPipeline,
    getFocusPosition,
    netGraphBridge,
    hitFeedbackBridge,
    runtimeIssueInspectorBridge,
    worldObjectAuthorityDiagnostics,
    spriteSystems,
    collisionAuthoritySystem,
    foliageSystem,
    foliageEntityBridgeSystem,
    ui2DSystem,
    materialManager,
    featureManager,
    objectCreator,
    gasBridge,
    kernelMovementIntegration,
    inventoryHudSyncHub,
    dodStateBridge,
    teardownRegistry,
    runtimeTeardownRegistry,
    getSystem,
    stateHydrationGuard,
    SCHEMA_PATHS,
    STATE_LOADING,
    selectedArchetypeId,
    applyLocalArchetypeSelection,
    applyArchetypePresentation,
    cloneTropicalHorrorArchetypeAppearance,
    defaultServerHttpUrl,
    defaultServerWsUrl,
    pendingMatchResetMode,
    setPendingMatchResetMode,
    systemRegistry,
    appSystemContext,
    dodInspectorPlugin,
    editorShellPlugin,
    authPlugin,
    runtimeMixerPlugin,
    scriptedLevelSystem,
    inventoryGridManager,
    sceneSerializationSystem,
    titanContentPipeline,
    worldBuildService: worldBuildServiceRef,
    rendererRebindService: rendererRebindServiceRef,
    prefabPlacementSystem,
    physicsSystemRef,
    worldObjectAuthorityServiceRef,
    mpClientRef,
    gameModeManagerRef,
    gameHUDRef,
    engineGameModesRef,
    multiplayerRuntimeRef,
    sessionLifecycleCoordinatorRef,
    gameLaunchCoordinatorRef,
    editorAuthorityCoordinatorRef,
    runtimeOverlayCoordinatorRef,
    hitFeedbackBridgeRef,
    onInitialMapSync: existingOnInitialMapSync,
    registerRuntimeSystems,
    setupGameModeContext,
    registerSaveLoadHandlers,
    bootstrapRuntimeMetricsReporter,
    bootstrapRuntimeEventHandlers,
    bootstrapDebugTestEntitiesIfEnabled,
    telemetryService,
    gameplayDebugAutostart,
    Engine,
  } = ctx;

  const runtimeOverlayCoordinator = new RuntimeOverlayCoordinator({
    debugManager,
    engineController,
    modeManager,
    mpClient,
    runtimeDiagnosticsCoordinator,
    liveCullingSystem,
    gameHUD,
    audioManager,
    gameModeManager,
    engineGameModes,
    runtimeMetricsReporterRef: runtimeMetricsReporterRef,
    buildRuntimeIssueSnapshot: () => multiplayerRuntimeRef.current?.buildRuntimeIssueSnapshot() as unknown as Record<string, unknown>,
    physicsSystem,
    getActiveRuntimePlayerId,
    syncLocalPlayerToAuthoritativeSpawn,
    worldObjectAuthorityService,
    spawnSystem,
    inventorySystem,
    weaponSystem,
    undoRedoSystem,
    prefabSystem,
    saveLoadManager,
    replaySystem,
    networkSyncSystem,
    editorMenu,
    syncEditorPrefabLibrary,
    setLastEditorSnapshot,
    search,
    serverHttpUrl,
    serverWsUrl,
    launchActions,
    createUiCompositionCoordinator,
    auxiliaryAssemblyRef,
    worldRuntime: worldRuntimeRef,
  });
  runtimeTeardownRegistry.register(() => runtimeOverlayCoordinator.destroy());
  runtimeOverlayCoordinatorRef.current = runtimeOverlayCoordinator;

  const hitFeedbackBridgeResult = runtimeOverlayCoordinator.getHitFeedbackBridge();
  hitFeedbackBridgeResult.setCrosshairVisible(false);
  hitFeedbackBridgeRef.current = hitFeedbackBridgeResult;

  const multiplayerRuntime = createMultiplayerRuntimeCoordinator({
    engineController,
    mpClient,
    networkSyncSystem,
    playerModelSystem,
    weaponSystem,
    healthSystem,
    gameModeManager,
    gameHUD,
    worldRuntime,
    runtimeDiagnosticsCoordinator,
    liveCullingSystem,
    hitFeedback: hitFeedbackBridgeResult,
    overlayRuntime: runtimeOverlayCoordinator,
  });
  runtimeTeardownRegistry.register(multiplayerRuntime);
  multiplayerRuntimeRef.current = multiplayerRuntime;

  worldRuntime.setStopInputSending(() => multiplayerRuntime.stopInputSending());

  const lifecycleOrchestrator = new LifecycleOrchestrator({
    getLocalPlayerId: () => worldRuntime.getActiveRuntimePlayerId() ?? mpClient.playerId ?? null,
    getLocalPlayerEntity: () => worldRuntime.getLocalPlayerEntity(),
    hasFullNetworkSync: () => {
      if (!mpClient.connected) return true;
      return networkSyncSystem.getLastAppliedSnapshotTick() !== null;
    },
    isStateHydrated: () => (stateManager as { isHydrated: boolean }).isHydrated,
  });
  runtimeTeardownRegistry.register(lifecycleOrchestrator);
  lifecycleOrchestratorRef(lifecycleOrchestrator);
  lifecycleOrchestrator.tryTransitionTo('NETWORK_SYNC');
  (window as any).lifecycleOrchestrator = lifecycleOrchestrator;

  const playController = Engine.getPlayController();
  if (playController) {
    const typedPlayController = playController as { setOrchestrator: (orchestrator: LifecycleOrchestrator) => void; setCanvas: (canvas: HTMLCanvasElement) => void };
    typedPlayController.setOrchestrator(lifecycleOrchestrator);
    const rendererCanvas = Engine.getEngineRenderer()?.domElement as HTMLCanvasElement | undefined;
    if (rendererCanvas) {
      typedPlayController.setCanvas(rendererCanvas);
    }
    console.debug('[bootstrapClientRuntime] PlayController linked with LifecycleOrchestrator and canvas');
  }

  const onInitialMapSyncHandler = ({ mapData }: { mapData: any }): void => {
    const productionResult = contentPipeline as { applyNetworkProductionSync: (data: unknown) => { accepted: boolean; reason?: string } } | null | undefined;
    const productionSyncResult = productionResult?.applyNetworkProductionSync(mapData.productionSync ?? null);
    if (productionSyncResult && !productionSyncResult.accepted) {
      console.error('[bootstrapClientRuntime] Rejected world production sync', productionSyncResult.reason);
      return;
    }
    sceneSerializationSystem.deserializeScene(mapData, {
      authority: 'replicated',
      skipAuthoritySync: true,
    });
  };
  const onInitialMapSyncBound = onInitialMapSyncHandler;
  (mpClient as any).on('initial_map_sync', onInitialMapSyncBound);
  runtimeTeardownRegistry.register(() => {
    (mpClient as any).off('initial_map_sync', onInitialMapSyncBound);
  });

  const auxiliaryAssembly = createRuntimeAuxiliaryAssembly({
    engineController,
    stateManager,
    replaySystem,
    mpClient,
    networkSyncSystem,
    gameHUD,
    gameModeManager,
    engineGameModes,
    playerModelSystem,
    viewModelSystem: null,
    weaponPresentationSystem,
    characterActorSystem,
    runtimeDiagnosticsCoordinator,
    worldRuntime,
    multiplayerRuntime,
    healthSystem: null,
    weaponSystem,
    inventorySystem,
    prefabSystem,
    adaptiveRuntime,
    audioManager,
    audioSystem,
    vfxMaker,
    vfxSystem,
    abilitySystem,
    hordeSystem,
    pathfindingSystem,
    spatialGridSystem: spatialGridSystem ?? undefined,
    visibilitySystem: visibilitySystem ?? undefined,
    contentPipeline: titanContentPipeline as any,
    getFocusPosition,
    netGraphBridge: runtimeOverlayCoordinator.getNetGraphBridge(),
    hitFeedbackBridge: hitFeedbackBridgeResult,
    runtimeIssueInspectorBridge: runtimeOverlayCoordinator.getRuntimeIssueInspectorBridge(),
    runtimeMetricsReporterRef,
    worldObjectAuthorityDiagnostics: () => worldRuntime.getWorldObjectAuthorityDiagnostics(),
    spriteSystems,
  });
  const editorAuthorityCoordinator = createEditorAuthorityCoordinator({
    prefabSystem,
    spawnSystem,
    mpClient,
    undoRedoSystem,
    saveLoadManager,
    worldObjectAuthorityService,
    worldRuntime,
    editorMenu,
    gizmoSystem: null,
  });
  editorAuthorityCoordinatorRef.current = editorAuthorityCoordinator;

  sessionLifecycleCoordinatorRef.current = createSessionLifecycleCoordinator({
    engineController,
    stateManager,
    gameModeManager,
    gameHUD,
    worldRuntime,
    multiplayerRuntime,
    runtimeOverlayCoordinator,
    auxiliaryAssembly,
    networkSyncSystem,
    weaponSystem,
    playerModelSystem,
    worldObjectAuthorityService,
    engineGameModes,
    mpClient,
    debugManager,
    setPendingMatchResetMode: (mode) => {
      setPendingMatchResetMode(mode);
    },
  });

  gameLaunchCoordinatorRef.current = createGameLaunchCoordinator({
    engineController,
    mpClient,
    stateManager,
    worldRuntime,
    playerModelSystem,
    worldObjectAuthorityService,
    spawnSystem,
    gameHUD,
    engineGameModes,
    gameModeManager,
    sessionLifecycleCoordinator: sessionLifecycleCoordinatorRef.current,
    scriptedLevelSystem,
    multiplayerRuntime,
    audioManager,
    setPendingMatchResetMode: (mode) => {
      setPendingMatchResetMode(mode);
    },
    lifecycleOrchestrator,
    worldBuildService: worldBuildServiceRef as any,
  });

  const phase6Result = bootstrapPhase6_CoordinatorWiring(
    phaseCtx,
    {
      multiplayerRuntime,
      sessionLifecycleCoordinator: sessionLifecycleCoordinatorRef.current,
      gameLaunchCoordinator: gameLaunchCoordinatorRef.current,
      editorAuthorityCoordinator,
      auxiliaryAssembly,
    },
    () => {
      completePhase6CoordinatorWiring({
        gameLaunchCoordinator: gameLaunchCoordinatorRef.current,
        multiplayerRuntime,
        prefabSystem,
        inventorySystem,
        phaseResults,
        phaseCtx,
        systemRegistry,
        healthSystem: null,
        weaponSystem,
        mpClient,
        gameHUD,
        gasBridge,
        sessionLifecycleCoordinator: sessionLifecycleCoordinatorRef.current,
        editorAuthorityCoordinator,
        auxiliaryAssembly,
        worldObjectAuthorityService,
        kernelMovementIntegration,
      });
    },
  );
  phaseResults.set('phase6', phase6Result);

  return {
    runtimeOverlayCoordinator,
    multiplayerRuntime,
    lifecycleOrchestrator,
    editorAuthorityCoordinator,
    sessionLifecycleCoordinator: sessionLifecycleCoordinatorRef.current,
    gameLaunchCoordinator: gameLaunchCoordinatorRef.current,
    auxiliaryAssembly,
    phase6Result,
    hitFeedbackBridge: hitFeedbackBridgeResult,
    onInitialMapSync: onInitialMapSyncBound,
  };
}
