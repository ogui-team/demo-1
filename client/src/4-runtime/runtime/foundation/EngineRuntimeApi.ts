import * as THREE from 'three';
import { initScene, getScene } from '@engine/2-systems/render/Scene';
import { snapshotSceneRoot, replaceSceneRoot } from '@engine/2-systems/render/Scene';
import { initCamera, updateCameraAspect, getCamera } from '@engine/2-systems/render/Camera';
import { initRenderer, render, setRendererSize, getRenderer } from '@engine/2-systems/render/Renderer';
import { initLights, updateGlobalSunlight, setAmbientIntensity, setDirectionalColor, setDirectionalIntensity, setSunAngles } from '@engine/2-systems/render/Lights';
import { initFog, setFogDensity, setFogColor, getFogConfig } from '@engine/2-systems/render/Fog';
import { FOG_DEFAULTS } from '@engine/0-foundation/foundation/fogAtmosphereDefaults';
import { startGameLoop, stopGameLoop, onUpdate, onRender, getGameLoopStats, isGameLoopRunning } from './GameLoop';
import { installLevelClock, levelClock } from './LevelClock';
import {
  setEngineTimeScale,
  getEngineTimeScale,
  requestEngineFrameStep,
  getPendingStepFrames,
  clearPendingStepFrames,
} from './GameLoop';
import { initAtmosphericEffects, getAtmosphereManager } from '@engine/2-systems/render/AtmosphericEffects';
import { getCameraAuthority, getCameraStateAdapter, initCameraStateAdapter, setCameraAuthority, setCameraAuthorityController } from '@engine/2-systems/camera/CameraStateAdapter';
import { PS1RenderingPipeline, applyActivePipelineLook, applyActiveCrunchySettings, getActiveRenderLook } from '@engine/2-systems/render/PS1RenderingPipeline';
import { RenderLook } from '@engine/2-systems/render/world/CompositeLooks';
import { WeatherVFXController } from '@engine/2-systems/render/weather/WeatherVFXController';
import { proxy2DManager } from '@engine/2-systems/render/Proxy2DManager';
import { runtimeFrameCostProfiler } from '@engine/4-runtime/diagnostics/debug/FrameCostProfiler';
import { getGpuTimerReading, pollGpuTimer } from '@engine/2-systems/render/GpuTimer';
import { LocalNetworkTransport } from '@engine/3-network/network/NetworkTransport';
import { initGameConsole, getGameConsole, GameConsole } from '@engine/4-runtime/editor/Console';
import { InputRouter } from '@engine/1-kernel/core/public-api';
import { EngineDiagnostics } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { listSystems as listKernelSystems, getSystem as getKernelSystem, unbindRuntimeRegistry } from '@engine/1-kernel/core/public-api';
import { DebugOverlay } from '@engine/4-runtime/ui/DebugOverlay';
import { ControlTower } from '@engine/4-runtime/runtime/ControlTower';
import type { InventoryGridUI } from '@engine/4-runtime/ui/InventoryGridUI';
import { logEvent } from '@engine/1-kernel/core/public-api';
import { initModeManager } from '@engine/2-systems/gameplay/modes/ModeManager';
import { EditorController } from '../../editor/EditorController';
import { ComponentInspector } from '../../editor/ComponentInspector';
import { PlayController } from '../foundation/PlayController';
import { initStateManager, getStateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import { EntityManager, SaveLoadManager, FeatureManager, EngineController, AppState, InputManager, SystemWatchdog, getSystem, registerSystemMetadata, bindSystemContext, createNetworkFacade, createReplicationFacade, createSystemAccessProxy, type SystemContext, type SystemCapabilities } from '@engine/1-kernel/core/public-api';
import { EntityRenderer } from '@engine/2-systems/render/EntityRenderer';
import { TransformSystem } from '@engine/1-kernel/core/Transform';
import { SceneGraph } from '@engine/1-kernel/core/SceneGraph';
import { NetworkSyncSystem } from '@engine/3-network/network/NetworkSyncSystem';
import { ReplicationSystem } from '@engine/3-network/network/ReplicationSystem';
import { NetworkManager } from '@engine/3-network/network/NetworkManager';
import { ToolbarSystem } from '@engine/2-systems/gameplay/systems/inventory/ToolbarSystem';
import { InventoryPickupService } from '@engine/2-systems/gameplay/systems/inventory/InventoryPickupService';
import { DataRegistry } from '@engine/2-systems/gameplay/systems/gas/DataRegistry';
import { EntityAttributeStore } from '@engine/2-systems/gameplay/systems/gas/AttributeContainer';
import { EffectSystem } from '@engine/2-systems/gameplay/systems/gas/EffectSystem';
import { ItemInstanceSystem } from '@engine/2-systems/gameplay/systems/gas/ItemInstanceSystem';
import { ResourceManager } from '@engine/2-systems/gameplay/systems/assets/ResourceManager';
import { SpatialPartitionSystem } from '@engine/2-systems/gameplay/systems/physics/SpatialPartitionSystem';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { SpatialGridSystem } from '@engine/2-systems/gameplay/systems/physics/SpatialGridSystem';
import { VisibilitySystem } from '@engine/2-systems/gameplay/systems/rendering/VisibilitySystem';
import { SimulationActivationSystem } from '@engine/2-systems/gameplay/systems/world/SimulationActivationSystem';
import type { EditorMenu } from '../../editor/EditorMenu';
import type { SelectionSystem } from '../../editor/tools/SelectionSystem';
import { GizmoSystem } from '../../editor/tools/GizmoSystem';
import { EditorToolCoordinator } from '../../editor/tools/EditorToolCoordinator';
import { EditorEventRouter } from '../../editor/EditorEventRouter';
import { PrefabPlacementSystem } from '../../editor/tools/PrefabPlacementSystem';
import type { EditorPainterSystem } from '../../editor/tools/EditorPainterSystem';
import type { TriggerVolumeTool } from '../../editor/tools/TriggerVolumeTool';
import { LightingSystem } from '@engine/2-systems/gameplay/systems/rendering/LightingSystem';
import { PhysGunSystem } from '@engine/2-systems/gameplay/systems/interaction/PhysGunSystem';
import { InteractionManager } from '@engine/2-systems/gameplay/systems/interaction/InteractionManager';
import { PickupSystem } from '@engine/2-systems/gameplay/systems/interaction/PickupSystem';
import { InventoryGridManager } from '@engine/2-systems/gameplay/systems/inventory/InventoryGridManager';
import type { AbilitySystem } from '@engine/2-systems/gameplay/systems/gas/AbilitySystem';
import { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';

/**
 * The world's answer to "where does a player with no memory start".
 *
 * A MODULE STORE rather than a hard-coded table, because the spawn zone is a
 * property of the WORLD and the world builder is the only thing that knows it.
 * Hard-coding `AURELIA_STARTING_SPAWN` here would make every map spawn at the
 * Sunwell meadow and would put a gameplay table into a file that is otherwise a
 * facade over the kernel.
 *
 * Installed by whoever builds a world and cleared on teardown. Null means no
 * world has an opinion, and the one caller falls back to the origin with a
 * warning — a fallback it documents rather than a default it pretends about.
 */
let activeSpawnResolver: (() => { x: number; y: number; z: number } | null) | null = null;

/**
 * Installs the spawn resolver for the world about to be built, and returns a
 * function that clears it.
 *
 * Returns the CLEARER rather than clearing in place, because world teardown and
 * world build are different places and a build that forgets to clear leaves the
 * previous world's spawn zone live in the next one — which is the same class of
 * bug as the grant map surviving a mode change.
 */
export function setActiveSpawnResolver(
  resolver: (() => { x: number; y: number; z: number } | null) | null,
): () => void {
  activeSpawnResolver = resolver;
  return () => {
    // Only clear if we are still the installed one. A late teardown from the
    // previous world must not unregister the resolver a newer world installed.
    if (activeSpawnResolver === resolver) activeSpawnResolver = null;
  };
}

function getActiveSpawnResolver(): { x: number; y: number; z: number } | null {
  if (activeSpawnResolver === null) return null;
  return activeSpawnResolver();
}
import { createCapsuleCollider } from '@engine/2-systems/gameplay/game/components/ColliderComponent';
import type { TerrainPenTool } from '@engine/4-runtime/editor/tools/TerrainPenTool';
import { TexturePaintTool } from '@engine/4-runtime/editor/tools/TexturePaintTool';
import { WallDraftingTool } from '@engine/4-runtime/editor/tools/WallDraftingTool';
import { SplineDraftingTool } from '@engine/4-runtime/editor/tools/SplineDraftingTool';
import { BiomeSystem } from '@engine/4-runtime/editor/tools/BiomeSystem';
import { RoomGroupingSystem } from '@engine/4-runtime/editor/tools/RoomGroupingSystem';
import { createSpotLightComponent } from '@engine/2-systems/gameplay/systems/components/LightComponent';
import { runRuntimeCapabilityAuditHook } from '@engine/4-runtime/audit/RuntimeCapabilityAudit';
import { SpatialRuntimeDebugHud } from '@engine/4-runtime/runtime/SpatialRuntimeDebugHud';
import type { SavedWorldState } from '@engine/1-kernel/core/SaveLoadManager';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import type { RegistryAdminPort } from '@engine/1-kernel/core/public-api';
import { enableEditorRuntimeLifecycle as enableEditorRuntimeLifecycleInternal, disableEditorRuntimeLifecycle as disableEditorRuntimeLifecycleInternal, enablePlayRuntimeLifecycle as enablePlayRuntimeLifecycleInternal, disablePlayRuntimeLifecycle as disablePlayRuntimeLifecycleInternal, resolveInventoryPlayerId as resolveInventoryPlayerIdInternal, getEngineMode as getEngineModeInternal } from './EngineLifecycleManager';
import type { EngineConfig, EngineInstance, EngineInternalContext, ContentPipelineAdapter } from './EngineTypes';

/*
 * Audit bootstrap markers for singleton or indirectly bootstrapped systems.
 * new Engine()
 * new ModeManager()
 * new StateManager()
 * new FeatureManagerClass()
 * new MetadataStore()
 * new HighlightSystem()
 */

/**
 * Engine module
 * Main orchestration of all engine systems
 */

export type { EngineConfig, EngineInstance } from './EngineTypes';

let currentContext: EngineInternalContext | null = null;
const config: Required<EngineConfig> = {
  // One owner for the atmosphere — see `fogAtmosphereDefaults`. These were
  // `0.08 / 0x1a1a1a`, which is a black screen at 25 m.
  fogDensity: FOG_DEFAULTS.density,
  fogColor: FOG_DEFAULTS.color,
  ambientLightIntensity: 0.6,
  directionalLightIntensity: 1.0,
};

// Mode system instances
let modeManager: ReturnType<typeof initModeManager> | null = null;
let editorController: EditorController | null = null;
let playController: PlayController | null = null;
let renderingPipeline: PS1RenderingPipeline | null = null;

/** Graphics pipeline look state, tracked independently of the active pipeline
 * so toggleGraphicsPipeline() / setGraphicsPipeline() work even when no
 * pipeline is registered yet (e.g. before bootstrap or in unit tests). */
let graphicsPipelineLook: 'crunchy' | 'ps1' | null = null;

/** Bound WeatherVFXController instance, set during bootstrap. */
let weatherVFXRef: WeatherVFXController | null = null;

/** Register the live WeatherVFXController so the runtime API can drive it. */
export function bindWeatherVFXController(ctrl: WeatherVFXController): void {
  weatherVFXRef = ctrl;
}

// Entity system instances
let entityManager: EntityManager | null = null;
let entityRenderer: EntityRenderer | null = null;
let selectionSystem: SelectionSystem | null = null;
let gizmoSystem: GizmoSystem | null = null;

/**
 * Selection <-> gizmo wiring, bound once per instance pair.
 *
 * This lived only inside `bootstrapEditorStack`'s minimal-boot branch, so on
 * the full-bootstrap path (both systems already constructed by Engine
 * phases) nothing ever called it: the gizmo never learned the selection
 * (its current-entity sync came only from its own pointer handling), and
 * `SelectionSystem` never heard transform changes — the orange outline
 * froze at its drag-start box for the whole drag and only moved on
 * release. Binding at the one place both instances are known fixes both
 * boot paths; the pair guard keeps re-binds (stack re-registration) from
 * stacking duplicate select forwarding.
 */
let boundSelectionGizmoPair: { selection: SelectionSystem; gizmo: GizmoSystem } | null = null;
function bindSelectionToGizmo(selection: SelectionSystem, gizmo: GizmoSystem): void {
  selection.bindGizmoTransformChangeSource(gizmo);
  if (boundSelectionGizmoPair?.selection === selection && boundSelectionGizmoPair?.gizmo === gizmo) {
    return;
  }
  boundSelectionGizmoPair = { selection, gizmo };
  selection.onSelect(() => gizmo.setSelectedEntityIds(selection.getSelectedIds()));
  selection.onDeselect(() => gizmo.setSelectedEntityIds(selection.getSelectedIds()));
  gizmo.setSelectedEntityIds(selection.getSelectedIds());
}
let componentInspector: ComponentInspector | null = null;
let editorToolCoordinator: EditorToolCoordinator | null = null;
let editorEventRouter: EditorEventRouter | null = null;
let prefabPlacementSystem: PrefabPlacementSystem | null = null;
let prefabSystem: PrefabSystem | null = null;
let editorPainterSystem: EditorPainterSystem | null = null;
let triggerVolumeTool: TriggerVolumeTool | null = null;
let terrainPenTool: TerrainPenTool | null = null;
let texturePaintTool: TexturePaintTool | null = null;
let wallDraftingTool: WallDraftingTool | null = null;
let splineDraftingTool: SplineDraftingTool | null = null;
let biomeSystem: BiomeSystem | null = null;
let roomGroupingSystem: RoomGroupingSystem | null = null;
let sceneGraph: SceneGraph | null = null;

// Network system instances
let networkManager: NetworkManager | null = null;
let networkSyncSystem: NetworkSyncSystem | null = null;
let replicationSystem: ReplicationSystem | null = null;
let resourceManager: ResourceManager | null = null;
let spatialPartitionSystem: SpatialPartitionSystem | null = null;
let cullingSystem: CullingSystem | null = null;
let spatialGridSystem: SpatialGridSystem | null = null;
let visibilitySystem: VisibilitySystem | null = null;
let simulationActivationSystem: SimulationActivationSystem | null = null;
let lightingSystem: LightingSystem | null = null;
let spatialRuntimeDebugHud: SpatialRuntimeDebugHud | null = null;

// Save/Load system instances
let saveLoadManager: SaveLoadManager | null = null;
let contentPipeline: ContentPipelineAdapter | null = null;

// Transform system instances
let transformSystem: TransformSystem | null = null;

// Editor system instances
let editorMenu: EditorMenu | null = null;

// Console instance
let gameConsole: GameConsole | null = null;

// PhysGun system instance
let physGunSystem: PhysGunSystem | null = null;

// Local player entity ID for debug features (torch toggle)
let localPlayerEntityId: string = '';

// Interaction + pickup system instances
let interactionManager: InteractionManager | null = null;
let pickupSystem: PickupSystem | null = null;

// Frame counter for debugging
let frameCount = 0;

// Inventory system instances
let inventoryGridManager: InventoryGridManager | null = null;
let inventoryGridUI: InventoryGridUI | null = null;
let toolbarSystem: ToolbarSystem | null = null;
/** Bound with the stack; see `bindEngineInventoryStack`. */
let inventoryPickupService: InventoryPickupService | null = null;
let preferredRuntimePlayerId: string | null = null;
let globalPrefabDragOverHandler: ((event: DragEvent) => void) | null = null;

// GAS (Gameplay Ability System) instances
let gasDataRegistry: DataRegistry | null = null;
let gasAttributes: EntityAttributeStore | null = null;

export function suspendRuntimeLifecycle(): void {
  if (!currentContext) return;
  currentContext.inputManager?.disable();
  disablePlayRuntimeLifecycleInternal(currentContext);
  disableEditorRuntimeLifecycleInternal(currentContext);
}

export function resumeRuntimeLifecycle(): void {
    if (!currentContext) return;
  currentContext.inputManager?.enable();
  if (getEngineModeInternal(currentContext) === 'play') {
    enablePlayRuntimeLifecycleInternal(currentContext, false);
    return;
  }
  enableEditorRuntimeLifecycleInternal(currentContext);
}

function resolveInventoryPlayerId(): string | null {
  if (!currentContext) return null;
  return resolveInventoryPlayerIdInternal(currentContext);
}

export function bindEngineContext(context: EngineInternalContext): void {
  currentContext = context;
  modeManager = context.modeManager;
  editorController = context.editorController;
  playController = context.playController;
  renderingPipeline = context.renderingPipeline;

  entityManager = context.entityManager;
  entityRenderer = context.entityRenderer;
  selectionSystem = context.selectionSystem;
  gizmoSystem = context.gizmoSystem;
  componentInspector = context.componentInspector;
  editorToolCoordinator = context.editorToolCoordinator;
  prefabPlacementSystem = context.prefabPlacementSystem;
  prefabSystem = context.prefabSystem;
  editorPainterSystem = context.editorPainterSystem;
  triggerVolumeTool = context.triggerVolumeTool;
  terrainPenTool = context.terrainPenTool;
  texturePaintTool = context.texturePaintTool;
  wallDraftingTool = context.wallDraftingTool;
  splineDraftingTool = context.splineDraftingTool;
  biomeSystem = context.biomeSystem;
  roomGroupingSystem = context.roomGroupingSystem;

  networkManager = context.networkManager;
  networkSyncSystem = context.networkSyncSystem;
  replicationSystem = context.replicationSystem;
  resourceManager = context.resourceManager;
  spatialPartitionSystem = context.spatialPartitionSystem;
  cullingSystem = context.cullingSystem;
  spatialGridSystem = context.spatialGridSystem;
  visibilitySystem = context.visibilitySystem;
  simulationActivationSystem = context.simulationActivationSystem;
  lightingSystem = context.lightingSystem;
  spatialRuntimeDebugHud = context.spatialRuntimeDebugHud;

  saveLoadManager = context.saveLoadManager;
  contentPipeline = context.contentPipeline;

  transformSystem = context.transformSystem;

  editorMenu = context.editorMenu;

  gameConsole = context.gameConsole;

  physGunSystem = context.physGunSystem;

  localPlayerEntityId = context.localPlayerEntityId;

  interactionManager = context.interactionManager;
  pickupSystem = context.pickupSystem;

  frameCount = context.frameCount;

  inventoryGridManager = context.inventoryGridManager;
  inventoryGridUI = context.inventoryGridUI;
  toolbarSystem = context.toolbarSystem;
  preferredRuntimePlayerId = context.preferredRuntimePlayerId;

  gasDataRegistry = context.gasDataRegistry;
  gasAttributes = context.gasAttributes;
  gasEffects = context.gasEffects;
  gasItems = context.gasItems;

  engineController = context.engineController;
  inputRouter = context.inputRouter;
  inputManager = context.inputManager;
  engineDiagnostics = context.engineDiagnostics;
  systemWatchdog = context.systemWatchdog;
  controlTower = context.controlTower;
  debugOverlay = context.debugOverlay;
  systemContext = context.systemContext;
  systemRegistry = context.systemRegistry as unknown as RegistryAdminPort | null;
}

export function clearEngineContext(): void {
  modeManager = null;
  editorController = null;
  playController = null;
  renderingPipeline = null;

  entityManager = null;
  entityRenderer = null;
  selectionSystem = null;
  gizmoSystem = null;
  componentInspector = null;
  editorToolCoordinator = null;
  prefabPlacementSystem = null;
  prefabSystem = null;
  editorPainterSystem = null;
  triggerVolumeTool?.destroy();
  triggerVolumeTool = null;
  terrainPenTool = null;
  texturePaintTool = null;
  wallDraftingTool = null;
  splineDraftingTool = null;
  biomeSystem = null;
  roomGroupingSystem = null;

  networkManager = null;
  networkSyncSystem = null;
  replicationSystem = null;
  resourceManager = null;
  spatialPartitionSystem = null;
  cullingSystem = null;
  spatialGridSystem = null;
  visibilitySystem = null;
  simulationActivationSystem = null;
  lightingSystem = null;
  spatialRuntimeDebugHud = null;

  saveLoadManager = null;
  contentPipeline = null;

  transformSystem = null;

  editorMenu = null;

  gameConsole = null;

  physGunSystem = null;

  localPlayerEntityId = '';

  interactionManager = null;
  pickupSystem = null;

  frameCount = 0;

  inventoryGridManager = null;
  inventoryGridUI = null;
  toolbarSystem = null;
  preferredRuntimePlayerId = null;

  gasDataRegistry = null;
  gasAttributes = null;
  gasEffects = null;
  gasItems = null;

  engineController = null;
  inputRouter = null;
  inputManager = null;
  engineDiagnostics = null;
  systemWatchdog = null;
  controlTower = null;
  debugOverlay = null;
  systemContext = null;
  systemRegistry = null;
}

export function destroyRuntimeOnStop(): void {
  wallDraftingTool?.destroy();
  wallDraftingTool = null;
}

/**
 * Bind a late-constructed input stack (InputRouter + InputManager) into the
 * engine runtime API, mirroring the context fields bootstrapCoreEngine leaves
 * null on the minimal-bootstrap path. The gameplay/mode bootstrap phase owns
 * construction (Hazard C topology); this function only performs the
 * context-equivalent state transition so Engine.getPlayController() /
 * Engine.getInputRouter() / Engine.getInputManager() resolve live instances.
 *
 * Registration must happen at bootstrap/phase boundaries — never lazily inside
 * getters (scorecard Constraint 2).
 */
export function bindEngineInputStack(stack: {
  playController?: PlayController | null;
  editorController?: EditorController | null;
  inputRouter?: InputRouter | null;
  inputManager?: InputManager | null;
}): void {
  if (stack.editorController) {
    editorController = stack.editorController;
    if (currentContext) {
      currentContext.editorController = stack.editorController;
    }
    (stack.inputRouter ?? inputRouter)?.setEditorHandlers({ editorController });
  }
  if (stack.playController) {
    playController = stack.playController;
    if (currentContext) {
      currentContext.playController = stack.playController;
    }
    // Keep the router's routed controller reference in sync: the router holds a
    // static reference from construction; without rebinding, a newly bound
    // controller (e.g. by a launch/gameplay phase) never receives input events
    // while movement reads the engine-bound instance — keys die in between.
    if (inputRouter && inputRouter !== (stack.inputRouter ?? null)
      && typeof (inputRouter as unknown as { setPlayController?: unknown }).setPlayController === 'function') {
      (inputRouter as unknown as { setPlayController(pc: unknown): void }).setPlayController(stack.playController);
    }
  }
  if (stack.inputRouter) {
    inputRouter = stack.inputRouter;
    if (currentContext) {
      currentContext.inputRouter = stack.inputRouter;
    }
  }
  if (stack.inputManager) {
    inputManager = stack.inputManager;
    if (currentContext) {
      currentContext.inputManager = stack.inputManager;
    }
  }
  gameBus.emit('stateMutation', {
    source: 'EngineRuntimeApi',
    path: 'engine.inputStack.bound',
    changedCount: [stack.playController, stack.inputRouter, stack.inputManager]
      .filter(Boolean).length,
  });
}

/**
 * Bind a late-constructed inventory stack (InventoryGridManager + InventoryGridUI
 * + ToolbarSystem) into the engine runtime API. The gameplay/mode bootstrap
 * phase owns construction (Hazard C topology — the minimal kernel bootstrap is
 * mode-agnostic and leaves these null); this performs the context-equivalent
 * binding so Engine.getInventoryGridManager()/getInventoryGridUI()/
 * getToolbarSystem() resolve live instances. Registration happens at bootstrap
 * boundaries, never lazily inside getters (Constraint 2).
 */
export function bindEngineInventoryStack(stack: {
  inventoryGridManager?: InventoryGridManager | null;
  inventoryGridUI?: InventoryGridUI | null;
  toolbarSystem?: ToolbarSystem | null;
  /**
   * The pickup grant policy. Bound with the stack rather than reached through a
   * module global so the transport it needs — the multiplayer client and the
   * world-object authority service — can be attached later, once those exist. The
   * inventory stack is built before either of them is available.
   */
  inventoryPickupService?: InventoryPickupService | null;
}): void {
  if (stack.inventoryGridManager) {
    inventoryGridManager = stack.inventoryGridManager;
    if (currentContext) {
      currentContext.inventoryGridManager = stack.inventoryGridManager;
    }
  }
  if (stack.inventoryGridUI) {
    inventoryGridUI = stack.inventoryGridUI;
    if (currentContext) {
      currentContext.inventoryGridUI = stack.inventoryGridUI;
    }
  }
  if (stack.toolbarSystem) {
    toolbarSystem = stack.toolbarSystem;
    if (currentContext) {
      currentContext.toolbarSystem = stack.toolbarSystem;
    }
  }
  if (stack.inventoryPickupService) {
    inventoryPickupService = stack.inventoryPickupService;
    if (currentContext) {
      currentContext.inventoryPickupService = stack.inventoryPickupService;
    }
  }
  gameBus.emit('stateMutation', {
    source: 'EngineRuntimeApi',
    path: 'engine.inventoryStack.bound',
    changedCount: [
      stack.inventoryGridManager,
      stack.inventoryGridUI,
      stack.toolbarSystem,
      stack.inventoryPickupService,
    ].filter(Boolean).length,
  });
}

/**
 * Bind a late-constructed interaction stack (InteractionManager + PickupSystem)
 * into the engine runtime API.
 *
 * Same Hazard C topology as its sibling stacks: `bootstrapCoreEngine` is
 * mode-agnostic and binds both of these as `null` (EngineBootstrapCore.ts:607-608),
 * so the gameplay bootstrap phase owns construction and this performs the
 * context-equivalent binding. Registration happens at a bootstrap boundary,
 * never lazily inside a getter (Constraint 2).
 *
 * The context write is what makes `EngineLifecycleManager` able to enable and
 * disable the pickup system across play transitions — that manager reads
 * `context.pickupSystem`, not the module-level variable, so a bind that skipped
 * `currentContext` would leave the system constructed but permanently disabled.
 */
export function bindEngineInteractionStack(stack: {
  interactionManager?: InteractionManager | null;
  pickupSystem?: PickupSystem | null;
}): void {
  if (stack.interactionManager) {
    interactionManager = stack.interactionManager;
    if (currentContext) {
      currentContext.interactionManager = stack.interactionManager;
    }
  }
  if (stack.pickupSystem) {
    pickupSystem = stack.pickupSystem;
    if (currentContext) {
      currentContext.pickupSystem = stack.pickupSystem;
    }
  }
  gameBus.emit('stateMutation', {
    source: 'EngineRuntimeApi',
    path: 'engine.interactionStack.bound',
    changedCount: [stack.interactionManager, stack.pickupSystem].filter(Boolean).length,
  });
}

/**
 * Bind the constructed PhysGunSystem into the engine context and module state.
 *
 * `getPhysGunSystem()` reads the module-level variable, and
 * `EngineLifecycleManager.enablePlayRuntimeLifecycle` reads
 * `context.physGunSystem` — both must be set, or the system stays constructed
 * but permanently unreachable (the "constructed is not wired" defect).
 *
 * No-ops when passed null (e.g. a mode that does not offer the physgun).
 */
export function bindEnginePhysGunSystem(system: PhysGunSystem | null): void {
  if (system) {
    physGunSystem = system;
    if (currentContext) {
      currentContext.physGunSystem = system;
    }
    gameBus.emit('stateMutation', {
      source: 'EngineRuntimeApi',
      path: 'engine.physGunSystem.bound',
      changedCount: 1,
    });
  }
}

/**
 * The live pickup grant policy, or null before the inventory stack is bound.
 *
 * Null means "no inventory exists", not "pickup is disabled": `PickupSystem` in
 * that state leaves the world item alone and says so, which is the whole reason
 * pressing E can no longer delete loot.
 */
export function getInventoryPickupService(): InventoryPickupService | null {
  return inventoryPickupService ?? null;
}

export function runRuntimeCleanup(): void {
  if (!currentContext) return;
  // Formal path: dispose the engine-root scope (LIFO, exception-safe, also
  // cascades into any lingering playScope child).
  if (currentContext.engineScope) {
    currentContext.engineScope.dispose();
  }
  // Legacy path: run the callback array for contexts built before the scope
  // existed (or manual pushes that bypassed addLifecycleCleanup). The scope
  // already ran the overlapping entries — runRuntimeCleanup entries are
  // idempotent-safe by contract (removeEventListener/clearInterval style).
  for (const callback of currentContext.cleanupCallbacks) {
    try {
      callback();
    } catch (error) {
      console.error('[Engine] cleanup callback threw', error);
    }
  }
  // PHASE 3: detach the core module registry's storage from the engine's
  // runtime container so a subsequent bootstrap/test starts clean. System
  // disposal was owned by the engine scope above; this only restores the
  // module's fallback instance.
  unbindRuntimeRegistry();
}

export function startEngineLoop(): void {
  installLevelClock();
  startGameLoop();
}

/** Seconds of LEVEL time elapsed in the current level (see LevelClock). */
export function getLevelClockElapsedSeconds(): number {
  return levelClock.getElapsedSeconds();
}

export function isLevelClockRunning(): boolean {
  return levelClock.isRunning();
}

export function isEngineLoopRunning(): boolean {
  return isGameLoopRunning();
}

export function stopEngineLoop(): void {
  stopGameLoop();
}

let gasEffects: EffectSystem | null = null;
let gasItems: ItemInstanceSystem | null = null;

// Runtime orchestration
let engineController: EngineController | null = null;
let inputRouter: InputRouter | null = null;
let inputManager: InputManager | null = null;
let engineDiagnostics: EngineDiagnostics | null = null;
let systemWatchdog: SystemWatchdog | null = null;
let controlTower: ControlTower | null = null;
let debugOverlay: DebugOverlay | null = null;
let systemContext: SystemContext | null = null;
let systemRegistry: RegistryAdminPort | null = null;

/**
 * Subscribe to update events
 */
export function onEngineUpdate(callback: (deltaTime: number) => void): () => void {
  return onUpdate(callback);
}

export { getGameLoopStats };
export { setEngineTimeScale, getEngineTimeScale, requestEngineFrameStep, getPendingStepFrames, clearPendingStepFrames };
export { getGpuTimerReading, pollGpuTimer };

/**
 * Snapshot of the per-frame cost breakdown from the FrameCostProfiler.
 *
 * Returns the accumulated averages since the last consume (which resets
 * the accumulators), so a caller that reads every N frames sees per-window
 * averages rather than a running total.
 */
export function getFrameCostBreakdown(): {
  frameWallAvgMs: number;
  frameWallPeakMs: number;
  cpuFrameAvgMs: number;
  cpuFramePeakMs: number;
  breakdown: { name: string; avgMs: number; peakMs: number; sharePct: number }[];
} | null {
  try {
    const snapshot = runtimeFrameCostProfiler.consumeBreakdown();
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * Handle window resize
 */
function handleWindowResize(): void {
  const width = window.innerWidth;
  const height = window.innerHeight;

  updateCameraAspect(width, height);
  setRendererSize(width, height);

  // The pipeline owns its own targets and sizes them here; there is no second
  // FBO to keep in step any more (the CrunchyModern entry point that needed one
  // is gone — a look is a material on the pipeline's composite).
  renderingPipeline?.onWindowResize();
}

/**
 * Set the live composite look directly (`ps1`, `crunchy`, `modern`, `ps2`, `raw`).
 */
export function setGraphicsLook(look: RenderLook): void {
  const applied = applyActivePipelineLook(look);
  console.log(`[Engine] Graphics look: ${look} (applied: ${applied})`);
}

export function getConfig(): EngineConfig {
  return { ...config };
}

/**
 * Update configuration
 */
export function setConfig(newConfig: Partial<EngineConfig>): void {
  Object.assign(config, newConfig);
}

/**
 * Get a reference to internal systems
 */
export function getEngineScene(): THREE.Scene | null {
  return getScene();
}

export function snapshotEngineSceneRoot(filter?: (object: THREE.Object3D) => boolean): THREE.Group | null {
  return snapshotSceneRoot(filter);
}

export function setSceneRoot(root: THREE.Object3D): void {
  replaceSceneRoot(root);
  // THE FUNNEL OWNS THE INVARIANT: every mount detaches the entity root the
  // renderer held since bootstrap, so no call site may leave with a stale
  // render root. All production scene-root swaps go through this function —
  // WorldBuildService's apply/restore, and any future mount — and the render
  // root is re-pointed here before the caller proceeds. `rebindSceneMeshes`
  // binds the mounted `entity_<id>` clones by name and is idempotent, so the
  // WorldBuildService sites re-running it after their own mount is harmless
  // rather than a second owner: those sites carry the deserialize-ordering
  // reason, this one carries the invariant.
  const scene = getScene();
  if (!scene) return;
  const entityRenderer = getEntityRenderer();
  if (entityRenderer) {
    entityRenderer.rebindSceneMeshes(scene);
  }
}

export function getEngineCamera(): THREE.PerspectiveCamera | null {
  const camera = getCamera();
  return camera instanceof THREE.PerspectiveCamera ? camera : null;
}

export function getEngineRenderer(): THREE.WebGLRenderer | null {
  return getRenderer();
}

/**
 * Get atmospheric effects manager
 * Used by debug system to access and control effects
 */
export function getAtmosphericEffectsManager() {
  return getAtmosphereManager();
}

/**
 * Set fog density
 */
export function setEngineFogDensity(density: number): void {
  setFogDensity(density);
}

/**
 * Set fog color (as hex number)
 */
export function setEngineFogColor(color: number): void {
  setFogColor(color);
}

export function getEngineFogConfig() {
  return getFogConfig();
}

export function setEngineSunAngles(azimuth: number, elevation: number): void {
  setSunAngles(azimuth, elevation);
}

export function setEngineSunColor(color: number): void {
  setDirectionalColor(color);
}

export function setEngineSunIntensity(intensity: number): void {
  setDirectionalIntensity(intensity);
}

export function setEngineAmbientIntensity(intensity: number): void {
  setAmbientIntensity(intensity);
}

/**
 * Get camera FOV
 */
export function getEngineCameraFOV(): number {
  const camera = getCamera();
  if (camera instanceof THREE.PerspectiveCamera) {
    return camera.fov;
  }
  return 75;
}

/**
 * Set camera FOV
 */
export function setEngineCameraFOV(fov: number): void {
  const cameraAdapter = getCameraStateAdapter();
  if (!cameraAdapter) {
    console.error('[Engine] CameraStateAdapter not initialized');
    return;
  }
  const applied = cameraAdapter.applySnapshot({ fov }, engineController?.getCameraAuthority() ?? getCameraAuthority());
  if (!applied) {
    console.warn('[Engine] Camera FOV update was blocked by authority gating');
  }
}

/**
 * Visual effects toggle helpers
 */
export function setEnginePostProcessingEnabled(enabled: boolean): void {
  getAtmosphereManager()?.setPostProcessingEnabled(enabled);
}

export function setEngineFogEnabled(enabled: boolean): void {
  getAtmosphereManager()?.setFogEnabled(enabled);
}

export function setEngineLightingEnabled(enabled: boolean): void {
  getAtmosphereManager()?.setLightingEnabled(enabled);
}

export function setEngineFilmGrainIntensity(intensity: number): void {
  getAtmosphereManager()?.setFilmGrainIntensity(intensity);
}

export function setEngineVignetteIntensity(intensity: number): void {
  getAtmosphereManager()?.setVignetteIntensity(intensity);
}

export function setEngineCameraEffectsEnabled(enabled: boolean): void {
  getAtmosphereManager()?.setCameraEffectsEnabled(enabled);
}

export function setEnginePipelineEnabled(enabled: boolean): void {
  renderingPipeline?.setEnabled(enabled);
}

export function isEnginePipelineEnabled(): boolean {
  return renderingPipeline?.isEnabled() ?? false;
}

export function setEnginePipelineFilmGrain(intensity: number): void {
  renderingPipeline?.setFilmGrainIntensity(intensity);
}

export function setEnginePipelineVignette(intensity: number): void {
  renderingPipeline?.setVignetteIntensity(intensity);
}

export function setEnginePipelineFog(intensity: number): void {
  renderingPipeline?.setFogIntensity(intensity);
}

export function setEnginePipelineDithering(intensity: number): void {
  renderingPipeline?.setDitheringIntensity(intensity);
}

export function setEnginePipelineColorBits(bits: number): void {
  renderingPipeline?.setColorBits(bits);
}

/**
 * Graphics look selection.
 *
 * These used to switch between two entire frame architectures — the PS1
 * pipeline and the CrunchyModern entry point, which rendered the world itself
 * through its own FBO. A look is now the last pass on the one composite quad
 * (`CompositeLooks`), so this applies the look to the live pipeline through
 * the active registry and reports whether it took. The boolean keeps the
 * signature it always had; `getGraphicsPipeline` keeps reporting which side of
 * the old toggle it is on, because callers and tests read that name.
 */
export function toggleGraphicsPipeline(): void {
  const current = graphicsPipelineLook ?? getActiveRenderLook() ?? 'ps1';
  const next = current === 'crunchy' ? 'ps1' : 'crunchy';
  graphicsPipelineLook = next;
  const applied = applyActivePipelineLook(next);
  console.log(`[Engine] Render look: ${next} (applied: ${applied})`);
}

export function setGraphicsPipeline(useCrunchy: boolean): void {
  const look = useCrunchy ? 'crunchy' : 'ps1';
  graphicsPipelineLook = look;
  const applied = applyActivePipelineLook(look);
  console.log(`[Engine] Set graphics pipeline look to ${look} (applied: ${applied})`);
}

export function getGraphicsPipeline(): 'CrunchyModern' | 'PS1' {
  return graphicsPipelineLook === 'crunchy' || getActiveRenderLook() === 'crunchy'
    ? 'CrunchyModern'
    : 'PS1';
}

/** Drive the ambient weather VFX from a weather preset id. Null disables them. */
export function setWeatherVFXPreset(preset: string | null): void {
  weatherVFXRef?.setWeatherPreset(preset);
}

/** Read the currently active weather preset id, or null when ambient VFX are off. */
export function getWeatherVFXPreset(): string | null {
  return null; // controller does not expose current preset; callers own it
}

/**
 * Tune the crunchy look from the settings surface — the pixel size, the colour
 * depth and the dither strength the panel exposes. Reaches the pipeline
 * through the active registry rather than the window globals the deleted
 * `CrunchyModernPipeline` read.
 */
export function setEngineCrunchySettings(settings: {
  pixelSize?: number;
  colorBits?: number;
  ditherStrength?: number;
}): void {
  applyActiveCrunchySettings(settings);
}

/**
 * State Management API
 */

export function getEngineState(path?: string) {
  const sm = getStateManager();
  if (!sm) {
    console.error('[Engine] State manager not initialized');
    return null;
  }
  return sm.getState(path);
}

export function setEngineState(path: string, value: any): boolean {
  const sm = getStateManager();
  if (!sm) {
    console.error('[Engine] State manager not initialized');
    return false;
  }
  return sm.set(path, value);
}

export function updateEngineState(updates: Record<string, any>) {
  const sm = getStateManager();
  if (!sm) {
    console.error('[Engine] State manager not initialized');
    return {};
  }
  return sm.update(updates);
}

export function subscribeToEngineState(path: string, callback: (value: any) => void) {
  const sm = getStateManager();
  if (!sm) {
    console.error('[Engine] State manager not initialized');
    return () => {};
  }
  return sm.subscribe(path, callback);
}

/**
 * Mode Management API
 */

export async function setEngineMode(mode: 'editor' | 'play'): Promise<void> {
  if (!engineController) {
    console.error('[Engine] Engine controller not initialized');
    return;
  }
  engineController.setRuntimeMode(mode, 'engine-api');
}

export function getEngineMode(): 'editor' | 'play' {
  if (engineController) {
    return engineController.getRuntimeMode();
  }
  return 'editor';
}

export function isEngineInEditorMode(): boolean {
  return getEngineMode() === 'editor';
}

export function isEngineInPlayMode(): boolean {
  return getEngineMode() === 'play';
}

export function getAuthoritativeInputContext(): 'game' | 'editor' {
  return engineController?.state === 'in_game' && getEngineMode() === 'play' ? 'game' : 'editor';
}

export function getModeManger() {
  return modeManager;
}

export function getPlayController(): PlayController | null {
  return playController;
}

/**
 * Entity Management API
 */

export function getEntityManager(): EntityManager | null {
  return entityManager;
}

export function isEntityAlive(entityId: string | null | undefined): boolean {
  if (!entityId || !entityManager) {
    return false;
  }
  return entityManager.isEntityAlive(entityId);
}

export function getEntityRenderer(): EntityRenderer | null {
  return entityRenderer;
}

export function getTransformSystem(): TransformSystem | null {
  return transformSystem;
}

export function getSceneGraph(): SceneGraph | null {
  return sceneGraph;
}

export function getEditorMenu(): EditorMenu | null {
  return editorMenu;
}

export function getSelectionSystem(): SelectionSystem | null {
  return selectionSystem;
}

export function getGizmoSystem(): GizmoSystem | null {
  return gizmoSystem;
}

export function getComponentInspector(): ComponentInspector | null {
  return componentInspector;
}

export function getEditorToolCoordinator(): EditorToolCoordinator | null {
  return editorToolCoordinator;
}

export function getPrefabPlacementSystem(): PrefabPlacementSystem | null {
  return prefabPlacementSystem;
}

export function getPrefabSystem(): PrefabSystem | null {
  return prefabSystem;
}

export function getEditorPainterSystem(): EditorPainterSystem | null {
  return editorPainterSystem;
}

export function getTriggerVolumeTool(): TriggerVolumeTool | null {
  return triggerVolumeTool;
}

export function disposeTriggerVolumeTool(): void {
  triggerVolumeTool?.destroy();
  triggerVolumeTool = null;
  if (currentContext) currentContext.triggerVolumeTool = null;
}

export function getWallDraftingTool(): WallDraftingTool | null {
  return wallDraftingTool;
}

export function getSplineDraftingTool(): SplineDraftingTool | null {
  return splineDraftingTool;
}

export function getTerrainPenTool(): TerrainPenTool | null {
  return terrainPenTool;
}

export function getTexturePaintTool(): TexturePaintTool | null {
  return texturePaintTool;
}

export function getEditorController(): EditorController | null {
  return editorController;
}

/**
 * Bind a late-constructed editor drafting stack (EditorToolCoordinator +
 * WallDraftingTool + SplineDraftingTool + EditorPainterSystem + TerrainPenTool
 * + TriggerVolumeTool + BiomeSystem + RoomGroupingSystem). The runtime bootstrap
 * phase owns construction; this performs the context-equivalent binding so the
 * Engine getters resolve live instances. Registration happens at bootstrap
 * boundaries, never lazily inside getters (Constraint 2).
 */
export function bindEngineEditorStack(stack: {
  editorToolCoordinator?: EditorToolCoordinator | null;
  wallDraftingTool?: WallDraftingTool | null;
  splineDraftingTool?: SplineDraftingTool | null;
  editorPainterSystem?: EditorPainterSystem | null;
  terrainPenTool?: TerrainPenTool | null;
  texturePaintTool?: TexturePaintTool | null;
  triggerVolumeTool?: TriggerVolumeTool | null;
  biomeSystem?: BiomeSystem | null;
  roomGroupingSystem?: RoomGroupingSystem | null;
  prefabPlacementSystem?: PrefabPlacementSystem | null;
  prefabSystem?: PrefabSystem | null;
  selectionSystem?: SelectionSystem | null;
  gizmoSystem?: GizmoSystem | null;
  editorEventRouter?: EditorEventRouter | null;
}): void {
  if (stack.editorToolCoordinator) {
    editorToolCoordinator = stack.editorToolCoordinator;
    if (currentContext) {
      currentContext.editorToolCoordinator = stack.editorToolCoordinator;
    }
  }
  if (stack.selectionSystem && !selectionSystem) {
    // Late-constructed selection system from the minimal-boot editor stack
    // path (EngineBootstrapCore leaves it null). Only bind when not already
    // present so a later bind cannot clobber the full-bootstrap instance.
    selectionSystem = stack.selectionSystem;
    if (currentContext) {
      currentContext.selectionSystem = stack.selectionSystem;
    }
    // Re-bind editor handlers on the input router so editorSelection/editorGizmo
    // resolve to the now-constructed systems (Hazard C: bootstrapInputStack runs
    // before the editor stack, leaving these as undefined — clicks then fall
    // through to EditorController and are consumed for camera rotation instead
    // of selecting entities).
    inputRouter?.setEditorHandlers({
      editorSelection: selectionSystem,
      editorGizmo: gizmoSystem ?? undefined,
    });
  }
  if (stack.gizmoSystem && !gizmoSystem) {
    gizmoSystem = stack.gizmoSystem;
    if (currentContext) {
      currentContext.gizmoSystem = stack.gizmoSystem;
    }
    inputRouter?.setEditorHandlers({
      editorSelection: selectionSystem ?? undefined,
      editorGizmo: gizmoSystem,
    });
  }
  if (selectionSystem && gizmoSystem) {
    bindSelectionToGizmo(selectionSystem, gizmoSystem);
  }
  if (stack.editorEventRouter && !editorEventRouter) {
    editorEventRouter = stack.editorEventRouter;
    if (currentContext) {
      currentContext.editorEventRouter = stack.editorEventRouter;
    }
  }
  if (stack.wallDraftingTool) {
    wallDraftingTool = stack.wallDraftingTool;
    if (currentContext) {
      currentContext.wallDraftingTool = stack.wallDraftingTool;
    }
  }
  if (stack.splineDraftingTool) {
    splineDraftingTool = stack.splineDraftingTool;
    if (currentContext) {
      currentContext.splineDraftingTool = stack.splineDraftingTool;
    }
  }
  if (stack.editorPainterSystem) {
    editorPainterSystem = stack.editorPainterSystem;
    if (currentContext) {
      currentContext.editorPainterSystem = stack.editorPainterSystem;
    }
  }
  if (stack.terrainPenTool) {
    terrainPenTool = stack.terrainPenTool;
    if (currentContext) {
      currentContext.terrainPenTool = stack.terrainPenTool;
    }
  }
  if (stack.texturePaintTool) {
    texturePaintTool = stack.texturePaintTool;
    if (currentContext) {
      currentContext.texturePaintTool = stack.texturePaintTool;
    }
  }
  if (stack.triggerVolumeTool) {
    triggerVolumeTool = stack.triggerVolumeTool;
    if (currentContext) {
      currentContext.triggerVolumeTool = stack.triggerVolumeTool;
    }
  }
  if (stack.biomeSystem) {
    biomeSystem = stack.biomeSystem;
    if (currentContext) {
      currentContext.biomeSystem = stack.biomeSystem;
    }
  }
  if (stack.roomGroupingSystem) {
    roomGroupingSystem = stack.roomGroupingSystem;
    if (currentContext) {
      currentContext.roomGroupingSystem = stack.roomGroupingSystem;
    }
  }
  if (stack.prefabPlacementSystem) {
    prefabPlacementSystem = stack.prefabPlacementSystem;
    if (currentContext) {
      currentContext.prefabPlacementSystem = stack.prefabPlacementSystem;
    }
  }
  if (stack.prefabSystem) {
    prefabSystem = stack.prefabSystem;
    if (currentContext) {
      currentContext.prefabSystem = stack.prefabSystem;
    }
  }
  gameBus.emit('stateMutation', {
    source: 'EngineRuntimeApi',
    path: 'engine.editorStack.bound',
    changedCount: [
      stack.editorToolCoordinator,
      stack.wallDraftingTool,
      stack.splineDraftingTool,
      stack.editorPainterSystem,
      stack.terrainPenTool,
      stack.texturePaintTool,
      stack.triggerVolumeTool,
      stack.biomeSystem,
      stack.roomGroupingSystem,
      stack.prefabPlacementSystem,
      stack.prefabSystem,
    ].filter(Boolean).length,
  });
}

export function getBiomeSystem(): BiomeSystem | null {
  return biomeSystem;
}

/**
 * Bind the PrefabSystem into the engine runtime API. The gameplay bootstrap
 * phase owns construction; this performs the context-equivalent binding so
 * Engine.getPrefabSystem() resolves a live instance.
 */
export function bindEnginePrefabSystem(system: PrefabSystem | null): void {
  if (system) {
    prefabSystem = system;
    if (currentContext) {
      currentContext.prefabSystem = system;
    }
  }
}

/**
 * Network Management API
 */

export function getNetworkManager(): NetworkManager | null {
  return networkManager;
}

export function getNetworkSyncSystem(): NetworkSyncSystem | null {
  return networkSyncSystem;
}

export function getReplicationSystem(): ReplicationSystem | null {
  return replicationSystem;
}

export function getResourceManager(): ResourceManager | null {
  return resourceManager;
}

export function getSpatialPartitionSystem(): SpatialPartitionSystem | null {
  return spatialPartitionSystem;
}

export function getSpatialGridSystem(): SpatialGridSystem | null {
  return spatialGridSystem;
}

export function getCullingSystem(): CullingSystem | null {
  return cullingSystem;
}

export function getVisibilitySystem(): VisibilitySystem | null {
  return visibilitySystem;
}

export function getSimulationActivationSystem(): SimulationActivationSystem | null {
  return simulationActivationSystem;
}

function spawnSpatialDebugEnemies(count: number): { requested: number; spawned: number } {
  if (!entityManager || count <= 0) {
    return { requested: count, spawned: 0 };
  }

  const referencePosition = localPlayerEntityId
    ? entityManager.getEntity(localPlayerEntityId)?.getPosition()
    : null;
  const origin = referencePosition ?? {
    x: getEngineCamera()?.position.x ?? 0,
    y: 0,
    z: getEngineCamera()?.position.z ?? 0,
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

export function getConsole(): GameConsole | null {
  return gameConsole ?? getGameConsole();
}

export function getInputRouter(): InputRouter | null {
  return inputRouter;
}

export function getPhysGunSystem(): PhysGunSystem | null {
  return physGunSystem;
}

/**
 * Whether the current game mode offers the physgun grab tool.
 *
 * REVERSIBLE, and the one place the mode policy should be applied from the
 * outside. The old `disablePhysGun()` call in the launch path latched the whole
 * system off with no inverse, so a mode that turned the tool off could not turn
 * it back on without leaving and re-entering Play mode.
 *
 * No-ops when no physgun was constructed (a minimal boot), and reports that
 * rather than pretending: a policy that silently does nothing is how "the
 * physgun does not work" stays a mystery.
 *
 * @returns whether the policy was applied.
 */
export function setPhysGunModeAvailable(available: boolean): boolean {
  const system = physGunSystem;
  if (!system) return false;
  system.setModeAvailable(available);
  return true;
}

export function getInventoryGridManager(): InventoryGridManager | null {
  return inventoryGridManager;
}

export function setRuntimePlayerId(playerId: string | null): void {
  preferredRuntimePlayerId = playerId;
  if (playerId && networkManager) {
    networkManager.setLocalPlayerId(playerId);
  }
}

export function getRuntimePlayerId(): string | null {
  return resolveInventoryPlayerId();
}

export function ensureGameplayUiActive(): void {
  inventoryGridUI?.enable();
  if (toolbarSystem) {
    toolbarSystem.setPhysGunCallbacks(
      () => physGunSystem?.activate(),
      () => physGunSystem?.deactivate(),
    );
    toolbarSystem.enable();
  }
}

export function getToolbarSystem(): ToolbarSystem | null {
  return toolbarSystem;
}

export function getInventoryGridUI(): InventoryGridUI | null {
  return inventoryGridUI;
}

export function getInteractionManager(): InteractionManager | null {
  return interactionManager;
}

export function getPickupSystem(): PickupSystem | null {
  return pickupSystem;
}

export function getInputManager(): InputManager | null {
  return inputManager;
}

export function getEngineDiagnostics(): EngineDiagnostics | null {
  return engineDiagnostics;
}

export function getDebugOverlay(): DebugOverlay | null {
  return debugOverlay;
}

export function getControlTower(): ControlTower | null {
  return controlTower;
}

/**
 * Runtime orchestration — EngineController
 */

/** Returns the singleton EngineController. Available after Engine.init(). */
export function getEngineController(): EngineController | null {
  return engineController;
}

export function getSystemContext(): SystemContext | null {
  return systemContext;
}

export function getSystemRegistry(): RegistryAdminPort | null {
  return systemRegistry;
}

/**
 * Read-only bridge to the KERNEL public system registry (the module singleton
 * where the corridor manifest registers runtime systems). Exposed so
 * diagnostics/harnesses can enumerate systems through the Engine facade
 * instead of scraping console tables. Read-only by design.
 */
export function listKernelRegisteredSystems(): Array<Record<string, unknown>> {
  return listKernelSystems().map((entry) => ({
    name: entry.name,
    status: entry.status,
    metadata: { displayName: entry.metadata?.displayName ?? null },
  }));
}

/** Read-only lookup in the kernel public registry by manifest id. */
export function getKernelRegisteredSystem<T = unknown>(name: string): T | null {
  return getKernelSystem<T>(name);
}

export function bindExternalSystemContext(id: string, system: unknown, capabilities?: Partial<SystemCapabilities>): void {
  if (!systemContext) return;
  bindSystemContext(system, id, systemContext, capabilities);
}

export function attachMultiplayerClientToSystemContext(client: import('@engine/3-network/network/MultiplayerClient').MultiplayerClient | null): void {
  systemContext?.network.attachClient(client);
}

/**
 * Attempt a guarded AppState transition.
 * Returns true if applied, false if the transition is not allowed.
 */
export function transitionAppState(next: AppState): boolean {
  if (!engineController) {
    console.error('[Engine] EngineController not initialised');
    return false;
  }
  return engineController.setAppState(next);
}

export function setAppState(next: AppState): boolean {
  return transitionAppState(next);
}

export function switchMode(next: AppState): boolean {
  return setAppState(next);
}

export function registerRuntimeSystem(id: string, system: unknown, phaseId?: string, force = false): boolean {
  if (!systemRegistry) {
    console.error('[Engine] Runtime system registry not initialised');
    return false;
  }
  systemRegistry.register(id, system as any, phaseId, force);
  return true;
}

export function replaceRuntimeSystem(id: string, system: unknown, phaseId?: string): boolean {
  if (!systemRegistry) {
    console.error('[Engine] Runtime system registry not initialised');
    return false;
  }
  systemRegistry.register(id, system as any, phaseId ?? systemRegistry.getPhaseOwner(id), true);
  return true;
}

export function setMenuCameraAuthority(): void {
  setCameraAuthority('menu');
}

export type { AppState };

export function createLocalPlayerEntity(color: number = 0xffff00): void {
  if (!entityManager) {
    console.warn('[Engine] EntityManager not available');
    return;
  }

  // Create local player entity
  const localPlayer = entityManager.createEntity('LocalPlayer', {
    position: { x: 0, y: 1, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
  });

  // Add local player marker component
  localPlayer.addComponent({
    name: 'localPlayer',
    data: { isLocal: true },
  });

  localPlayer.addComponent({
    name: 'collider',
    data: { ...createCapsuleCollider(0.4, 1.0) },
  });

  // Add render component (yellow capsule)
  localPlayer.addComponent({
    name: 'render',
    data: {
      meshType: 'capsule',
      color,
      geometry: { radius: 0.4, height: 1.0, radialSegments: 8 },
    },
  });

  // Add head torch light (debug/test - toggle with "L" key)
  localPlayer.addComponent({
    name: 'light',
    data: createSpotLightComponent({ castShadow: true }).data,
  });

  // Store localPlayer ID for debug features
  localPlayerEntityId = localPlayer.id;

  // Sync the entity with renderer
  const entityRenderer = getEntityRenderer();
  if (entityRenderer) {
    entityRenderer.syncEntity(localPlayer);
  }

  console.log('[Engine] Created local player entity');
}

/**
 * Save/Load Management API
 */

export function getSaveLoadManager(): SaveLoadManager | null {
  return saveLoadManager;
}

export function setContentPipeline(pipeline: ContentPipelineAdapter | null): void {
  contentPipeline = pipeline;
}

export function getContentPipeline(): ContentPipelineAdapter | null {
  return contentPipeline;
}

export function saveMap(name: string): boolean {
  if (contentPipeline) {
    return contentPipeline.saveMap(name);
  }
  if (!saveLoadManager) {
    console.warn('[Engine] SaveLoadManager not initialized');
    return false;
  }
  return saveLoadManager.saveMap(name);
}

export function loadMap(name: string): { success: boolean; entitiesCreated: number; settingsApplied: number } {
  if (contentPipeline) {
    const result = contentPipeline.loadMap(name);

    if (result.success && entityRenderer && entityManager) {
      const entities = entityManager.getEntities();
      for (const entity of entities) {
        if (!entity.hasComponent('render')) {
          continue;
        }
        entityRenderer.syncEntity(entity);
      }
    }

    return result;
  }
  if (!saveLoadManager) {
    console.warn('[Engine] SaveLoadManager not initialized');
    return { success: false, entitiesCreated: 0, settingsApplied: 0 };
  }

  const result = saveLoadManager.loadMap(name);

  // After loading, sync all entities with renderer
  if (result.success && entityRenderer && entityManager) {
    const entities = entityManager.getEntities();
    for (const entity of entities) {
      // Only sync if it doesn't already have rendering (avoid re-rendering)
      if (!entity.hasComponent('render')) {
        continue;
      }
      entityRenderer.syncEntity(entity);
    }
  }

  return result;
}

export function listMaps(): string[] {
  if (contentPipeline) {
    return contentPipeline.listMaps();
  }
  if (!saveLoadManager) {
    console.warn('[Engine] SaveLoadManager not initialized');
    return [];
  }
  return saveLoadManager.listMaps();
}

export function deleteMap(name: string): boolean {
  if (contentPipeline) {
    return contentPipeline.deleteMap(name);
  }
  if (!saveLoadManager) {
    console.warn('[Engine] SaveLoadManager not initialized');
    return false;
  }
  return saveLoadManager.deleteMap(name);
}

export function exportMap(name?: string): string {
  if (contentPipeline) {
    return contentPipeline.exportMap(name);
  }
  if (!saveLoadManager) {
    console.warn('[Engine] SaveLoadManager not initialized');
    return '';
  }
  return saveLoadManager.exportMap(name);
}

export function importMap(json: string, name?: string): { success: boolean; entitiesCreated: number; settingsApplied: number } {
  if (contentPipeline) {
    const result = contentPipeline.importMap(json, name);

    if (result.success && entityRenderer && entityManager) {
      const entities = entityManager.getEntities();
      for (const entity of entities) {
        if (!entity.hasComponent('render')) {
          continue;
        }
        entityRenderer.syncEntity(entity);
      }
    }

    return result;
  }
  if (!saveLoadManager) {
    console.warn('[Engine] SaveLoadManager not initialized');
    return { success: false, entitiesCreated: 0, settingsApplied: 0 };
  }

  const result = saveLoadManager.importMap(json, name);

  // After importing, sync all entities with renderer
  if (result.success && entityRenderer && entityManager) {
    const entities = entityManager.getEntities();
    for (const entity of entities) {
      // Only sync if it doesn't already have rendering
      if (!entity.hasComponent('render')) {
        continue;
      }
      entityRenderer.syncEntity(entity);
    }
  }

  return result;
}

export function getMapInfo(name: string) {
  if (contentPipeline?.getMapInfo) {
    return contentPipeline.getMapInfo(name);
  }
  if (!saveLoadManager) {
    console.warn('[Engine] SaveLoadManager not initialized');
    return null;
  }
  return saveLoadManager.getMapInfo(name);
}

/**
 * State Management API
 */
export function getStateManagerInstance() {
  return getStateManager();
}

// ── GAS (Gameplay Ability System) getters ─────────────────────────────────────

export function getGasDataRegistry(): DataRegistry | null {
  return gasDataRegistry;
}

export function getGasAttributeStore(): EntityAttributeStore | null {
  return gasAttributes;
}

export function getGasEffectSystem(): EffectSystem | null {
  return gasEffects;
}

export function getGasItemSystem(): ItemInstanceSystem | null {
  return gasItems;
}

/**
 * The ability system.
 *
 * NOT NAMED `getGasAbilitySystem` on purpose. The ability system is registered
 * under the id `abilitySystem` by `phase3-gameplay`, and `getGas*` on this
 * facade currently means "the GAS data stores constructed in core bootstrap".
 * The ability system is constructed later and registered in the system map, so
 * naming it with the same prefix would imply a lifecycle it does not have.
 *
 * Null before `phase3-gameplay` runs, which every caller treats as "no abilities
 * in this mode".
 */
export function getGasAbilitySystem(): AbilitySystem | null {
  const systems = getSystemContext()?.systems as Record<string, unknown> | undefined;
  return (systems?.['abilitySystem'] as AbilitySystem | undefined) ?? null;
}

/**
 * The weapon presentation (view-model) system.
 *
 * Null before `phase3-gameplay` has constructed it, which every caller treats
 * as "no view models in this mode".
 */
export function getWeaponPresentationSystem(): import('../../../2-systems/gameplay/game/WeaponPresentationSystem').WeaponPresentationSystem | null {
  const systems = getSystemContext()?.systems as Record<string, unknown> | undefined;
  return (systems?.['weaponPresentationSystem'] as import('../../../2-systems/gameplay/game/WeaponPresentationSystem').WeaponPresentationSystem | undefined) ?? null;
}

/**
 * Where a local player with no remembered position should be placed.
 *
 * NULL MEANS "THIS WORLD HAS NO OPINION", and every caller must fall back
 * rather than treat it as the origin. It is null on any map that does not set it,
 * and the fallback is documented where it is used — because the failure when
 * nobody sets it is a player inside a keep, and it looks like a physics bug
 * rather than like a missing registration.
 */
export function getAureliaSpawnResolver(): { x: number; y: number; z: number } | null {
  return getActiveSpawnResolver();
}

export { time, random, timer } from '@engine/0-foundation/foundation/EngineGlobals';

