import type * as THREE from 'three';
import type { SavedWorldState } from '@engine/1-kernel/core/SaveLoadManager';
import type { EntityManager, EntityRenderer, SelectionSystem, GizmoSystem, ComponentInspector, EditorToolCoordinator, PrefabPlacementSystem, EditorPainterSystem, TriggerVolumeTool, NetworkManager, NetworkSyncSystem, ReplicationSystem, ResourceManager, SpatialPartitionSystem, CullingSystem, SpatialGridSystem, VisibilitySystem, SimulationActivationSystem, SaveLoadManager, TransformSystem, SceneGraph, EditorMenu, PlayController, EditorController, EngineController, InputManager, SystemWatchdog, InventoryGridManager, ToolbarSystem, DataRegistry, EntityAttributeStore, EffectSystem, ItemInstanceSystem } from '../BootstrapKit';
import type { InputRouter, EngineDiagnostics } from '@engine/1-kernel/core/public-api';
import type { ControlTower } from '../ControlTower';
import type { DebugOverlay } from '../../ui/DebugOverlay';
import type { InventoryGridUI } from '../../ui/InventoryGridUI';
import type { LightingSystem } from '@engine/2-systems/gameplay/systems/rendering/LightingSystem';
import type { TerrainPenTool } from '../../editor/tools/TerrainPenTool';
import type { TexturePaintTool } from '../../editor/tools/TexturePaintTool';
import type { WallDraftingTool } from '../../editor/tools/WallDraftingTool';
import type { SplineDraftingTool } from '../../editor/tools/SplineDraftingTool';
import type { BiomeSystem } from '../../editor/tools/BiomeSystem';
import type { RoomGroupingSystem } from '../../editor/tools/RoomGroupingSystem';
import type { GameConsole } from '../../editor/Console';
import type { PS1RenderingPipeline } from '@engine/2-systems/render/PS1RenderingPipeline';
import type { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';
import type { CrunchyModernPipeline } from '@engine/2-systems/render/CrunchyModernPipeline';
import type { DisplayController } from '@engine/2-systems/render/DisplayController';
import type { ResourceScope } from '../../lifecycle/ResourceScope';
import type { PrefabSystem } from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';

export interface EngineConfig {
  fogDensity?: number;
  fogColor?: number;
  ambientLightIntensity?: number;
  directionalLightIntensity?: number;
}

export interface CoreOptions extends EngineConfig {}
export type ExtendedConfig = Record<string, unknown>;
export interface CoreEngineState extends EngineInstance {}

export interface EngineInstance {
  scene: THREE.Scene;
  camera: THREE.Camera;
  renderer: THREE.WebGLRenderer;
  /** Available only when a display service has been installed. */
  displayController?: DisplayController;
}

export interface ContentPipelineAdapter {
  saveMap(name: string): boolean;
  loadMap(name: string): { success: boolean; entitiesCreated: number; settingsApplied: number };
  listMaps(): string[];
  deleteMap(name: string): boolean;
  exportMap(name?: string): string;
  importMap(json: string, name?: string): { success: boolean; entitiesCreated: number; settingsApplied: number };
  getMapInfo?(name: string): SavedWorldState | null;
  getDebugState?(): Record<string, unknown>;
}

export interface EngineInternalContext {
  scene: THREE.Scene;
  camera: THREE.Camera;
  renderer: THREE.WebGLRenderer;
  stateManager: ReturnType<typeof import('@engine/4-runtime/runtime/BootstrapKit').initStateManager>;
  entityManager: EntityManager;
  entityRenderer: EntityRenderer;
  selectionSystem: SelectionSystem | null;
  gizmoSystem: GizmoSystem | null;
  componentInspector: ComponentInspector | null;
  editorToolCoordinator: EditorToolCoordinator | null;
  prefabPlacementSystem: PrefabPlacementSystem | null;
  prefabSystem: PrefabSystem | null;
  editorPainterSystem: EditorPainterSystem | null;
  triggerVolumeTool: TriggerVolumeTool | null;
  terrainPenTool: TerrainPenTool | null;
  texturePaintTool: TexturePaintTool | null;
  wallDraftingTool: WallDraftingTool | null;
  splineDraftingTool: SplineDraftingTool | null;
  biomeSystem: BiomeSystem | null;
  roomGroupingSystem: RoomGroupingSystem | null;
  networkManager: NetworkManager | null;
  networkSyncSystem: NetworkSyncSystem | null;
  replicationSystem: ReplicationSystem | null;
  resourceManager: ResourceManager | null;
  spatialPartitionSystem: SpatialPartitionSystem | null;
  cullingSystem: CullingSystem | null;
  spatialGridSystem: SpatialGridSystem | null;
  visibilitySystem: VisibilitySystem | null;
  simulationActivationSystem: SimulationActivationSystem | null;
  lightingSystem: LightingSystem | null;
  spatialRuntimeDebugHud: import('@engine/4-runtime/runtime/SpatialRuntimeDebugHud').SpatialRuntimeDebugHud | null;
  saveLoadManager: SaveLoadManager | null;
  contentPipeline: ContentPipelineAdapter | null;
  transformSystem: TransformSystem | null;
  sceneGraph: SceneGraph | null;
  modeManager: ReturnType<typeof import('@engine/4-runtime/runtime/BootstrapKit').initModeManager>;
  editorMenu: EditorMenu | null;
  gameConsole: GameConsole | null;
  physGunSystem: import('@engine/4-runtime/runtime/BootstrapKit').PhysGunSystem | null;
  editorController: EditorController | null;
  playController: PlayController | null;
  localPlayerEntityId: string;
  interactionManager: import('@engine/4-runtime/runtime/BootstrapKit').InteractionManager | null;
  pickupSystem: import('@engine/4-runtime/runtime/BootstrapKit').PickupSystem | null;
  frameCount: number;
  inventoryGridManager: InventoryGridManager | null;
  inventoryGridUI: InventoryGridUI | null;
  toolbarSystem: ToolbarSystem | null;
  inventoryPickupService: import('@engine/4-runtime/runtime/BootstrapKit').InventoryPickupService | null;
  preferredRuntimePlayerId: string | null;
  /** Root scope, disposed with the engine. */
  engineScope?: ResourceScope;
  /** Session scope, disposed when leaving Play mode. */
  playScope?: ResourceScope;
  cleanupCallbacks: Array<() => void>;
  gasDataRegistry: DataRegistry | null;
  gasAttributes: EntityAttributeStore | null;
  gasEffects: EffectSystem | null;
  gasItems: ItemInstanceSystem | null;
  engineController: EngineController | null;
  inputRouter: InputRouter | null;
  inputManager: InputManager | null;
  engineDiagnostics: EngineDiagnostics | null;
  systemWatchdog: SystemWatchdog | null;
  controlTower: ControlTower | null;
  debugOverlay: DebugOverlay | null;
  systemContext: import('@engine/4-runtime/runtime/BootstrapKit').SystemContext | null;
  systemRegistry: import('@engine/1-kernel/kernel/SystemRegistry').SystemRegistry | null;
  useCrunchyModernPipeline: boolean;
  baseSceneRenderTarget: THREE.WebGLRenderTarget | null;
  renderingPipeline: PS1RenderingPipeline | null;
  crunchyModernPipeline: CrunchyModernPipeline | null;
  /**
   * Mutable holder for the floating-origin shifter, read by the render loop on
   * every frame.
   *
   * A holder rather than a plain reference because the loop is registered
   * before the phased bootstrap constructs the shifter, and the later layer
   * assigns it. Exposing the holder here is what lets that later layer bind the
   * origin without `EngineBootstrapCore` owning module-level mutable state.
   */
  renderOrigin: { current: RenderOriginShift | null };
}