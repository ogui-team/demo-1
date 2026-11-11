import type * as THREE from 'three';
import type { SavedWorldState } from '@engine/1-kernel/core/SaveLoadManager';
import type { EntityManager, SaveLoadManager, TransformSystem, SceneGraph, EngineController, InputManager, SystemWatchdog } from '@engine/1-kernel/core/public-api';
import type { EntityRenderer } from '@engine/2-systems/render/EntityRenderer';
import type { NetworkManager } from '@engine/3-network/network/NetworkManager';
import type { NetworkSyncSystem } from '@engine/3-network/network/NetworkSyncSystem';
import type { ReplicationSystem } from '@engine/3-network/network/ReplicationSystem';
import type { ComponentInspector } from '../../editor/ComponentInspector';
import type { EditorToolCoordinator } from '../../editor/tools/EditorToolCoordinator';
import type { EditorEventRouter } from '../../editor/EditorEventRouter';
import type { PrefabPlacementSystem } from '../../editor/tools/PrefabPlacementSystem';
import type { EditorPainterSystem } from '../../editor/tools/EditorPainterSystem';
import type { TriggerVolumeTool } from '../../editor/tools/TriggerVolumeTool';
import type { EditorMenu } from '../../editor/EditorMenu';
import type { SelectionSystem } from '../../editor/tools/SelectionSystem';
import type { GizmoSystem } from '../../editor/tools/GizmoSystem';
import type { ResourceManager } from '@engine/2-systems/gameplay/systems/assets/ResourceManager';
import type { SpatialPartitionSystem } from '@engine/2-systems/gameplay/systems/physics/SpatialPartitionSystem';
import type { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import type { SpatialGridSystem } from '@engine/2-systems/gameplay/systems/physics/SpatialGridSystem';
import type { VisibilitySystem } from '@engine/2-systems/gameplay/systems/rendering/VisibilitySystem';
import type { SimulationActivationSystem } from '@engine/2-systems/gameplay/systems/world/SimulationActivationSystem';
import type { PlayController } from '../foundation/PlayController';
import type { EditorController } from '../../editor/EditorController';
import type { InventoryGridManager } from '@engine/2-systems/gameplay/systems/inventory/InventoryGridManager';
import type { ToolbarSystem } from '@engine/2-systems/gameplay/systems/inventory/ToolbarSystem';
import type { DataRegistry } from '@engine/2-systems/gameplay/systems/gas/DataRegistry';
import type { EntityAttributeStore } from '@engine/2-systems/gameplay/systems/gas/AttributeContainer';
import type { EffectSystem } from '@engine/2-systems/gameplay/systems/gas/EffectSystem';
import type { ItemInstanceSystem } from '@engine/2-systems/gameplay/systems/gas/ItemInstanceSystem';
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
  editorEventRouter: EditorEventRouter | null;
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
  systemRegistry: import('@engine/1-kernel/core/public-api').RegistryPort | null;
  renderingPipeline: PS1RenderingPipeline | null;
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