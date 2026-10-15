import * as THREE from 'three';
import { initScene, getScene } from '@engine/2-systems/render/Scene';
import { snapshotSceneRoot, replaceSceneRoot } from '@engine/2-systems/render/Scene';
import { initCamera, updateCameraAspect, getCamera } from '@engine/2-systems/render/Camera';
import { initRenderer, render, setRendererSize, getRenderer, setRenderOrigin } from '@engine/2-systems/render/Renderer';
import { initLights, updateGlobalSunlight } from '@engine/2-systems/render/Lights';
import { initFog, setFogDensity, setFogColor } from '@engine/2-systems/render/Fog';
import { startGameLoop, stopGameLoop, onUpdate, onRender } from './GameLoop';
import { initAtmosphericEffects, getAtmosphereManager } from '@engine/2-systems/render/AtmosphericEffects';
import { getCameraAuthority, getCameraStateAdapter, initCameraStateAdapter, setStateManagerProvider, setCameraAuthority, setCameraAuthorityController } from '@engine/2-systems/camera/CameraStateAdapter';
import { PS1RenderingPipeline } from '@engine/2-systems/render/PS1RenderingPipeline';
import { CrunchyModernPipeline } from '@engine/2-systems/render/CrunchyModernPipeline';
import { proxy2DManager } from '@engine/2-systems/render/Proxy2DManager';
import { runtimeFrameCostProfiler } from '@engine/4-runtime/diagnostics/debug/FrameCostProfiler';
import { LocalNetworkTransport } from '@engine/3-network/network/NetworkTransport';
import { initGameConsole, getGameConsole, GameConsole } from '@engine/4-runtime/editor/Console';
import { InputRouter } from '@engine/1-kernel/core/public-api';
import { EngineDiagnostics } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { DebugOverlay } from '@engine/4-runtime/ui/DebugOverlay';
import { ControlTower } from '@engine/4-runtime/runtime/ControlTower';
import { InventoryGridUI } from '@engine/4-runtime/ui/InventoryGridUI';
import { ResourceScope } from '../../lifecycle/ResourceScope';
import { logEvent } from '@engine/1-kernel/core/public-api';
import {
  initModeManager,
  EditorController,
  ComponentInspector,
  PlayController,
  initStateManager,
  getStateManager,
  EntityManager,
  EntityRenderer,
  SaveLoadManager,
  TransformSystem,
  SceneGraph,
  EditorMenu,
  SelectionSystem,
  GizmoSystem,
  EditorToolCoordinator,
  PrefabPlacementSystem,
  EditorPainterSystem,
  TriggerVolumeTool,
  NetworkManager,
  NetworkSyncSystem,
  ReplicationSystem,
  FeatureManager,
  EngineController,
  AppState,
  InputManager,
  SystemWatchdog,
  getSystem,
  registerSystemMetadata,
  bindSystemContext,
  type SystemContext,
  type SystemCapabilities,
  PhysGunSystem,
  InteractionManager,
  PickupSystem,
  InventoryGridManager,
  ToolbarSystem,
  DataRegistry,
  EntityAttributeStore,
  EffectSystem,
  ItemInstanceSystem,
  ResourceManager,
  SpatialPartitionSystem,
  CullingSystem,
  SpatialGridSystem,
  VisibilitySystem,
  SimulationActivationSystem,
} from '@engine/4-runtime/runtime/BootstrapKit';
import { createSystemContext } from './EngineBootstrapCore';
import { orchestrateCorridorManifest } from './CorridorOrchestrator';
import { LightingSystem } from '@engine/2-systems/gameplay/systems/rendering/LightingSystem';
import { createCapsuleCollider } from '@engine/2-systems/gameplay/game/components/ColliderComponent';
import { TerrainPenTool } from '@engine/4-runtime/editor/tools/TerrainPenTool';
import { TexturePaintTool } from '@engine/4-runtime/editor/tools/TexturePaintTool';
import type { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import { WallDraftingTool } from '@engine/4-runtime/editor/tools/WallDraftingTool';
import { SplineDraftingTool } from '@engine/4-runtime/editor/tools/SplineDraftingTool';
import { BiomeSystem } from '@engine/4-runtime/editor/tools/BiomeSystem';
import { RoomGroupingSystem } from '@engine/4-runtime/editor/tools/RoomGroupingSystem';
import { createSpotLightComponent } from '@engine/2-systems/gameplay/systems/components/LightComponent';
import { runRuntimeCapabilityAuditHook } from '@engine/4-runtime/audit/RuntimeCapabilityAudit';
import { SpatialRuntimeDebugHud } from '@engine/4-runtime/runtime/SpatialRuntimeDebugHud';
import type { SavedWorldState } from '@engine/1-kernel/core/SaveLoadManager';
import { initRuntimePerformanceMode, getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import { createInitialEngineState } from './state/engineInitialState';
import { SystemRegistry } from '@engine/1-kernel/kernel/SystemRegistry';
import { initializeEditorUIOverlay } from '@engine/4-runtime/editor/ui/EditorUIOverlay';
import { EngineConfig, EngineInstance, ContentPipelineAdapter, EngineInternalContext } from './EngineTypes';
import { mountEngineGlobalProxy, mountGlobalDebugTools, unmountGlobalDebugTools, random } from '@engine/0-foundation/foundation/EngineGlobals';
import { enableEditorRuntimeLifecycle, disableEditorRuntimeLifecycle, enablePlayRuntimeLifecycle, disablePlayRuntimeLifecycle, resolveInventoryPlayerId, getEngineMode } from './EngineLifecycleManager';
import { isTorchToggleKey, isUnmodifiedKey } from './DebugKeyPredicates';

/**
 * True when a keydown carries no modifier chord.
 *
 * RE-EXPORTED from `DebugKeyPredicates`, which owns the definition: this
 * module cannot be collected by a test (it pulls the whole engine at module
 * scope — see `systemRegistration.test.ts`), so a rule defined here would be
 * a rule nothing can pin. The torch-vs-skill-tree split it encodes lives in
 * that file's docblock.
 */
export { isTorchToggleKey, isUnmodifiedKey } from './DebugKeyPredicates';

export interface EngineBootstrapResult {
  instance: EngineInstance;
  context: EngineInternalContext;
}

export function bootstrapEngine(canvasElement: HTMLCanvasElement, options: EngineConfig = {}): EngineBootstrapResult {
  const cleanupCallbacks: Array<() => void> = [];
  // Engine-root resource scope: every cleanup registered through
  // addLifecycleCleanup lands here as well and is disposed when the engine
  // tears down. Kept in sync with the legacy array by addLifecycleCleanup.
  const engineScope = new ResourceScope();
  let localPlayerEntityId = '';
  let preferredRuntimePlayerId: string | null = null;
  let useCrunchyModernPipeline = false;

  mountEngineGlobalProxy();

  // Resolve runtime performance mode from URL / global override (before any system boots)
  initRuntimePerformanceMode();

  // Initialize Editor UI overlay BEFORE any UI systems try to use it
  try {
    initializeEditorUIOverlay();
  } catch (error) {
    console.warn('[Engine] EditorUIOverlay initialization failed:', error);
  }

  // Merge custom config
  const config: Required<EngineConfig> = {
    fogDensity: 0.08,
    fogColor: 0x1a1a1a,
    ambientLightIntensity: 0.6,
    directionalLightIntensity: 1.0,
    ...options,
  };

  // Initialize State Manager FIRST
  const initialState = createInitialEngineState(config);
  const stateManager = initStateManager(initialState);

  // Initialize core systems
  const scene = initScene();
  const camera = initCamera();
  const renderer = initRenderer(canvasElement, scene, camera);

  const entityRoot = new THREE.Group();
  entityRoot.name = 'entityRoot';
  scene.add(entityRoot);

  // Initialize additional systems
  initLights();
  initFog({
    color: config.fogColor,
    density: config.fogDensity,
  });

  // Initialize atmospheric effects
  initAtmosphericEffects({
    enableDynamicFog: false,
    enableLightingEffects: false,
    enablePostProcessing: false,
    enableCameraEffects: false,
    enableRenderingEffects: false,
  });

  // Initialize rendering pipelines (PS1 is always created for fallback)
  const renderingPipeline = new PS1RenderingPipeline(renderer, scene, camera, {
    enableResolutionScaling: true,
    internalResolutionScale: 0.6,
    enableColorQuantization: true,
    colorBits: 5,
    enableDithering: true,
    ditheringIntensity: 0.25,
    enableVertexJitter: true,
    jitterAmount: 0.001,
    enableDepthFog: true,
    fogIntensity: 0.3,
    enableFilmGrain: false,
    filmGrainIntensity: 0.0,
    enableVignette: false,
    vignetteIntensity: 0.0,
  });

  // Initialize CrunchyModern pipeline
  const crunchyModernPipeline = new CrunchyModernPipeline(renderer, window.innerWidth, window.innerHeight);
  console.log('[Engine] CrunchyModernPipeline instantiated');
  const baseSceneRenderTarget = new THREE.WebGLRenderTarget(
    window.innerWidth,
    window.innerHeight,
    {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      magFilter: THREE.LinearFilter,
      minFilter: THREE.LinearFilter,
    }
  );
  console.log('[Engine] Base scene render target created');
  crunchyModernPipeline.setBaseSceneRenderTarget(baseSceneRenderTarget);
  console.log('[Engine] Base scene render target set on pipeline');

  // Initialize entity system
  const entityManager = new EntityManager({
    enableLogging: false,
    maxEntities: 10000,
  });

  const lightingSystem = new LightingSystem(entityManager, scene, camera, {
    shadowCastDistance: 50,
    visibilityDistance: 100,
  });
  lightingSystem.start();

  // Initialize transform system
  const transformSystem = new TransformSystem(stateManager);
  entityManager.setTransformSystem(transformSystem);

  // Initialize scene graph
  const sceneGraph = new SceneGraph(stateManager, false);
  entityManager.setSceneGraph(sceneGraph);

  const entityRenderer = new EntityRenderer(entityManager, scene, entityRoot, false, stateManager, null);
  const cullingSystem = new CullingSystem(camera, scene, 0.1);
  // LEFT ENABLED, mirroring `EngineBootstrapCore.ts`. This line used to read
  // `cullingSystem.setEnabled(false)` and it was the exact failure the core
  // bootstrap documents in a long comment right above its own construction:
  // `registerForCulling` sets `frustumCulled = false` on everything it adopts,
  // because it applies a DISTANCE limit as well as the frustum. So a disabled
  // system means three.js no longer culls AND `update()` returns immediately —
  // nothing culls, and every mesh in the world is submitted every frame with no
  // error anywhere.
  //
  // It survived because this path is dormant, which is the worst possible
  // lifespan for a bug: nothing exercises it, and the day someone revives the
  // path they inherit a silent GPU regression rather than an error.
  entityRenderer.setCullingSystem(cullingSystem);

  // Initialize inventory grid system
  const inventoryGridManager = new InventoryGridManager();
  const inventoryGridUI = new InventoryGridUI(inventoryGridManager);
  const toolbarSystem = new ToolbarSystem(inventoryGridManager);

  // Initialize GAS (Gameplay Ability System) subsystems
  const gasDataRegistry = new DataRegistry();
  const gasAttributes = new EntityAttributeStore();
  const gasEffects = new EffectSystem(gasDataRegistry, gasAttributes);
  const gasItems = new ItemInstanceSystem(gasDataRegistry, gasEffects, null);

  // Initialize physics gun (play-mode object manipulation)
  const physGunSystem = new PhysGunSystem({
    camera,
    scene,
    entityManager,
    entityRenderer,
    stateManager,
    // interactionManager injected below after construction
    // Resolved per frame rather than captured. The P-editor's orthographic switch
    // REPLACES the engine camera, so a captured perspective reference makes the
    // grab ray aim into the abandoned frustum — the crosshair drifts off the
    // object and the grab lands on whatever the old camera pointed at, with
    // nothing in the log to explain it.
    getCamera: () => {
      const live = getCamera();
      return live instanceof THREE.PerspectiveCamera ? live : null;
    },
  });

  // Initialize modular interaction + highlight system
  const interactionManager = new InteractionManager({
    scene,
    // Resolved per frame rather than captured, for the same reason as the
    // PhysGun above: the P-editor's orthographic switch REPLACES the engine
    // camera, so a captured perspective reference leaves the proximity scan
    // measuring from a frustum nobody is rendering into.
    getCamera: () => {
      const live = getCamera();
      return live instanceof THREE.PerspectiveCamera ? live : null;
    },
    entityManager,
    entityRenderer,
  });

  // Wire InteractionManager into PhysGun (late-inject so both are fully constructed)
  physGunSystem.setInteractionManager(interactionManager);

  // Initialize pickup system (E key — proximity-based pick-ups)
  const pickupSystem = new PickupSystem({
    entityManager,
    interactionManager,
    scene,
    getCamera: () => {
      const live = getCamera();
      return live instanceof THREE.PerspectiveCamera ? live : null;
    },
  });
  // DELEGATED, NOT GRANTED HERE.
  //
  // This used to call `inventoryGridManager.giveItem` directly, fire-and-forget,
  // after `PickupSystem` had already destroyed the world entity — so a failed grant
  // deleted the loot. `giveItem` cannot work for a player at all: it POSTs
  // `/inventory/give`, which `requireAdminApi` answers 404 for when
  // `ADMIN_API_TOKEN` is unset and 401 for when it is set and the client sends no
  // token (it sends none).
  //
  // The grant policy now lives in `InventoryPickupService`, wired on the path the
  // app actually boots through (`bootstrapGameplayInventoryStack`). This call site
  // is kept only so a full-bootstrap session is not left unwired, and it follows
  // the same rule: hand the press over, let the handler say how it went.
  //
  // Note this whole function is unreachable — the app boots via `Engine.initCore`.
  pickupSystem.onPickup = (result, settle) => {
    const itemId = result.interactable.itemId;
    if (typeof itemId !== 'string' || itemId.length === 0) {
      settle(false);
      return;
    }
    // Local, not `giveItem`: this route has no working server grant, and a refused
    // grant must leave the item on the ground rather than delete it.
    const taken = inventoryGridManager?.addItemLocal(itemId, result.interactable.quantity ?? 1) ?? 0;
    settle(taken > 0);
  };

  const editorMenu = new EditorMenu({
    enableLogging: false,
    hotkey: 'q',
  });

  const saveLoadManager = new SaveLoadManager(entityManager, stateManager, sceneGraph, {
    enableLogging: false,
  });
  const contentPipeline: ContentPipelineAdapter | null = null;

  const localPlayerId = `player_${random.next().toString(36).substr(2, 9)}`;
  const networkTransport = new LocalNetworkTransport(50, false); // 50ms simulated latency
  const networkManager = new NetworkManager(entityManager, networkTransport, localPlayerId, false);
  const spatialPartitionSystem = new SpatialPartitionSystem(16);
  spatialPartitionSystem.bindEntityManager(entityManager);
  const spatialGridSystem = new SpatialGridSystem({ cellSize: 64, verticalExtent: 320 });
  spatialGridSystem.bindEntityManager(entityManager);
  spatialGridSystem.bindEntityRenderer(entityRenderer);
  spatialGridSystem.bindDebugScene(scene);
  const visibilitySystem = new VisibilitySystem(spatialGridSystem, camera, { cullInterval: 0.08, cellPadding: 2 });
  const simulationActivationSystem = new SimulationActivationSystem({
    spatialGrid: spatialGridSystem,
    entityManager,
    entityRenderer,
    getFocusPosition: () => {
      if (localPlayerEntityId) {
        const local = entityManager.getEntity(localPlayerEntityId);
        if (local) return local.getPosition();
      }
      return { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    },
    activationRadius: 50,
    updateInterval: 0.1,
  });

  let lastKernelTickMs = 0;
  const kernelTickUnsub = (gameBus as any).on('KERNEL_TICK_TIME', (payload: { ms?: number } | undefined) => {
    lastKernelTickMs = Number(payload?.ms ?? 0);
  });
  cleanupCallbacks.push(kernelTickUnsub);

  const spatialRuntimeDebugHud = new SpatialRuntimeDebugHud({
    updateIntervalMs: 250,
    readSnapshot: () => {
      const gridDiagnostics = spatialGridSystem.getDiagnostics() ?? {};
      const visibilityDiagnostics = visibilitySystem.getDiagnostics() ?? {};
      const activationDiagnostics = simulationActivationSystem.getDiagnostics() ?? {};
      const aiSystem = getSystem('characterActorSystem') as { getDiagnostics?: () => Record<string, unknown> } | null;
      const aiDiagnostics = aiSystem?.getDiagnostics?.() ?? {};
      const pathfindingSystem = getSystem('pathfindingSystem') as { getDebugState?: () => Record<string, unknown> } | null;
      const pathfindingDebug = pathfindingSystem?.getDebugState?.() ?? {};
      const pathfindingMetrics = (pathfindingDebug.metrics ?? {}) as Record<string, unknown>;
      const runtimeEventQueue = getSystem('runtimeEventQueue') as { getDebugState?: () => Record<string, unknown> } | null;
      const runtimeEventQueueDebug = runtimeEventQueue?.getDebugState?.() ?? {};
      const runtimeEventQueueMetrics = (runtimeEventQueueDebug.metrics ?? {}) as Record<string, unknown>;
      const runtimeSimulationDirector = getSystem('runtimeSimulationDirector') as { getDebugState?: () => Record<string, unknown> } | null;
      const runtimeSimulationDirectorDebug = runtimeSimulationDirector?.getDebugState?.() ?? {};
      const runtimeSimulationDirectorMetrics = (runtimeSimulationDirectorDebug.metrics ?? {}) as Record<string, unknown>;
      const contentPipelineDebug = (contentPipeline as ContentPipelineAdapter | null)?.getDebugState?.() ?? {};
      const contentPipelineMetrics = (contentPipelineDebug.metrics ?? {}) as Record<string, unknown>;
      const renderDiagnostics = engineDiagnostics?.getDiagnostics() ?? { frameTimeMs: 0 };

      let renderedMeshes = 0;
      for (const mesh of entityRenderer.getAllMeshes().values() ?? []) {
        if (mesh.visible) renderedMeshes += 1;
      }

      return {
        fps: frameCount > 0 ? 60 : 0,
        renderTickMs: Number(renderDiagnostics.frameTimeMs ?? 0),
        simulationTickMs: lastKernelTickMs,
        totalEntities: entityManager.getEntityCount(),
        loadedChunks: Number(contentPipelineMetrics.loadedChunks ?? 0),
        visibleCells: Number(visibilityDiagnostics.visibleCells ?? 0),
        activeCells: Number(gridDiagnostics.activeCells ?? 0),
        sleepingEntities: Number(activationDiagnostics.sleepingEntities ?? 0),
        dormantAiEntities: Number(activationDiagnostics.sleepingAiEntities ?? 0),
        renderedMeshes,
        activeAiEntities: Number(activationDiagnostics.aiTickCount ?? aiDiagnostics.lastUpdatedActors ?? 0),
        visibleMeshes: Number(visibilityDiagnostics.visibleMeshes ?? 0),
        culledMeshes: Number(visibilityDiagnostics.culledMeshes ?? 0),
        activePathJobs: Number(pathfindingMetrics.activePathJobs ?? 0),
        streamingQueueSize: Number(contentPipelineMetrics.streamingQueueSize ?? 0),
        eventQueueSize: Number(runtimeEventQueueMetrics.queueSize ?? 0),
        asyncJobs: Number(runtimeSimulationDirectorMetrics.backgroundQueueSize ?? runtimeSimulationDirectorMetrics.asyncJobsLastPump ?? 0),
        activeEncounters: Number(runtimeSimulationDirectorMetrics.activeEncounters ?? 0),
        migrations: Number(gridDiagnostics.lastMigratedEntities ?? 0),
        cellAllocations: Number(gridDiagnostics.cellAllocations ?? 0),
      };
    },
  });

  const replicationSystem = new ReplicationSystem();
  const resourceManager = new ResourceManager();
  const networkSyncSystem = new NetworkSyncSystem({
    networkManager,
    entityManager,
    replicationSystem,
    spatialPartition: spatialPartitionSystem,
    tickRate: 60,
    historySeconds: 1,
    relevanceRadius: 64,
    simulateAuthority: true,
  });

  // C3: delegate context assembly to the canonical factory in
  // EngineBootstrapCore (Single Source of Truth). The systems proxy still
  // resolves through the kernel module registry (this bootstrapper's
  // resolveSystem semantics), matching the pre-C3 behavior exactly.
  const systemContext: SystemContext = createSystemContext({
    eventBus: gameBus,
    entityManager,
    networkManager,
    networkSyncSystem,
    replicationSystem,
    resourceManager,
    resolveSystem: (name) => getSystem(name),
  });

  const systemRegistry = new SystemRegistry();

  const controlTower = new ControlTower();

  setStateManagerProvider(() => stateManager);
  const cameraAdapter = initCameraStateAdapter();
  cameraAdapter.initializeFromState();

  const modeManager = initModeManager();

  const selectionSystem = new SelectionSystem(scene, entityManager, modeManager, camera, {
    enableLogging: false,
    raycastDistance: 10000,
  });

  const gizmoSystem = new GizmoSystem(scene, stateManager, modeManager, camera, {
    enableLogging: false,
    gizmoSize: 1,
    axisLength: 2,
  });
  const editorToolCoordinator = new EditorToolCoordinator();
  gizmoSystem.setEntityManager(entityManager);
  gizmoSystem.setEntityRenderer(entityRenderer);
  gizmoSystem.setToolCoordinator(editorToolCoordinator);
  if (sceneGraph) gizmoSystem.setSceneGraph(sceneGraph);
  if (sceneGraph && selectionSystem) selectionSystem.setSceneGraph(sceneGraph);
  selectionSystem.setToolCoordinator(editorToolCoordinator);

  const componentInspector = new ComponentInspector({
    selectionSystem,
    entityManager,
    enableLogging: false,
  });

  const prefabPlacementSystem = new PrefabPlacementSystem({
    selectionSystem,
    toolCoordinator: editorToolCoordinator,
    entityManager,
    entityRenderer,
    camera,
    scene,
    enableLogging: false,
  });
  const editorPainterSystem = new EditorPainterSystem({
    toolCoordinator: editorToolCoordinator,
    placementSystem: prefabPlacementSystem,
    scene,
    enableLogging: false,
  });
  const triggerVolumeTool = new TriggerVolumeTool({
    scene,
    toolCoordinator: editorToolCoordinator,
    placementSystem: prefabPlacementSystem,
    entityManager,
    entityRenderer,
    enableLogging: false,
  });
  const terrainPenTool = new TerrainPenTool({
    scene,
    camera,
    brushRadius: 4,
    brushStrength: 0.08,
    enabled: true,
    canPaint: () => editorToolCoordinator?.getActiveTool() === 'TERRAIN',
  });
  // Phase 0: the ground-texture painter. A complete 518-line tool that was
  // never constructed — 'TEXTURE' has been a valid `EditorTool` in the kernel
  // all along (core/types.ts:51), so the mode was reserved and reachable from
  // the UI, but nothing answered to it.
  //
  // Positional constructor, unlike its siblings above which take a config
  // object. The predicate mirrors TerrainPenTool exactly: the tool asks the
  // coordinator whether it is the active mode rather than subscribing to mode
  // changes, so no teardown wiring is needed for the mode itself.
  const texturePaintTool = new TexturePaintTool(
    scene,
    camera,
    () => editorToolCoordinator?.getActiveTool() === 'TEXTURE',
  );

  const biomeSystem = new BiomeSystem();
  const roomGroupingSystem = new RoomGroupingSystem(sceneGraph);

  function spawnSpatialDebugEnemies(count: number): { requested: number; spawned: number } {
    if (!entityManager || count <= 0) {
      return { requested: count, spawned: 0 };
    }

    const referencePosition = localPlayerEntityId
      ? entityManager.getEntity(localPlayerEntityId)?.getPosition()
      : null;
    const origin = referencePosition ?? {
      x: camera.position.x,
      y: 0,
      z: camera.position.z,
    };

    let spawned = 0;
    const y = Math.max(0.5, origin.y);
    for (let i = 0; i < count; i += 1) {
      const radius = 8 + (Math.sqrt(i + 1) * 1.7);
      const angle = (i * 0.61803398875) * Math.PI * 2;
      const x = origin.x + (Math.cos(angle) * radius);
      const z = origin.z + (Math.sin(angle) * radius);

      const entity = entityManager.createEntity('SpatialDummyEnemy', {
        position: { x, y, z },
        rotation: { x: 0, y: angle, z: 0 },
      });
      entity.addComponent({
        name: 'render',
        data: {
          meshType: 'box',
          color: 0xb95f46,
          geometry: { width: 0.55, height: 1.35, depth: 0.55 },
        },
      });
      entity.addComponent({
        name: 'aiController',
        data: {
          state: 'idle',
          active: true,
        },
      });
      entity.addComponent({
        name: 'enemyAI',
        data: {
          active: true,
          sleeping: false,
        },
      });
      entityRenderer?.syncEntity(entity);
      spawned += 1;
    }

    return { requested: count, spawned };
  }

  let wallDraftingTool: WallDraftingTool | null = null;
  let splineDraftingTool: SplineDraftingTool | null = null;

  wallDraftingTool = new WallDraftingTool(scene, canvasElement, editorToolCoordinator, {
    gridSize: 1.0,
    vertexRadius: 0.08,
    lineColor: 0x00ff88,
    vertexColor: 0x00ff88,
    wallHeight: 3,
    wallThickness: 0.5,
    entityManager,
    entityRenderer,
    placementFinalizer: prefabPlacementSystem as unknown as any,
    sceneGraph,
    roomGroupingSystem: roomGroupingSystem!,
    biomeSystem: biomeSystem!,
  });

  splineDraftingTool = new SplineDraftingTool(scene, canvasElement, editorToolCoordinator, {
    gridSize: 1.0,
    pointRadius: 0.08,
    lineColor: 0x00aaff,
    pointColor: 0x00aaff,
    defaultSplineType: 'road',
    defaultWidth: 2.0,
    defaultHeight: 0.2,
    entityManager,
    entityRenderer,
    placementFinalizer: prefabPlacementSystem as unknown as any,
  });

  if (selectionSystem && gizmoSystem) {
    const activeSelectionSystem = selectionSystem;
    const syncGizmoSelection = (): void => {
      gizmoSystem.setSelectedEntityIds(activeSelectionSystem.getSelectedIds());
    };

    activeSelectionSystem.bindGizmoTransformChangeSource(gizmoSystem);
    const selectUnsub = activeSelectionSystem.onSelect(() => {
      syncGizmoSelection();
    });
    const deselectUnsub = activeSelectionSystem.onDeselect(() => {
      syncGizmoSelection();
    });
    if (selectUnsub) cleanupCallbacks.push(selectUnsub);
    if (deselectUnsub) cleanupCallbacks.push(deselectUnsub);
  }

  const editorController = new EditorController({
    moveSpeed: 8,
    minMoveSpeed: 0.5,
    maxMoveSpeed: 60,
    getSelectionSystem: () => selectionSystem as any,
    getEntityRenderer: () => entityRenderer as any,
    getGizmoSystem: () => gizmoSystem as any,
    forceSessionReset: (reason) => {
      engineController?.setRuntimeMode('editor', `editor-controller:${reason}`);
    },
  });
  const playController = new PlayController({ moveSpeed: 6 });
  playController.setScene(scene);

  const engineController = new EngineController();
  setCameraAuthorityController(engineController);

  modeManager.registerListener({
    onEnterEditor: () => {
      enableEditorRuntimeLifecycle({
        editorController,
        playController,
        selectionSystem,
        editorToolCoordinator,
        editorPainterSystem,
        triggerVolumeTool,
      });
    },
    onExitEditor: () => {
      disableEditorRuntimeLifecycle({
        editorController,
        playController,
        selectionSystem,
        editorToolCoordinator,
        editorPainterSystem,
        triggerVolumeTool,
      }, 'exit_editor');
    },
    onEnterPlay: () => {
      wallDraftingTool?.disable();
      splineDraftingTool?.disable();
      enablePlayRuntimeLifecycle({
        playController,
        editorController,
        selectionSystem,
        physGunSystem,
        pickupSystem,
        inventoryGridManager,
        inventoryGridUI,
        toolbarSystem,
        preferredRuntimePlayerId,
        networkManager,
      }, true);
    },
    onExitPlay: () => {
      editorController?.forceSessionReset('on_exit_play');
      disablePlayRuntimeLifecycle({
        playController,
        editorController,
        selectionSystem,
        physGunSystem,
        pickupSystem,
        inventoryGridManager,
        inventoryGridUI,
        toolbarSystem,
        preferredRuntimePlayerId,
        networkManager,
      });
      wallDraftingTool?.setOverlayVisible(true);
      splineDraftingTool?.setOverlayVisible(true);
    },
  });

  if (getEngineMode({ engineController, gizmoSystem }) === 'editor') {
    enableEditorRuntimeLifecycle({
      editorController,
      playController,
      selectionSystem,
      editorToolCoordinator,
      editorPainterSystem,
      triggerVolumeTool,
    });
    gizmoSystem?.enable();
  } else if (getEngineMode({ engineController, gizmoSystem }) === 'play') {
    enablePlayRuntimeLifecycle({
      playController,
      editorController,
      selectionSystem,
      physGunSystem,
      pickupSystem,
      inventoryGridManager,
      inventoryGridUI,
      toolbarSystem,
      preferredRuntimePlayerId,
      networkManager,
    }, true);
  }

  const inputRouter = new InputRouter({
    canvas: canvasElement,
    editorTool: {
      handleKeyDown: (event) => splineDraftingTool?.handleKeyDown?.(event)
        || wallDraftingTool?.handleKeyDown?.(event)
        || prefabPlacementSystem.handleKeyDown?.(event),
      handleKeyUp: (event) => splineDraftingTool?.handleKeyUp?.(event)
        || wallDraftingTool?.handleKeyUp?.(event)
        || prefabPlacementSystem.handleKeyUp?.(event),
      handlePointerDown: (event) => splineDraftingTool?.handlePointerDown?.(event)
        || wallDraftingTool?.handlePointerDown?.(event)
        || triggerVolumeTool?.handlePointerDown?.(event)
        || editorPainterSystem.handlePointerDown?.(event)
        || terrainPenTool?.handlePointerDown?.(event)
        || texturePaintTool?.handlePointerDown?.(event),
      handlePointerMove: (event) => splineDraftingTool?.handlePointerMove?.(event)
        || wallDraftingTool?.handlePointerMove?.(event)
        || triggerVolumeTool?.handlePointerMove?.(event)
        || editorPainterSystem.handlePointerMove?.(event)
        || terrainPenTool?.handlePointerMove?.(event)
        || texturePaintTool?.handlePointerMove?.(event),
      handlePointerUp: (event) => splineDraftingTool?.handlePointerUp?.(event)
        || wallDraftingTool?.handlePointerUp?.(event)
        || triggerVolumeTool?.handlePointerUp?.(event)
        || editorPainterSystem.handlePointerUp?.(event)
        || terrainPenTool?.handlePointerUp?.(event)
        || texturePaintTool?.handlePointerUp?.(event),
      handleDoubleClick: (event) => splineDraftingTool?.handleDoubleClick?.(event)
        || wallDraftingTool?.handleDoubleClick?.(event)
        || triggerVolumeTool?.handleDoubleClick?.(event)
        || editorPainterSystem.handleDoubleClick?.(event),
      handleWheel: (event) => splineDraftingTool?.handleWheel?.(event)
        || wallDraftingTool?.handleWheel?.(event)
        || triggerVolumeTool?.handleWheel?.(event)
        || editorPainterSystem.handleWheel?.(event),
    },
    editorSelection: selectionSystem ?? undefined,
    editorGizmo: gizmoSystem ?? undefined,
    editorController: editorController ?? undefined,
    playController: playController ?? undefined,
    physGun: physGunSystem ?? undefined,
    interactionSystem: pickupSystem ?? undefined,
    toolbarSystem: toolbarSystem ?? undefined,
    enableDebugOverlay: false,
  });
  const inputManager = new InputManager(inputRouter);
  inputManager.enable();

  const gameConsole = initGameConsole();

  engineController.registerSystems({
    entityManager,
    networkManager,
    renderingPipeline,
    modeManager,
    editorController,
    playController,
    selectionSystem,
    gizmoSystem,
    editorToolCoordinator,
    componentInspector,
  });

  const engineDiagnostics = new EngineDiagnostics(renderer, entityManager);
  const systemWatchdog = new SystemWatchdog(entityManager);
  const debugOverlay = new DebugOverlay({
    diagnostics: engineDiagnostics,
    getEngineState: () => engineController?.state ?? 'boot',
    getPointerLock: () => inputRouter?.isPointerLocked() ?? false,
    getSelectedEntity: () => selectionSystem?.getSelected() ?? null,
    getControlTowerSnapshot: () => controlTower?.getSnapshot() ?? null,
  });

  engineController.registerSystems({
    auxiliarySystems: {
      gizmoSystem,
      editorToolCoordinator,
      componentInspector,
      prefabPlacementSystem,
      editorPainterSystem,
      triggerVolumeTool,
      engineDiagnostics,
      systemWatchdog,
      debugOverlay,
      cullingSystem,
      spatialPartitionSystem,
      spatialGridSystem,
      visibilitySystem,
      simulationActivationSystem,
      spatialRuntimeDebugHud,
      replicationSystem,
      resourceManager,
      networkSyncSystem,
      physGunSystem,
      pickupSystem,
      interactionManager,
      inventoryGridManager,
      inventoryGridUI,
      toolbarSystem,
      lightingSystem,
    },
  });

  orchestrateCorridorManifest({
    manifest: [
      { id: 'entityManager', system: entityManager, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'stateManager', system: stateManager, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'featureManager', system: FeatureManager, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'saveLoadManager', system: saveLoadManager, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: false } },
      { id: 'engineController', system: engineController, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'networkManager', system: networkManager, capabilities: { usesEventBus: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false } },
      { id: 'renderingPipeline', system: renderingPipeline, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'modeManager', system: modeManager, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'editorController', system: editorController, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'playController', system: playController, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'selectionSystem', system: selectionSystem, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'gizmoSystem', system: gizmoSystem, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'engineDiagnostics', system: engineDiagnostics, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'systemWatchdog', system: systemWatchdog, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'controlTower', system: controlTower, capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, deterministic: false, usesSystemContext: true, usesNetworkFacade: true } },
      { id: 'debugOverlay', system: debugOverlay, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'cullingSystem', system: cullingSystem, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'spatialPartitionSystem', system: spatialPartitionSystem, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'spatialGridSystem', system: spatialGridSystem, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'visibilitySystem', system: visibilitySystem, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'simulationActivationSystem', system: simulationActivationSystem, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'spatialRuntimeDebugHud', system: spatialRuntimeDebugHud, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'replicationSystem', system: replicationSystem, capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, usesNetworkFacade: true, deterministic: true } },
      { id: 'resourceManager', system: resourceManager, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'networkSyncSystem', system: networkSyncSystem, capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false } },
      { id: 'physGunSystem', system: physGunSystem, capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true } },
      { id: 'pickupSystem', system: pickupSystem, capabilities: { usesEventBus: true, deterministic: true } },
      { id: 'interactionManager', system: interactionManager, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'inventoryGridManager', system: inventoryGridManager, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'inventoryGridUI', system: inventoryGridUI, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'toolbarSystem', system: toolbarSystem, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'dataRegistry', system: gasDataRegistry, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'attributeStore', system: gasAttributes, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'effectSystem', system: gasEffects, capabilities: { exposesDebug: true, deterministic: true } },
      { id: 'itemInstanceSystem', system: gasItems, capabilities: { exposesDebug: true, deterministic: true } },
    ],
    contextDeps: {
      eventBus: gameBus,
      entityManager,
      networkManager,
      networkSyncSystem,
      replicationSystem,
      resourceManager,
    },
    systemContext,
    strictDependencies: true,
  });

  registerSystemMetadata('entityManager', {
    displayName: 'Entity Manager',
    category: 'Core',
    order: 10,
    getState: (system) => ({
      entityCount: (system as EntityManager).getEntities().length,
    }),
  });
  registerSystemMetadata('stateManager', {
    displayName: 'State Manager',
    category: 'Core',
    order: 12,
  });
  registerSystemMetadata('featureManager', {
    displayName: 'Feature Manager',
    category: 'Core',
    order: 13,
  });
  registerSystemMetadata('saveLoadManager', {
    displayName: 'Save / Load Manager',
    category: 'Core',
    order: 14,
  });
  registerSystemMetadata('selectionSystem', {
    displayName: 'Selection System',
    category: 'Editor',
    order: 20,
    getState: (system) => ({
      selectedEntityId: (system as SelectionSystem).getSelected(),
    }),
  });
  registerSystemMetadata('gizmoSystem', {
    displayName: 'Gizmo System',
    category: 'Editor',
    order: 30,
  });
  registerSystemMetadata('playController', {
    displayName: 'Play Controller',
    category: 'Gameplay',
    order: 20,
    getState: (system) => ({
      boundEntityId: (system as PlayController).getBoundEntityId(),
      enabled: (system as PlayController).isEnabled?.() ?? false,
    }),
  });
  registerSystemMetadata('networkSyncSystem', {
    displayName: 'Network Sync System',
    category: 'Networking',
    order: 10,
    properties: [
      {
        key: 'predictionEnabled',
        label: 'Prediction Enabled',
        type: 'boolean',
        description: 'Toggle client-side prediction while inspecting reconciliation behavior.',
      },
      {
        key: 'reconciliationThreshold',
        label: 'Reconciliation Threshold',
        type: 'number',
        min: 0,
        max: 3,
        step: 0.01,
        description: 'Ignore tiny corrections to reduce visible snapping.',
      },
    ],
  });
  registerSystemMetadata('replicationSystem', {
    displayName: 'Replication System',
    category: 'Networking',
    order: 20,
  });
  registerSystemMetadata('resourceManager', {
    displayName: 'Resource Manager',
    category: 'Streaming',
    order: 10,
    properties: [
      {
        key: 'streamingEnabled',
        label: 'Streaming Enabled',
        type: 'boolean',
        description: 'Toggle runtime asset streaming without replacing the resource manager instance.',
      },
    ],
  });
  registerSystemMetadata('spatialPartitionSystem', {
    displayName: 'Spatial Partition System',
    category: 'Streaming',
    order: 20,
    properties: [
      {
        key: 'debugDrawEnabled',
        label: 'Debug Draw',
        type: 'boolean',
        description: 'Show or hide spatial partition debug visualization.',
      },
    ],
  });
  registerSystemMetadata('spatialGridSystem', {
    displayName: 'Spatial Grid System',
    category: 'Streaming',
    order: 21,
    properties: [
      {
        key: 'debugOverlayEnabled',
        label: 'Debug Overlay',
        type: 'boolean',
        description: 'Show or hide world partition cell boundaries.',
        get: (system) => (system as SpatialGridSystem).isDebugOverlayEnabled(),
        set: (system, value) => (system as SpatialGridSystem).setDebugOverlayEnabled(Boolean(value)),
      },
    ],
  });
  registerSystemMetadata('visibilitySystem', {
    displayName: 'Visibility System',
    category: 'Rendering',
    order: 16,
    properties: [
      {
        key: 'enabled',
        label: 'Enabled',
        type: 'boolean',
        description: 'Toggle cell-based frustum culling.',
        get: (system) => (system as VisibilitySystem).isEnabled(),
        set: (system, value) => (system as VisibilitySystem).setEnabled(Boolean(value)),
      },
    ],
  });
  registerSystemMetadata('simulationActivationSystem', {
    displayName: 'Simulation Activation System',
    category: 'Simulation',
    order: 16,
    properties: [
      {
        key: 'enabled',
        label: 'Enabled',
        type: 'boolean',
        description: 'Toggle distance-based activation for AI and expensive simulation.',
        get: (system) => (system as SimulationActivationSystem).isEnabled(),
        set: (system, value) => (system as SimulationActivationSystem).setEnabled(Boolean(value)),
      },
    ],
  });
  registerSystemMetadata('spatialRuntimeDebugHud', {
    displayName: 'Spatial Runtime Debug HUD',
    category: 'Diagnostics',
    order: 21,
    properties: [
      {
        key: 'enabled',
        label: 'Enabled',
        type: 'boolean',
        description: 'Toggle lightweight spatial runtime debug HUD.',
        get: (system) => (system as SpatialRuntimeDebugHud).isEnabled(),
        set: (system, value) => (system as SpatialRuntimeDebugHud).setEnabled(Boolean(value)),
      },
    ],
  });
  registerSystemMetadata('cullingSystem', {
    displayName: 'Culling System',
    category: 'Rendering',
    order: 15,
    properties: [
      {
        key: 'enabled',
        label: 'Enabled',
        type: 'boolean',
        description: 'Toggle frustum culling and LOD updates without removing the runtime service.',
        get: (system) => (system as CullingSystem).isEnabled(),
        set: (system, value) => (system as CullingSystem).setEnabled(Boolean(value)),
      },
    ],
  });
  registerSystemMetadata('engineDiagnostics', {
    displayName: 'Engine Diagnostics',
    category: 'Diagnostics',
    order: 10,
  });
  registerSystemMetadata('debugOverlay', {
    displayName: 'Debug Overlay',
    category: 'Diagnostics',
    order: 20,
  });

  gameConsole.register('mode', 'Switch engine mode: mode editor | mode play', (args) => {
    const target = (args[0] ?? '').toLowerCase();
    if (target !== 'editor' && target !== 'play') return 'Usage: mode <editor|play>';
    engineController.setRuntimeMode(target as 'editor' | 'play', 'engine-api');
    return `→ Mode set to "${target}"`;
  });

  gameConsole.register('setpos', 'Teleport camera: setpos <x> <y> <z>', (args) => {
    if (args.length < 3) return 'Usage: setpos <x> <y> <z>';
    const [x, y, z] = args.map(Number);
    if ([x, y, z].some(isNaN)) return 'Error: x/y/z must be numbers';
    const cam = getCamera();
    if (!cam) return 'Error: camera not available';
    cam.position.set(x, y, z);
    return `→ Camera moved to (${x}, ${y}, ${z})`;
  });

  gameConsole.register('speed', 'Set camera move speed: speed <value>', (args) => {
    const s = Number(args[0]);
    if (isNaN(s) || s <= 0) return 'Usage: speed <positive number>';
    editorController.setMoveSpeed(s);
    playController.setMoveSpeed(s);
    return `→ Move speed set to ${s} u/s`;
  });

  gameConsole.register('list', 'List engine info: list entities | list mode', (args) => {
    const sub = (args[0] ?? '').toLowerCase();
    if (sub === 'entities') {
      return `Entities: ${entityManager.getEntityCount()}`;
    }
    if (sub === 'mode') {
      return `Current mode: ${engineController.getRuntimeMode()}`;
    }
    return 'Usage: list <entities|mode>';
  });

  gameConsole.register('fog', 'Set fog density: fog <0..1>', (args) => {
    const d = Number(args[0]);
    if (isNaN(d)) return 'Usage: fog <density 0..1>';
    setFogDensity(d);
    return `→ Fog density set to ${d}`;
  });

  gameConsole.register('give', 'Give item: give <itemId> [qty]', (args) => {
    if (!args[0]) return 'Usage: give <itemId> [quantity]';
    const qty = parseInt(args[1] ?? '1', 10) || 1;
    const itemId = args[0];
    inventoryGridManager?.giveItem(itemId, qty).then((ok) => {
      gameConsole.log(ok ? `→ Gave ${qty}× ${itemId}` : '✕ Failed – unknown item or inventory full');
    });
    return `Requesting ${qty}× ${itemId}…`;
  });

  gameConsole.register('inv', 'Inventory: inv open | inv close | inv info', (args) => {
    const sub = (args[0] ?? '').toLowerCase();
    if (sub === 'open')  { inventoryGridUI?.open();  return 'Inventory opened'; }
    if (sub === 'close') { inventoryGridUI?.close(); return 'Inventory closed'; }
    const count = inventoryGridManager?.getInventory()?.items.length ?? 0;
    return `Inventory: ${count} item(s) in backpack`;
  });

  gameConsole.register('feature', 'Toggle feature: feature <key>', (args) => {
    const key = args[0];
    if (!key) return 'Usage: feature <multiplayer|enemyAI|weapons|fog|audio|visualEffects|proceduralLevels|debugTools>';
    try {
      const state = FeatureManager.toggle(key as any);
      return `→ ${key}: ${state ? 'ON' : 'OFF'}`;
    } catch {
      return `Error: unknown feature key '${key}'`;
    }
  });

  modeManager.registerListener({
    onEnterEditor: () => FeatureManager.onEnterEditor(),
    onEnterPlay:   () => FeatureManager.onEnterPlay(),
  });

  stateManager.subscribe('fog.density', (value: any) => {
    setFogDensity(value);
  });
  stateManager.subscribe('fog.color', (value: any) => {
    setFogColor(value);
  });

  const handleWindowResize = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;

    updateCameraAspect(width, height);
    setRendererSize(width, height);

    if (baseSceneRenderTarget) {
      baseSceneRenderTarget.setSize(width, height);
    }

    renderingPipeline.onWindowResize();
  };
  window.addEventListener('resize', handleWindowResize);
  cleanupCallbacks.push(() => window.removeEventListener('resize', handleWindowResize));

  let prefabDragOverHandler: ((event: DragEvent) => void) | null = null;
  if (prefabDragOverHandler) {
    window.removeEventListener('dragover', prefabDragOverHandler, true);
  }

  prefabDragOverHandler = (event: DragEvent) => {
    const types = event.dataTransfer?.types ? Array.from(event.dataTransfer.types) : [];
    if (!types.includes('EDITOR_SPAWN_PREFAB') && !types.includes('application/x-editor-prefab')) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  };
  window.addEventListener('dragover', prefabDragOverHandler, true);
  cleanupCallbacks.push(() => window.removeEventListener('dragover', prefabDragOverHandler!, true));

  const playerCreatedUnsub = entityManager.onEntityCreated((entity) => {
    if (entity.getComponent('localPlayer')) {
      if (entity.id && entity.id !== localPlayerEntityId) {
        localPlayerEntityId = entity.id;
        console.log(`[Engine] Local player entity registered for torch: ${localPlayerEntityId}`);
      }
    }
  });
  if (playerCreatedUnsub) cleanupCallbacks.push(playerCreatedUnsub);

  const keydownHandler = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === 'g' && isUnmodifiedKey(event)) {
      console.log('[Engine] G key pressed - toggling graphics pipeline');
      useCrunchyModernPipeline = !useCrunchyModernPipeline;
      event.preventDefault();
    }
    // SHIFT+T, not plain T. Plain T is the frontier skill tree's key
    // (`SkillPanel`), and while both handlers answered to plain T a single
    // press opened the skill tree AND flipped the player's torch — two
    // features, one key, no error anywhere. This is a debug binding; the
    // skill tree is a player feature; the debug one moves.
    if (event.shiftKey && isTorchToggleKey(event)) {
      const localPlayer = localPlayerEntityId ? entityManager.getEntity(localPlayerEntityId) : null;
      if (localPlayer) {
        const lightComp = localPlayer.getComponent('light');
        if (lightComp) {
          lightComp.data.visible = !(lightComp.data.visible ?? true);
          console.log(`[Engine] Player torch ${lightComp.data.visible ? 'ON' : 'OFF'}`);
        } else {
          console.warn(`[Engine] Local player has no light component`);
        }
      } else {
        console.warn(`[Engine] Local player not found (ID: ${localPlayerEntityId})`);
      }
      event.preventDefault();
    }
    if ((event.key === 'F9' || event.code === 'F9') && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const grid = spatialGridSystem;
      if (grid) {
        const next = !grid.isDebugOverlayEnabled();
        grid.setDebugOverlayEnabled(next);
      }
      event.preventDefault();
    }
    if ((event.key === 'F10' || event.code === 'F10') && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      spawnSpatialDebugEnemies(100);
      event.preventDefault();
    }
  };
  window.addEventListener('keydown', keydownHandler);
  cleanupCallbacks.push(() => window.removeEventListener('keydown', keydownHandler));

  mountGlobalDebugTools(
    (count: number) => {
      const parsed = Number.isFinite(count) ? Math.floor(count) : 0;
      const spawnCount = Math.max(0, Math.min(10000, parsed));
      return spawnSpatialDebugEnemies(spawnCount);
    },
    {
      dumpCells: () => spatialGridSystem.getCellSnapshots() ?? [],
      playerCell: () => {
        const position = localPlayerEntityId
          ? entityManager.getEntity(localPlayerEntityId)?.getPosition()
          : null;
        if (!position || !spatialGridSystem) {
          return null;
        }
        const cellId = spatialGridSystem.getCellFromWorldPosition(position.x, position.z);
        return {
          cellId,
          position,
          cell: spatialGridSystem.getCell(cellId) ?? null,
        };
      },
      findEntity: (entityId: string) => {
        if (!spatialGridSystem) return null;
        const entity = entityManager.getEntity(entityId) ?? null;
        const cellId = spatialGridSystem.getCellForEntity(entityId);
        return {
          entityId,
          exists: Boolean(entity),
          cellId: cellId ?? null,
          cell: cellId ? spatialGridSystem.getCell(cellId) ?? null : null,
          position: entity?.getPosition() ?? null,
          active: entity?.isActive ?? null,
        };
      },
      memoryMetrics: () => ({
        spatialGrid: spatialGridSystem.getDiagnostics() ?? null,
        visibility: visibilitySystem.getDiagnostics() ?? null,
        activation: simulationActivationSystem.getDiagnostics() ?? null,
        totalEntities: entityManager.getEntityCount(),
        renderedMeshes: (() => {
          let visible = 0;
          let total = 0;
          for (const mesh of entityRenderer.getAllMeshes().values() ?? []) {
            total += 1;
            if (mesh.visible) visible += 1;
          }
          return { total, visible };
        })(),
      }),
      validateHotReload: () => {
        const registry = systemRegistry;
        const cells = spatialGridSystem.getCellSnapshots() ?? [];
        const uniqueCellIds = new Set(cells.map((cell) => cell.id));
        return {
          overlayEnabled: spatialGridSystem.isDebugOverlayEnabled(),
          duplicateCellIds: cells.length - uniqueCellIds.size,
          hasDuplicateSystems: registry ? !registry.validateNoDuplicates() : null,
          cellCount: cells.length,
        };
      },
    },
  );
  cleanupCallbacks.push(() => unmountGlobalDebugTools());

  let kernelInjectionAttempts = 0;
  let frameCount = 0;

  const renderUnsub = onRender(() => {
    if (entityRenderer && !entityRenderer.kernel && kernelInjectionAttempts < 100) {
      const now = performance.now();
      if (now - lastKernelTickMs > 50) {
        try {
          const dummyEnemySystem = getSystem('dummy_enemy_system');
          if (dummyEnemySystem && (dummyEnemySystem as any).kernel) {
            entityRenderer.setKernel((dummyEnemySystem as any).kernel);
            kernelInjectionAttempts++;
            lastKernelTickMs = now;
            console.log('[Engine] Kernel injection attempt', kernelInjectionAttempts);
          }
        } catch (error) {
          kernelInjectionAttempts++;
          lastKernelTickMs = now;
        }
      }
    }

    if (entityRenderer) {
      try {
        entityRenderer.update();
      } catch (error) {
        console.warn('[Engine] EntityRenderer update error:', error);
      }
    }

    const mode = getRuntimePerformanceMode();
    const shouldProfile = mode === RuntimePerformanceMode.DEV || runtimeFrameCostProfiler.isSamplingFrame();
    const activeCamera = getCamera() ?? camera;
    if (!activeCamera) {
      return;
    }

    try {
      if (shouldProfile) {
        runtimeFrameCostProfiler.measure('render:frame', () => {
          if (useCrunchyModernPipeline && crunchyModernPipeline && baseSceneRenderTarget) {
            if (frameCount % 60 === 0) {
              console.log('[Engine] Rendering with CrunchyModern pipeline (profiled)');
            }
            try {
              renderer.setRenderTarget(baseSceneRenderTarget);
              renderer.clear(true, true, true);
              renderer.render(scene, activeCamera);
              renderer.setRenderTarget(null);
              crunchyModernPipeline.update();
            } catch (renderError) {
              console.error('[Engine] Error in CrunchyModern render', renderError);
              try {
                renderingPipeline.render();
              } catch (fallbackError) {
                console.error('[Engine] Error in fallback rendering pipeline', fallbackError);
              }
            }
          } else if (renderingPipeline) {
            try {
              renderingPipeline.render();
            } catch (pipelineError) {
              console.error('[Engine] Error in PS1 rendering pipeline', pipelineError);
            }
          } else {
            try {
              render();
            } catch (renderError) {
              console.error('[Engine] Error in basic render', renderError);
            }
          }
        });
      } else {
        if (useCrunchyModernPipeline && crunchyModernPipeline && baseSceneRenderTarget) {
          if (frameCount % 60 === 0) {
            console.log('[Engine] Rendering with CrunchyModern pipeline');
          }
          try {
            renderer.setRenderTarget(baseSceneRenderTarget);
            renderer.clear(true, true, true);
            proxy2DManager.renderProxyTargets(
              renderer,
              activeCamera,
              frameCount,
              (sourceEntityId) => entityRenderer?.getMeshForEntity(sourceEntityId),
            );
            renderer.render(scene, activeCamera);
            renderer.setRenderTarget(null);
            crunchyModernPipeline.update();
          } catch (renderError) {
            console.error('[Engine] Error in CrunchyModern render (non-profiled)', renderError);
            try {
              renderingPipeline.render();
            } catch (fallbackError) {
              console.error('[Engine] Error in fallback rendering pipeline', fallbackError);
            }
          }
        } else if (renderingPipeline) {
          try {
            renderingPipeline.render();
          } catch (pipelineError) {
            console.error('[Engine] Error in PS1 rendering pipeline', pipelineError);
          }
        } else {
          try {
            render();
          } catch (renderError) {
            console.error('[Engine] Error in basic render (non-profiled)', renderError);
          }
        }
      }
    } catch (outerError) {
      console.error('[Engine] Unexpected error in render loop:', outerError);
    }
    frameCount += 1;
  });
  cleanupCallbacks.push(renderUnsub);

  const updateUnsub = onUpdate((dt: number) => {
    const activeCamera = getCamera() ?? camera;
    updateGlobalSunlight(activeCamera.position);
    engineController.update(dt);
  });
  cleanupCallbacks.push(updateUnsub);

  try {
    const dummyEnemySystem = getSystem('dummy_enemy_system');
    if (dummyEnemySystem && (dummyEnemySystem as any).kernel) {
      (globalThis as any).__dummyEnemySystem = dummyEnemySystem;
      if (entityRenderer) {
        entityRenderer.setKernel((dummyEnemySystem as any).kernel);
      }
    }
  } catch {
    // DummyEnemySystem might not be registered yet, will inject on first render
  }

  // ── Chunk-seed worker pool ───────────────────────────────────────────────
  //
  // DELIBERATELY NOT HERE.
  //
  // `EngineBootstrapper` is not on the default boot route: the bootloader
  // imports `bootstrapClientRuntime`, which reaches core through
  // `Engine.initCore()` → `bootstrapCoreEngine`. An earlier revision of this
  // file constructed the pool, and the result was a build that compiled,
  // booted, and had no pool at all — `window.__chunkSeedPool` was undefined and
  // nothing logged an error. The pool now lives in `EngineBootstrapCore`,
  // beside the floating-origin bind for the same reason.
  //
  // Constructing it twice would also be wrong: two pools means two sets of
  // worker realms, two handshakes, and two teardown paths racing to terminate
  // realms the other still owns.

  runRuntimeCapabilityAuditHook();

  console.log('Engine initialized');
  logEvent('engine', 'Engine bootstrap complete');
  gameConsole.log('System bootstrap complete');

  const teardownWhiteboxTool = (): void => {
    triggerVolumeTool?.destroy();
    texturePaintTool?.dispose();
  };
  cleanupCallbacks.push(teardownWhiteboxTool);

  // Floating origin, mirroring the identical wiring in `EngineBootstrapCore`.
  //
  // Both bootstrap paths build an `EngineInternalContext`, and the context type
  // now requires the holder — so this file has to supply one. Supplying
  // `{ current: null }` would have been the smaller edit and would have been
  // wrong: the monolithic path renders through its OWN `renderingPipeline`, so
  // an unbound origin here means the floating origin works in one boot mode and
  // is silently absent in the other. Same failure mode as wiring only two of
  // the three render entry points, one level up.
  const renderOriginHolder: { current: RenderOriginShift | null } = { current: null };
  const originRebase = new OriginRebaseSystem();
  originRebase.bind({
    rendererModule: { setRenderOrigin },
    ps1Pipeline: renderingPipeline,
    renderOriginHolder,
  });
  cleanupCallbacks.push(() => originRebase.dispose());

  const context: EngineInternalContext = {
    scene,
    camera,
    renderer,
    stateManager,
    entityManager,
    entityRenderer,
    selectionSystem,
    gizmoSystem,
    componentInspector,
    editorToolCoordinator,
    prefabPlacementSystem,
    editorPainterSystem,
    triggerVolumeTool,
    terrainPenTool,
    texturePaintTool,
    wallDraftingTool,
    splineDraftingTool,
    biomeSystem,
    roomGroupingSystem,
    networkManager,
    networkSyncSystem,
    replicationSystem,
    resourceManager,
    spatialPartitionSystem,
    cullingSystem,
    spatialGridSystem,
    visibilitySystem,
    simulationActivationSystem,
    lightingSystem,
    spatialRuntimeDebugHud,
    modeManager,
    saveLoadManager,
    contentPipeline: null,
    transformSystem,
    sceneGraph,
    editorMenu,
    gameConsole,
    physGunSystem,
    editorController,
    playController,
    localPlayerEntityId,
    interactionManager,
    pickupSystem,
    frameCount,
    inventoryGridManager,
    inventoryGridUI,
    toolbarSystem,
    // Replaced by the gameplay inventory stack; see bindEngineInventoryStack.
    inventoryPickupService: null,
    preferredRuntimePlayerId: null,
    engineScope,
    cleanupCallbacks,
    gasDataRegistry,
    gasAttributes,
    gasEffects,
    gasItems,
    engineController,
    inputRouter,
    inputManager,
    engineDiagnostics,
    systemWatchdog,
    controlTower,
    debugOverlay,
    systemContext,
    systemRegistry,
    useCrunchyModernPipeline: false,
    baseSceneRenderTarget,
    renderingPipeline,
    crunchyModernPipeline,
    renderOrigin: renderOriginHolder,
  };

  return {
    instance: { scene, camera, renderer },
    context,
  };
}
