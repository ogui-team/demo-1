import * as THREE from 'three';
import { initScene } from '@engine/2-systems/render/Scene';
import { initCamera } from '@engine/2-systems/render/Camera';
import { initRenderer, setRenderOrigin } from '@engine/2-systems/render/Renderer';
import { initLights } from '@engine/2-systems/render/Lights';
import { initFog } from '@engine/2-systems/render/Fog';
import { FOG_DEFAULTS } from '@engine/0-foundation/foundation/fogAtmosphereDefaults';
import { initAtmosphericEffects } from '@engine/2-systems/render/AtmosphericEffects';
import { beginGpuFrame, endGpuFrame } from '@engine/2-systems/render/GpuTimer';
import { PS1RenderingPipeline, registerActivePipeline, unregisterActivePipeline } from '@engine/2-systems/render/PS1RenderingPipeline';
import { EngineDiagnostics } from '@engine/1-kernel/core/public-api';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import { ChunkSeedWorkerPool } from '@engine/1-kernel/core/workers/ChunkSeedWorkerPool';

import { EntityManager } from '@engine/1-kernel/core/public-api';
import { EditorMenu } from '../../editor/EditorMenu';
import { LightingSystem } from '@engine/2-systems/gameplay/systems/rendering/LightingSystem';
import { TransformSystem } from '@engine/1-kernel/core/public-api';
import { SceneGraph } from '@engine/1-kernel/core/public-api';
import { EntityRenderer } from '@engine/2-systems/render/EntityRenderer';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { SpatialGridSystem } from '@engine/2-systems/gameplay/systems/physics/SpatialGridSystem';
import { VisibilitySystem } from '@engine/2-systems/gameplay/systems/rendering/VisibilitySystem';
import { initStateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import { DataRegistry } from '@engine/2-systems/gameplay/systems/gas/DataRegistry';
import { EntityAttributeStore } from '@engine/2-systems/gameplay/systems/gas/AttributeContainer';
import { EffectSystem } from '@engine/2-systems/gameplay/systems/gas/EffectSystem';
import { ItemInstanceSystem } from '@engine/2-systems/gameplay/systems/gas/ItemInstanceSystem';
import { createInitialEngineState } from './state/engineInitialState';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';
import { initRuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import { bindRuntimeRegistry } from '@engine/1-kernel/core/public-api';
import { initCameraStateAdapter, setStateManagerProvider } from '@engine/2-systems/camera/CameraStateAdapter';
import { initModeManager } from '@engine/2-systems/gameplay/modes/ModeManager';
import { EngineController, SaveLoadManager, createNetworkFacade, createReplicationFacade, createSystemAccessProxy } from '@engine/1-kernel/core/public-api';
import { NetworkManager } from '@engine/3-network/network/NetworkManager';
import { NetworkSyncSystem } from '@engine/3-network/network/NetworkSyncSystem';
import { ReplicationSystem } from '@engine/3-network/network/ReplicationSystem';
import { SpatialPartitionSystem } from '@engine/2-systems/gameplay/systems/physics/SpatialPartitionSystem';
import { ResourceManager } from '@engine/2-systems/gameplay/systems/assets/ResourceManager';
import { SystemRegistry } from '@engine/1-kernel/kernel/SystemRegistry';
import { setCameraAuthorityController } from '@engine/2-systems/camera/CameraStateAdapter';
import { getFps, getLastFrameMs, onRender, onUpdate } from './GameLoop';
import { getCamera } from '@engine/2-systems/render/Camera';
import { updateGlobalSunlight } from '@engine/2-systems/render/Lights';
import { updateCameraAspect } from '@engine/2-systems/render/Camera';
import { setRendererSize } from '@engine/2-systems/render/Renderer';
import {
  offsetEntityRootForRenderWindow,
  restoreEntityRootAfterRenderWindow,
} from '@engine/2-systems/render/world/EntityRootOriginOffset';
import {
  collectExternalRenderPasses,
  renderWorldFrameInto,
} from '@engine/2-systems/render/world/WorldFrameStage';
import { LocalNetworkTransport } from '@engine/3-network/network/NetworkTransport';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemContext } from '@engine/1-kernel/core/public-api';
import { ResourceScope } from '../../lifecycle/ResourceScope';
import type { EngineConfig, EngineInstance, EngineInternalContext } from './EngineTypes';
import type { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';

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

  // THE SERVER'S TICK RATE HAS ONE SOURCE, AND IT IS THE HANDSHAKE.
  //
  // The server states its tick rate once, in the handshake's `simulation`
  // block. The multiplayer client reads it there, and the transport asks the
  // CLIENT for it — it does not read the protocol envelope a second time, and
  // it does not keep a second copy of the number that could disagree with the
  // client's.
  //
  // Before this, `NetworkManager.applyServerHandshake` had NO call site
  // anywhere: the reader was complete, tested, and never invoked. That is the
  // "constructed but not wired" shape, and it is why the send cadence stayed
  // at a hardcoded 1/60 even after the tick rate became configurable.
  deps.multiplayerClient?.on('server_handshake', (data) => {
    deps.networkManager?.setServerTickRateHz(data.tickRateHz);
  });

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

  mountEngineGlobalProxy();
  initRuntimePerformanceMode();

  const config: Required<EngineConfig> = {
    fogDensity: FOG_DEFAULTS.density,
    fogColor: FOG_DEFAULTS.color,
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
    // ONE explicit debug handle, and only with `?debug=1`.
    //
    // This is the seam the typed `EditorRuntimeContext` replaces: nothing in the
    // engine may read it, and no editor code may depend on it. It exists so a
    // browser probe can reach the live systems without the legacy
    // `window.__Engine = Engine` assignment (whose module,
    // `runtime/bootstrap/runtimeWindowUtilities.ts`, has no call site at all).
    try {
      if (new URLSearchParams(window.location.search).get('debug') === '1') {
        // Dynamic, not static: `Engine` imports this module, so a static edge
        // here would be a cycle. The handle is for probes only.
        void import('./Engine').then((module) => {
          (window as any).__engineDebug = module;
        });
      }
    } catch {
      /* best effort: a probe handle, never load-bearing */
    }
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
    internalResolutionScale: 0.4,
    enableColorQuantization: true,
    colorBits: 4,
    enableDithering: false,
    ditheringIntensity: 0,
    enableDepthFog: false,
    fogIntensity: 0,
    enableFilmGrain: false,
    filmGrainIntensity: 0,
    enableVignette: false,
    vignetteIntensity: 0,
  });

  // Hand the live pipeline to the render module's registry so the cinematic
  // benchmark can read and vary its settings between frames. Released with the
  // rest of the cleanup so a torn-down runtime cannot leave diagnostics pointing
  // at a destroyed pipeline.
  registerActivePipeline(renderingPipeline);
  cleanupCallbacks.push(() => unregisterActivePipeline(renderingPipeline));

  const entityManager = new EntityManager({
    enableLogging: false,
    maxEntities: 10000,
  });
  const engineDiagnostics = new EngineDiagnostics(renderer, entityManager);

  const lightingSystem = new LightingSystem(entityManager, scene, camera, {
    shadowCastDistance: 50,
    visibilityDistance: 100,
  });
  lightingSystem.start();

  const transformSystem = new TransformSystem(stateManager);
  entityManager.setTransformSystem(transformSystem);

  const sceneGraph = new SceneGraph(stateManager, false);
  entityManager.setSceneGraph(sceneGraph);

  const entityRenderer = new EntityRenderer(entityManager, scene, entityRoot, false, stateManager, undefined);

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
  systemRegistry.registerSystem('lightingSystem', lightingSystem, 'core');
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
  // The inspector's ComponentInspector.syncEntity resolves the renderer through
  // `systemContext.systems.entityRenderer`. Without this registration it was
  // null, so inspector scale/position/rotation writes changed the ECS entity but
  // never the mesh. Play mode masked it (EntityRenderer.onEntityUpdated ran every
  // frame), but the editor freezes the loop (timeScale 0), so nothing else wrote
  // the mesh — the value changed and the object did not.
  systemRegistry.registerSystem('entityRenderer', entityRenderer, 'core');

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

  // ── Dither-occlusion pass — REMOVED on purpose ────────────────────────────
  //
  // The driver `EntityRenderer.setOcclusionVisibility` never had. Both halves
  // were finished and unconnected: `applyDitherOcclusionHook` installs the
  // uniform (default 1 = solid), and `feel/DitherOcclusion` holds the curve. The
  // old `feel/INTEGRATION.md` recorded this as "HOOK INSTALLED, DRIVER MISSING".
  //
  // It stayed wired (opt-in via `?occlusion=1`) until the render-loop merge
  // deleted the `onUpdate` block that held its only tick. With the hook installed
  // and no driver, every material would carry a `discard` branch and a uniform
  // that nothing ever writes — pure cost, zero effect, which is the exact
  // failure the co-located comment said the single-decision wiring existed to
  // prevent. Rather than leave a feature that is one flag away from being
  // silently expensive, it is removed here. If a future change rebuilds a real
  // driver, the hook and the pass can be re-wired together as they were.
  // No construction, no helper array, no window.__occlusionPass, no teardown.
  //
  // THE RESTORED TICK DRIVER DOES NOT BRING IT BACK. The `onUpdate` block that
  // was restored drives `engineController.update` and `updateGlobalSunlight`, and
  // nothing else: the occlusion pass had no tick in it and has none now. It was
  // verified against the restored block rather than assumed — a removal whose
  // reason was "there is no driver" has to be re-checked when a driver comes
  // back, because that is the moment the reason stops being true.

  const renderUnsub = onRender(() => {
    // Mirror the loop's real frame timing into diagnostics from the RENDER
    // path. The loop owns the number; the diagnostics class must not derive one
    // from the update delta (a fixed step or a time-scaled value).
    engineDiagnostics.recordFrameTiming(getFps(), getLastFrameMs());

    const activeCamera = getCamera() ?? camera;
    if (!activeCamera) {
      return;
    }

    const origin = renderOriginHolder.current;
    const displaced = origin ? offsetEntityRootForRenderWindow(scene, origin) : null;
    try {
      beginGpuFrame();
      try {
        renderingPipeline.render();
        // Frame-total draw calls accumulated across every pipeline pass.
        // Reading renderer.info here would report only the final pass.
        engineDiagnostics.recordFrameDrawCalls(
          renderingPipeline.getLastFrameDrawCalls(),
          renderingPipeline.getLastFrameTriangles(),
        );
      } catch (pipelineError) {
        console.error('[Engine Core] PS1 pipeline render failed', pipelineError);
      }
    } finally {
      endGpuFrame();
      if (displaced) {
        restoreEntityRootAfterRenderWindow(displaced);
      }
    }
  });
  cleanupCallbacks.push(renderUnsub);

  // ── THE UPDATE DRIVER ──────────────────────────────────────────────────────
  //
  // The live boot path goes through `bootstrapCoreEngine`, NOT `bootstrapEngine`.
  // The old `bootstrapEngine` path — reachable only via `Engine.init()`, which has
  // no call site — carried an `onUpdate` block that drove `engineController.update`
  // and `updateGlobalSunlight`. That block was deleted when the CrunchyModern
  // pipeline was removed and was never ported to the live path, so the render
  // callback ran and the update callback did not.
  //
  // The consequence was not "some effects stopped". `EngineController.update` is
  // the ONLY per-frame entry point for the systems registered with it: the
  // `multiplayerInput` auxiliary system that applies local movement, the cull
  // pass, the pathfinder, the network sync, the HUD, the sun-follow. With no
  // `onUpdate` subscriber, none of them ran, and the player could not walk —
  // in singleplayer, with no network involved.
  //
  // `onUpdate` and `updateGlobalSunlight` were both IMPORTED by this file and
  // used nowhere. That import was the fossil of the deleted block, and it is why
  // the break was invisible: a file that imports a symbol it never calls is a
  // file whose missing call site a reader has to notice on their own.
  const updateUnsub = onUpdate((updateDelta: number) => {
    const activeCamera = getCamera() ?? camera;
    updateGlobalSunlight(activeCamera.position);
    engineController.update(updateDelta);
    engineDiagnostics.update(updateDelta);
  });
  cleanupCallbacks.push(updateUnsub);

  // ── THE SYSTEMS THE DRIVER TICKS ──────────────────────────────────────────
  //
  // The driver above (`onUpdate`, lines 523-528) is worthless against an empty
  // controller, so the systems have to be registered with it. On THIS live boot
  // path (`bootstrapCoreEngine`), the driver registers:
  //
  //   entityManager     — the ECS. `EntityManager.update` is what fires
  //                       `onEntityUpdated`, and `EntityRenderer`'s bridge
  //                       (`onEntityUpdated → updateMeshForEntity`) is what
  //                       pushes an ECS transform onto the Three.js mesh.
  //   networkManager    — the periodic local-state send and the remote-player
  //                       interpolation.
  //   renderingPipeline — the shockwave and blood-splat clocks. Both are
  //                       render-LENGTH effects, advanced by a delta rather
  //                       than by an event.
  //
  // Additional systems are registered with the controller later, in
  // `bootstrapClientRuntime.ts` (e.g. `culling` at line 4175), because they
  // depend on context that only exists after the core bootstrap returns.
  //
  // `playController` is NOT here: it is constructed by `bootstrapInputStack`,
  // which registers it where it is built. See the note in that module for why
  // the registration lives with the construction.
  engineController.registerSystems({
    entityManager,
    networkManager,
    renderingPipeline,
    // Without this, `EngineController.syncRuntimeMode`'s
    // `s.modeManager?.syncFromController(...)` is a permanent no-op: every
    // onEnterEditor/onEnterPlay listener (editor controller enable, editor
    // camera restore, overlay visibility) stays dead and the mode manager's
    // currentMode never leaves its initial value.
    modeManager,
  });

  const handleWindowResize = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;

    updateCameraAspect(width, height);
    setRendererSize(width, height);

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
      editorEventRouter: null,
      prefabPlacementSystem: null,
     prefabSystem: null,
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
     renderOrigin: renderOriginHolder,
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
     engineDiagnostics,
     systemWatchdog: null,
     controlTower: null,
     debugOverlay: null,
     systemContext,
      systemRegistry: systemRegistry as unknown as import('@engine/1-kernel/core/public-api').RegistryPort,
      renderingPipeline,
    };


   return {
    instance: { scene, camera, renderer },
    context,
  };
}
