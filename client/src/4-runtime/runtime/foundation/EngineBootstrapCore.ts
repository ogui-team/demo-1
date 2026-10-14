import * as THREE from 'three';
import { initScene } from '@engine/2-systems/render/Scene';
import { initCamera } from '@engine/2-systems/render/Camera';
import { initRenderer, setRenderOrigin } from '@engine/2-systems/render/Renderer';
import { initLights } from '@engine/2-systems/render/Lights';
import { initFog } from '@engine/2-systems/render/Fog';
import { initAtmosphericEffects } from '@engine/2-systems/render/AtmosphericEffects';
import { beginGpuFrame, endGpuFrame } from '@engine/2-systems/render/GpuTimer';
import { PS1RenderingPipeline, registerActivePipeline, unregisterActivePipeline } from '@engine/2-systems/render/PS1RenderingPipeline';
import { CrunchyModernPipeline } from '@engine/2-systems/render/CrunchyModernPipeline';
import type { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import { ChunkSeedWorkerPool } from '@engine/1-kernel/core/workers/ChunkSeedWorkerPool';
import {
  DriverOcclusionPass,
  collectOccluderCandidates,
  isOcclusionPassRequested,
  type OccluderCandidate,
} from '@engine/2-systems/gameplay/systems/render/DriverOcclusionPass';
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
import { renderViewModelLayer } from '@engine/2-systems/render/ViewModelLayer';
import {
  offsetEntityRootForRenderWindow,
  restoreEntityRootAfterRenderWindow,
} from '@engine/2-systems/render/world/EntityRootOriginOffset';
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

  const entityRoot = new THREE.Group();
  entityRoot.name = 'entityRoot';
  scene.add(entityRoot);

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

  // Hand the live pipeline to the render module's registry so the cinematic
  // benchmark can read and vary its settings between frames. Released with the
  // rest of the cleanup so a torn-down runtime cannot leave diagnostics pointing
  // at a destroyed pipeline.
  registerActivePipeline(renderingPipeline);
  cleanupCallbacks.push(() => unregisterActivePipeline(renderingPipeline));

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

  const entityRenderer = new EntityRenderer(entityManager, scene, entityRoot, false, stateManager, null);

  // HOISTED ABOVE `CullingSystem` ON PURPOSE, and the only reason is ordering.
  //
  // `renderOriginHolder` used to be declared ~130 lines further down, next to the
  // `OriginRebaseSystem` that fills it. The `CullingSystem` closure below only READS
  // it, and only at cull time — long after this function has returned — so a `const`
  // declared later was never actually in its temporal dead zone when read. "Never
  // actually" is doing a lot of work in a sentence about initialization order, and a
  // reader has to prove it rather than see it. Declaring the holder before its first
  // closure reference makes the order local and obvious, and costs one line.
  const renderOriginHolder: { current: RenderOriginShift | null } = { current: null };

  const cullingSystem = new CullingSystem(camera, scene, 0.1, {
    // THE FLOATING ORIGIN, INJECTED — read lazily, because the shift is installed
    // later in this same function than this constructor call.
    //
    // `CullingSystem.update` is an aux-system UPDATE callback, so it runs outside the
    // render window with the camera back in world coordinates — while
    // `applyRenderOriginToLevelGroup` has the active level group's geometry (and its
    // `userData.cullCenter`) sitting in the render-origin space. It needs the origin
    // to translate the second kind into the first, or it culls the whole level against
    // the wrong universe once the player has walked far enough to trip a rebase.
    //
    // Null until `originRebase` is bound, which is the correct value: with no shift
    // installed there is no second space and no translation is needed.
    renderOrigin: () => {
      const shift = renderOriginHolder.current;
      if (shift === null) return null;
      return { x: shift.getOriginX(), y: shift.getOriginY(), z: shift.getOriginZ() };
    },
  });
  // LEFT ENABLED, and the line this replaces was a silent performance bug rather
  // than a conservative default.
  //
  // `CullingSystem.registerForCulling` used to set `object.frustumCulled = false` on
  // every mesh it adopts, so it could apply a DISTANCE limit as well as a frustum.
  // That flag is read by the shadow pass as well as the main pass
  // (`WebGLShadowMap.renderObject`: `! object.frustumCulled || _frustum.intersects…`),
  // so the takeover also switched off per-LIGHT frustum rejection: every adopted mesh
  // entered every shadow map regardless of whether the light could see it, and shadow
  // cost tracked total scene size. With `setEnabled(false)` the takeover stayed in
  // place and `update()` returned immediately, so the engine culling it disabled was
  // off and the system replacing it was off too — every registered level mesh drawn
  // every frame, including entirely behind the camera.
  //
  // `registerForCulling` no longer touches the flag, so the two failure modes are
  // now the same one: distance culling, applied by a system that has to be ticked.
  // `update()` is registered in the tick list by `bootstrapClientRuntime.ts`, and an
  // enabled system that is never ticked is the same failure with extra steps, so
  // that registration is not optional either.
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
  const editorMenu = new EditorMenu({ enableLogging: false, hotkey: 'n' });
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

  /**
   * Mutable holder rather than a plain variable, for two reasons.
   *
   * 1. The render closure below is registered before the phased bootstrap has
   *    constructed the shifter, so it has to be able to READ a reference that is
   *    assigned LATER. A captured `let` would be invisible to the closure.
   * 2. Exposing the holder in the returned context lets the bootstrap assign it
   *    without this module owning module-level mutable state, which the
   *    zero-ambient-globals rule forbids. `null` keeps the loop byte-identical
   *    to its previous behaviour until the rebase is switched on deliberately.
   */

  // Floating origin. Constructed and bound HERE, because this is the only scope
  // in which all three render entry points are simultaneously reachable: the
  // module-level `Renderer`, this function's own `renderingPipeline`, and the
  // holder the crunchy branch above reads. Binding them from three different
  // modules is the failure mode this single call exists to prevent.
  //
  // `renderOriginHolder` itself is declared up beside `CullingSystem`, which reads it
  // through a closure — see the comment there.
  const originRebase = new OriginRebaseSystem();
  originRebase.bind({
    rendererModule: { setRenderOrigin },
    ps1Pipeline: renderingPipeline,
    renderOriginHolder,
  });
  cleanupCallbacks.push(() => originRebase.dispose());

  // ── Chunk-seed worker pool ───────────────────────────────────────────────
  //
  // Constructed HERE, in the core bootstrap, not in `EngineBootstrapper`.
  //
  // WHY CORE AND NOT THE EXTENDED BOOTSTRAP: `EngineBootstrapper` is not on the
  // default boot route. The bootloader imports `bootstrapClientRuntime`, which
  // reaches core through `Engine.initCore()` → `bootstrapCoreEngine`. Wiring the
  // pool into the extended path alone produced a build that compiled, booted,
  // and silently had no pool — `window.__chunkSeedPool` was undefined with no
  // error anywhere. This is the same class of bug as the input stack described
  // in `AGENT_LOOP_CONSTRAINTS.md` Hazard C: a component bound to a route that
  // does not run.
  //
  // Constructing it is safe to do unconditionally. `ChunkSeedWorkerPool` catches
  // per-worker construction failures and falls back to main-thread derivation,
  // which produces the IDENTICAL seed — so this cannot fail boot, and it cannot
  // change world content. It only changes who computes the number.
  //
  // `?chunks=0` disables it for A/B measurement. Because both paths derive the
  // same value, a behavioural difference between them is a pool bug and never a
  // seed difference.
  let chunkSeedPool: ChunkSeedWorkerPool | null = null;
  try {
    const poolDisabled = /[?&]chunks=0\b/.test(window.location.search);
    if (!poolDisabled) {
      chunkSeedPool = new ChunkSeedWorkerPool();
      if (typeof window !== 'undefined') {
        (window as any).__chunkSeedPool = chunkSeedPool;
      }
    }
  } catch (error) {
    console.warn('[ChunkSeedPool] unavailable, falling back to main-thread derivation', error);
  }

  // Release every worker realm alongside the engine's other resources. A pool
  // left alive holds N realms plus their deserialisers for the life of the
  // page, which is exactly what `validate:memory-gate` measures across mode
  // transitions.
  cleanupCallbacks.push(() => {
    if (!chunkSeedPool) return;
    chunkSeedPool.dispose();
    chunkSeedPool = null;
    if (typeof window !== 'undefined') delete (window as any).__chunkSeedPool;
  });

  // ── Dither-occlusion pass ────────────────────────────────────────────────
  //
  // The driver `EntityRenderer.setOcclusionVisibility` never had. Both halves
  // were finished and unconnected: `applyDitherOcclusionHook` installs the
  // uniform (default 1 = solid), and `feel/DitherOcclusion` holds the curve. The
  // old `feel/INTEGRATION.md` recorded this as "HOOK INSTALLED, DRIVER MISSING".
  //
  // Both the renderer's `enableDitherOcclusion` flag and the pass itself are
  // driven from ONE decision here, deliberately. If the hook were installed
  // without a driver, every material would carry a `discard` branch and a
  // uniform that nothing ever writes — pure cost, zero effect. If the driver ran
  // without the hook, `setOcclusionVisibility` would return early on every
  // entity because no material has the uniform. So they must be set together.
  //
  // Off unless `?occlusion=1`. An occlusion pass that mis-classifies hides
  // geometry, and that failure is not local to this file — so it is opt-in, and
  // the default leaves every uniform at exactly 1, which is bit-identical to
  // the renderer as it behaved before the pass existed.
  const occlusionPassEnabled = isOcclusionPassRequested();
  entityRenderer.enableDitherOcclusion = occlusionPassEnabled;

  const occlusionPass = new DriverOcclusionPass(entityRenderer, {
    enabled: occlusionPassEnabled,
    playerPosition: new THREE.Vector3(),
  });

  // Reused across frames. `collectOccluderCandidates` truncates it, so it holds
  // at most one entry per mesh and never grows across the engine's lifetime.
  const occlusionCandidates: OccluderCandidate[] = [];

  if (typeof window !== 'undefined' && occlusionPassEnabled) {
    (window as any).__occlusionPass = occlusionPass;
  }

  // A body that was faded out and is then pooled and reused would come back
  // invisible. Restoring every tracked entity before teardown is what keeps the
  // failure out of the object pool, where nobody would look for it.
  cleanupCallbacks.push(() => {
    occlusionPass.resetAll();
    entityRenderer.enableDitherOcclusion = false;
    if (typeof window !== 'undefined') delete (window as any).__occlusionPass;
  });

  const renderUnsub = onRender(() => {
    const activeCamera = getCamera() ?? camera;
    if (!activeCamera) {
      return;
    }

    if (useCrunchyModernPipeline && crunchyModernPipeline && baseSceneRenderTarget) {
      // GPU-timer window around the WHOLE frame, opened above the branch and
      // closed in a `finally` spanning both of them.
      //
      // `PS1RenderingPipeline.render()` carries an equivalent bracket, but which
      // branch runs is a runtime decision (`useCrunchyModernPipeline` is set
      // AFTER this closure is registered), so bracketing inside a branch means
      // bracketing whichever one happened to be true when the code was written.
      // `GpuTimer` nests by depth count, so the inner bracket becomes a no-op and
      // adding both is free.
      beginGpuFrame();
      try {
        try {
        // Floating-origin window for the crunchy branch, which renders the 3D
        // world ITSELF into `baseSceneRenderTarget` and therefore never touches
        // `PS1RenderingPipeline.render()` at all. Without this, the rebase would
        // be applied in one visual mode and silently absent in the other.
        //
        // NESTED try/finally INSIDE try/catch, and that nesting is load-bearing.
        // The catch below falls back to `renderingPipeline.render()`, which
        // opens its own window; leaving this one open across the throw would
        // re-enter `beginRenderFrame` and throw "called re-entrantly", turning a
        // recoverable render error into a permanent one.
        //
        // `crunchyModernPipeline.update()` deliberately sits OUTSIDE: it
        // composites the finished colour texture through its own orthographic
        // quad and never reads a world coordinate.
        const origin = renderOriginHolder.current;
        if (origin !== null) origin.beginRenderFrame(activeCamera);
        // Entity meshes are world-space children of `entityRoot`
        // (`MeshBindingTable.syncFromPositionBuffer`), so the group takes the
        // window's `-origin` translation alongside the camera. This branch used
        // to omit it — the third hand-written copy of the window application,
        // and the one that went missing: after a rebase the CrunchyModern mode
        // drew the player and mobs at +origin while the terrain (rebased
        // persistently by `applyRenderOriginToLevelGroup`) stayed correct.
        // Shared with the other two paths through `EntityRootOriginOffset`, whose
        // test asserts all three call sites call it.
        const displacedEntityRoot = offsetEntityRootForRenderWindow(scene, origin);
        try {
          renderer.setRenderTarget(baseSceneRenderTarget);
          renderer.clear(true, true, true);
          renderer.render(scene, activeCamera);
          // The held weapon, in its own pass INSIDE the same target so it survives
          // the composite. It has to be here rather than in `Renderer.render()`
          // because that function is not on this render loop, and after the world
          // so its cleared depth buffer is its own. See ViewModelLayer.ts.
          //
          // The SAME shift instance this window opened is handed to the pass: the
          // viewmodel roots are posed in world space during the update phase, and
          // the layer converts them to render space with it. Passing the branch's
          // own `origin` keeps the crunchy path and the two pipelines from
          // disagreeing about where render space begins.
          renderViewModelLayer(renderer, activeCamera, origin);
        } finally {
          restoreEntityRootAfterRenderWindow(displacedEntityRoot);
          if (origin !== null) origin.endRenderFrame(activeCamera);
        }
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
      } finally {
        endGpuFrame();
      }
    } else {
      beginGpuFrame();
      try {
        try {
          renderingPipeline.render();
        } catch (pipelineError) {
          console.error('[Engine Core] PS1 pipeline render failed', pipelineError);
        }
      } finally {
        endGpuFrame();
      }
    }
  });
  cleanupCallbacks.push(renderUnsub);

  const updateUnsub = onUpdate((dt: number) => {
    const activeCamera = getCamera() ?? camera;
    updateGlobalSunlight(activeCamera.position);
    engineController.update(dt);

    // Occlusion runs on UPDATE, not on render, even though it feeds rendering.
    // It is a projection decision about where the player is standing, and that
    // does not change at display rate — `DriverOcclusionPass` already gates
    // itself to 20 Hz. Doing it here keeps `Box3.setFromObject` off the render
    // callback, which is the one place in this file where a traversal would
    // land directly on frame time.
    //
    // The whole block is skipped when the pass is off, which is the default, so
    // the cost of not having this feature is one boolean test per frame.
    if (occlusionPassEnabled) {
      // The camera is the player's proxy for "where the player is standing".
      // Chasing the local-player Entity instead would mean resolving it here,
      // and this file deliberately does not know how the player entity is
      // bound — `EntityManager` has no local-player accessor, and the owner of
      // that binding is `ClientWorldRuntimeCoordinator`, constructed later and
      // on a different route. The camera is already tracked by the floating
      // origin for exactly the same reason: it is the one thing guaranteed to
      // exist on every boot path.
      occlusionPass.playerPosition.copy(activeCamera.position);
      collectOccluderCandidates(entityRenderer.getMeshEntries(), occlusionCandidates);
      occlusionPass.update(dt, occlusionCandidates);
    }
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
    texturePaintTool: null,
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
    renderOrigin: renderOriginHolder,
  };

  return {
    instance: { scene, camera, renderer },
    context,
  };
}
