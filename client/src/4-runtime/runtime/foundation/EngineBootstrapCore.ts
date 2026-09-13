import * as THREE from 'three';
import { initScene } from '@engine/2-systems/render/Scene';
import { initCamera } from '@engine/2-systems/render/Camera';
import { initRenderer } from '@engine/2-systems/render/Renderer';
import { initLights } from '@engine/2-systems/render/Lights';
import { initFog } from '@engine/2-systems/render/Fog';
import { initAtmosphericEffects } from '@engine/2-systems/render/AtmosphericEffects';
import { PS1RenderingPipeline } from '@engine/2-systems/render/PS1RenderingPipeline';
import { CrunchyModernPipeline } from '@engine/2-systems/render/CrunchyModernPipeline';
import { EntityManager } from '@engine/4-runtime/runtime/BootstrapKit';
import { EditorMenu } from '@engine/4-runtime/runtime/BootstrapKit';
import { LightingSystem } from '@engine/2-systems/gameplay/systems/rendering/LightingSystem';
import { TransformSystem } from '@engine/4-runtime/runtime/BootstrapKit';
import { SceneGraph } from '@engine/4-runtime/runtime/BootstrapKit';
import { EntityRenderer } from '@engine/4-runtime/runtime/BootstrapKit';
import { CullingSystem } from '@engine/4-runtime/runtime/BootstrapKit';
import { SpatialGridSystem } from '@engine/4-runtime/runtime/BootstrapKit';
import { VisibilitySystem } from '@engine/4-runtime/runtime/BootstrapKit';
import { initStateManager } from '@engine/4-runtime/runtime/BootstrapKit';
import { DataRegistry } from '@engine/4-runtime/runtime/BootstrapKit';
import { EntityAttributeStore } from '@engine/4-runtime/runtime/BootstrapKit';
import { EffectSystem } from '@engine/4-runtime/runtime/BootstrapKit';
import { ItemInstanceSystem } from '@engine/4-runtime/runtime/BootstrapKit';
import { createInitialEngineState } from './state/engineInitialState';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';
import { initRuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import { bindRuntimeRegistry } from '@engine/1-kernel/core/public-api';
import { initCameraStateAdapter, setStateManagerProvider } from '@engine/2-systems/camera/CameraStateAdapter';
import { initModeManager, EngineController, NetworkManager, NetworkSyncSystem, ReplicationSystem, ResourceManager, SpatialPartitionSystem, SaveLoadManager, createNetworkFacade, createReplicationFacade, createSystemAccessProxy } from '@engine/4-runtime/runtime/BootstrapKit';
import { SystemRegistry } from '@engine/1-kernel/kernel/SystemRegistry';
import { setCameraAuthorityController } from '@engine/2-systems/camera/CameraStateAdapter';
import { onRender, onUpdate } from './GameLoop';
import { getCamera } from '@engine/2-systems/render/Camera';
import { updateGlobalSunlight } from '@engine/2-systems/render/Lights';
import { updateCameraAspect } from '@engine/2-systems/render/Camera';
import { setRendererSize } from '@engine/2-systems/render/Renderer';
import { LocalNetworkTransport } from '@engine/3-network/network/NetworkTransport';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemContext } from '@engine/1-kernel/core/public-api';
import { ResourceScope } from '../../lifecycle/ResourceScope';
import type { EngineConfig, EngineInstance, EngineInternalContext } from './EngineTypes';

export interface EngineBootstrapResult {
  instance: EngineInstance;
  context: EngineInternalContext;
}

/**
 * C3 — CANONICAL SYSTEM CONTEXT DEPENDENCIES.
 *
 * The single input contract for context creation. Mirrors CorridorOrchestrator's
 * OrchestrationContextDeps shape so both boot paths (bootstrapCoreEngine and
 * corridor orchestration) feed the SAME factory with the SAME field names.
 */
export interface SystemContextDependencies {
  eventBus: import('@engine/1-kernel/core/EventBus').EventBus<import('@engine/1-kernel/core/types').GameEvents>;
  entityManager: import('@engine/1-kernel/core/EntityManager').EntityManager | null;
  networkManager: import('@engine/3-network/network/NetworkManager').NetworkManager | null;
  networkSyncSystem: import('@engine/3-network/network/NetworkSyncSystem').NetworkSyncSystem | null;
  replicationSystem: import('@engine/3-network/network/ReplicationSystem').ReplicationSystem | null;
  multiplayerClient?: import('@engine/3-network/network/MultiplayerClient').MultiplayerClient | null;
  resourceManager: import('@engine/2-systems/gameplay/systems/assets/ResourceManager').ResourceManager | null;
  resolveSystem?: <T = unknown>(name: string) => T | null;
}

/**
 * C3 — CANONICAL SYSTEM CONTEXT FACTORY (Single Source of Truth).
 *
 * The ONLY place a SystemContext object may be assembled. All three boot
 * paths (EngineBootstrapCore, EngineBootstrapper, CorridorOrchestrator)
 * delegate here, guaranteeing the ~60 systems receive a 100% identical
 * context structure: same facade wiring, same lazy systems proxy shape,
 * same resolveSystem semantics.
 *
 * Circular-import safety: this module (EngineBootstrapCore) imports only
 * from 0-foundation/1-kernel/2-systems/3-network — never from the sibling
 * orchestrators; they import FROM here. No cycles.
 */
export function createSystemContext(deps: SystemContextDependencies): SystemContext {
  const resolveSystem = deps.resolveSystem ?? ((name: string) => null);
  return {
    eventBus: deps.eventBus,
    entityManager: deps.entityManager,
    network: createNetworkFacade({
      networkManager: deps.networkManager,
      networkSyncSystem: deps.networkSyncSystem,
      replicationSystem: deps.replicationSystem,
      multiplayerClient: deps.multiplayerClient,
    }),
    replication: createReplicationFacade(deps.replicationSystem),
    resources: deps.resourceManager,
    systems: createSystemAccessProxy((name) => resolveSystem(name)),
    resolveSystem,
  };
}

export function bootstrapCoreEngine(canvasElement: HTMLCanvasElement, options: EngineConfig = {}): EngineBootstrapResult {
  const cleanupCallbacks: Array<() => void> = [];
  // Engine-root resource scope (see EngineBootstrapper for rationale).
  const engineScope = new ResourceScope();
  let useCrunchyModernPipeline = false;

  mountEngineGlobalProxy();
  initRuntimePerformanceMode();

  const config: Required<EngineConfig> = {
    fogDensity: 0.08,
    fogColor: 0x1a1a1a,
    ambientLightIntensity: 0.6,
    directionalLightIntensity: 1.0,
    ...options,
  };

  const initialState = createInitialEngineState(config);
  const stateManager = initStateManager(initialState);

  const scene = initScene();
  const camera = initCamera();
  const renderer = initRenderer(canvasElement, scene, camera);

  const getWebGLContextInfo = (): { vendor: string; renderer: string } | null => {
    try {
      const gl = renderer.getContext() as WebGLRenderingContext | WebGL2RenderingContext | null;
      if (!gl) {
        return null;
      }

      const vendor = String((gl as any).getParameter((gl as any).VENDOR) ?? 'unknown');
      const rendererInfo = String((gl as any).getParameter((gl as any).RENDERER) ?? 'unknown');
      return { vendor, renderer: rendererInfo };
    } catch {
      return null;
    }
  };

  if (typeof window !== 'undefined') {
    (window as any).__Engine = {
      ...(window as any).__Engine ?? {},
      getWebGLContextInfo,
    };
  }

  initLights();
  initFog({
    color: config.fogColor,
    density: config.fogDensity,
  });

  initAtmosphericEffects({
    enableDynamicFog: false,
    enableLightingEffects: false,
    enablePostProcessing: false,
    enableCameraEffects: false,
    enableRenderingEffects: false,
  });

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

  const crunchyModernPipeline = new CrunchyModernPipeline(renderer, window.innerWidth, window.innerHeight);
  const baseSceneRenderTarget = new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    magFilter: THREE.LinearFilter,
    minFilter: THREE.LinearFilter,
  });
  crunchyModernPipeline.setBaseSceneRenderTarget(baseSceneRenderTarget);

  const entityManager = new EntityManager({
    enableLogging: false,
    maxEntities: 10000,
  });

  const lightingSystem = new LightingSystem(entityManager, scene, camera, {
    shadowCastDistance: 50,
    visibilityDistance: 100,
  });
  lightingSystem.start();

  const transformSystem = new TransformSystem(stateManager);
  entityManager.setTransformSystem(transformSystem);

  const sceneGraph = new SceneGraph(stateManager, false);
  entityManager.setSceneGraph(sceneGraph);

  const entityRenderer = new EntityRenderer(entityManager, scene, false, stateManager, null);
  const cullingSystem = new CullingSystem(camera, scene, 0.1);
  cullingSystem.setEnabled(false);
  entityRenderer.setCullingSystem(cullingSystem);

  const spatialGridSystem = new SpatialGridSystem({ cellSize: 64, verticalExtent: 320 });
  spatialGridSystem.bindEntityManager(entityManager);
  spatialGridSystem.bindEntityRenderer(entityRenderer);
  spatialGridSystem.bindDebugScene(scene);

  const visibilitySystem = new VisibilitySystem(spatialGridSystem, camera, {
    cullInterval: 0.08,
    cellPadding: 2,
  });

  const gasDataRegistry = new DataRegistry();
  const gasAttributes = new EntityAttributeStore();
  const gasEffects = new EffectSystem(gasDataRegistry, gasAttributes);
  const gasItems = new ItemInstanceSystem(gasDataRegistry, gasEffects, null);

  // Unidirectional DI: supply the camera adapter's state-store provider from
  // the bootstrap layer (4-runtime → 2-systems). Must run before the adapter
  // constructs/subscribes.
  setStateManagerProvider(() => stateManager);
  const cameraAdapter = initCameraStateAdapter();
  cameraAdapter.initializeFromState();
  const modeManager = initModeManager();
  const engineController = new EngineController();
  setCameraAuthorityController(engineController);

  const saveLoadManager = new SaveLoadManager(entityManager, stateManager, sceneGraph, {
    enableLogging: false,
  });

  const localPlayerId = `player_${Math.random().toString(36).slice(2, 11)}`;
  const networkTransport = new LocalNetworkTransport(50, false);
  const networkManager = new NetworkManager(entityManager, networkTransport, localPlayerId, false);
  const spatialPartitionSystem = new SpatialPartitionSystem(16);
  spatialPartitionSystem.bindEntityManager(entityManager);
  const replicationSystem = new ReplicationSystem();
  const resourceManager = new ResourceManager();
  const editorMenu = new EditorMenu({ enableLogging: false });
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

  // PHASE 3 RUNTIME WIRING: one canonical SystemRegistry container for the
  // whole engine (the merged kernel SystemRegistry IS the unified registry).
  // C (core module singleton) binds its storage to it, ending the two-tier
  // split. bindRuntimeRegistry migrates any pre-bootstrap corridor
  // registrations into the container.
  const systemRegistry = new SystemRegistry({
    messagePrefix: '[SystemRegistry]',
  });
  bindRuntimeRegistry(systemRegistry);
  systemRegistry.registerSystem('entityManager', entityManager, 'core');
  systemRegistry.registerSystem('networkManager', networkManager, 'core');
  systemRegistry.registerSystem('networkSyncSystem', networkSyncSystem, 'core');
  systemRegistry.registerSystem('replicationSystem', replicationSystem, 'core');
  systemRegistry.registerSystem('spatialPartitionSystem', spatialPartitionSystem, 'core');
  systemRegistry.registerSystem('resourceManager', resourceManager, 'core');
  systemRegistry.registerSystem('cullingSystem', cullingSystem, 'core');
  systemRegistry.registerSystem('spatialGridSystem', spatialGridSystem, 'core');
  systemRegistry.registerSystem('visibilitySystem', visibilitySystem, 'core');
  systemRegistry.registerSystem('effectSystem', gasEffects, 'core');
  systemRegistry.registerSystem('itemInstanceSystem', gasItems, 'core');

  const systemContext = createSystemContext({
    eventBus: gameBus,
    entityManager,
    networkManager,
    networkSyncSystem,
    replicationSystem,
    resourceManager,
    // PHASE 3: the two-tier lookup (phase registry -> kernel module
    // singleton) is centralized in the runtime container — both B and C
    // resolve through the same instance, so a single scoped lookup
    // replaces the hand-rolled fallback chain.
    resolveSystem: (name: string) => systemRegistry.getSystem(name) as any,
  });

  if (!systemContext.systems['entityManager']) {
    throw new Error('[EngineCoreBootstrap] Core system access proxy failed to resolve entityManager');
  }

  if (typeof window !== 'undefined') {
    (window as any).__engineCoreBootstrapValidated = true;
  }

  networkManager.setSystemContext(systemContext);
  networkSyncSystem.setSystemContext(systemContext);

  const renderUnsub = onRender(() => {
    const activeCamera = getCamera() ?? camera;
    if (!activeCamera) {
      return;
    }

    if (useCrunchyModernPipeline && crunchyModernPipeline && baseSceneRenderTarget) {
      try {
        renderer.setRenderTarget(baseSceneRenderTarget);
        renderer.clear(true, true, true);
        renderer.render(scene, activeCamera);
        renderer.setRenderTarget(null);
        crunchyModernPipeline.update();
      } catch (renderError) {
        console.error('[Engine Core] CrunchyModern render failed', renderError);
        try {
          renderingPipeline.render();
        } catch (fallbackError) {
          console.error('[Engine Core] Fallback rendering failed', fallbackError);
        }
      }
    } else {
      try {
        renderingPipeline.render();
      } catch (pipelineError) {
        console.error('[Engine Core] PS1 pipeline render failed', pipelineError);
      }
    }
  });
  cleanupCallbacks.push(renderUnsub);

  const updateUnsub = onUpdate((dt: number) => {
    const activeCamera = getCamera() ?? camera;
    updateGlobalSunlight(activeCamera.position);
    engineController.update(dt);
  });
  cleanupCallbacks.push(updateUnsub);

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

  const context: EngineInternalContext = {
    scene,
    camera,
    renderer,
    stateManager,
    entityManager,
    entityRenderer,
    selectionSystem: null,
    gizmoSystem: null,
    componentInspector: null,
    editorToolCoordinator: null,
    prefabPlacementSystem: null,
    editorPainterSystem: null,
    triggerVolumeTool: null,
    terrainPenTool: null,
    wallDraftingTool: null,
    splineDraftingTool: null,
    biomeSystem: null,
    roomGroupingSystem: null,
    networkManager,
    networkSyncSystem,
    replicationSystem,
    resourceManager,
    spatialPartitionSystem,
    cullingSystem,
    spatialGridSystem,
    visibilitySystem,
    simulationActivationSystem: null,
    lightingSystem,
    spatialRuntimeDebugHud: null,
    modeManager,
    saveLoadManager,
    contentPipeline: null,
    transformSystem,
    sceneGraph,
    editorMenu,
    gameConsole: null,
    physGunSystem: null,
    editorController: null,
    playController: null,
    localPlayerEntityId: '',
    interactionManager: null,
    pickupSystem: null,
    frameCount: 0,
    inventoryGridManager: null,
    inventoryGridUI: null,
    toolbarSystem: null,
    preferredRuntimePlayerId: null,
    engineScope,
    cleanupCallbacks,
    gasDataRegistry,
    gasAttributes,
    gasEffects,
    gasItems,
    engineController,
    inputRouter: null,
    inputManager: null,
    engineDiagnostics: null,
    systemWatchdog: null,
    controlTower: null,
    debugOverlay: null,
    systemContext,
    systemRegistry,
    useCrunchyModernPipeline: false,
    baseSceneRenderTarget,
    renderingPipeline,
    crunchyModernPipeline,
  };

  return {
    instance: { scene, camera, renderer },
    context,
  };
}
