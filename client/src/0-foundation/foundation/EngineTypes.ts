import type * as THREE from 'three';
import type { SavedWorldState } from '../../1-kernel/core/SaveLoadManager';
import type { EntityManager, EntityRenderer, SelectionSystem, GizmoSystem, ComponentInspector, EditorToolCoordinator, PrefabPlacementSystem, EditorPainterSystem, TriggerVolumeTool, NetworkManager, NetworkSyncSystem, ReplicationSystem, ResourceManager, SpatialPartitionSystem, CullingSystem, SpatialGridSystem, VisibilitySystem, SimulationActivationSystem, SaveLoadManager, TransformSystem, SceneGraph, EditorMenu, PlayController, EditorController, EngineController, InputManager, SystemWatchdog, InventoryGridManager, ToolbarSystem, DataRegistry, EntityAttributeStore, EffectSystem, ItemInstanceSystem } from '../../4-runtime/runtime/BootstrapKit';
import type { InputRouter, EngineDiagnostics } from '@engine/1-kernel/core/public-api';
import type { ControlTower } from '../../4-runtime/runtime/ControlTower';
import type { DebugOverlay } from '../../4-runtime/ui/DebugOverlay';
import type { InventoryGridUI } from '../../4-runtime/ui/InventoryGridUI';
import type { LightingSystem } from '../../2-systems/gameplay/systems/LightingSystem';
import type { TerrainPenTool } from '../../4-runtime/editor/tools/TerrainPenTool';
import type { WallDraftingTool } from '../../4-runtime/editor/tools/WallDraftingTool';
import type { SplineDraftingTool } from '../../4-runtime/editor/tools/SplineDraftingTool';
import type { BiomeSystem } from '../../4-runtime/editor/tools/BiomeSystem';
import type { RoomGroupingSystem } from '../../4-runtime/editor/tools/RoomGroupingSystem';
import type { SystemRegistry } from '../../1-kernel/kernel/SystemRegistry';
import type { GameConsole } from '../../4-runtime/editor/Console';
import type { PS1RenderingPipeline } from '../../2-systems/render/PS1RenderingPipeline';
import type { CrunchyModernPipeline } from '../../2-systems/render/CrunchyModernPipeline';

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
  stateManager: ReturnType<typeof import('../../4-runtime/runtime/BootstrapKit').initStateManager>;
  entityManager: EntityManager;
  entityRenderer: EntityRenderer;
  selectionSystem: SelectionSystem | null;
  gizmoSystem: GizmoSystem | null;
  componentInspector: ComponentInspector | null;
  editorToolCoordinator: EditorToolCoordinator | null;
  prefabPlacementSystem: PrefabPlacementSystem | null;
  editorPainterSystem: EditorPainterSystem | null;
  triggerVolumeTool: TriggerVolumeTool | null;
  terrainPenTool: TerrainPenTool | null;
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
  spatialRuntimeDebugHud: import('../../4-runtime/runtime/SpatialRuntimeDebugHud').SpatialRuntimeDebugHud | null;
  saveLoadManager: SaveLoadManager | null;
  contentPipeline: ContentPipelineAdapter | null;
  transformSystem: TransformSystem | null;
  sceneGraph: SceneGraph | null;
  modeManager: ReturnType<typeof import('../../4-runtime/runtime/BootstrapKit').initModeManager>;
  editorMenu: EditorMenu | null;
  gameConsole: GameConsole | null;
  physGunSystem: import('../../4-runtime/runtime/BootstrapKit').PhysGunSystem | null;
  editorController: EditorController | null;
  playController: PlayController | null;
  localPlayerEntityId: string;
  interactionManager: import('../../4-runtime/runtime/BootstrapKit').InteractionManager | null;
  pickupSystem: import('../../4-runtime/runtime/BootstrapKit').PickupSystem | null;
  frameCount: number;
  inventoryGridManager: InventoryGridManager | null;
  inventoryGridUI: InventoryGridUI | null;
  toolbarSystem: ToolbarSystem | null;
  preferredRuntimePlayerId: string | null;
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
  systemContext: import('../../4-runtime/runtime/BootstrapKit').SystemContext | null;
  systemRegistry: import('../../1-kernel/kernel/SystemRegistry').SystemRegistry | null;
  useCrunchyModernPipeline: boolean;
  baseSceneRenderTarget: THREE.WebGLRenderTarget | null;
  renderingPipeline: PS1RenderingPipeline | null;
  crunchyModernPipeline: CrunchyModernPipeline | null;
}
