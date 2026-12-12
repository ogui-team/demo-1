/**
 * ============================================================================
 * core/public-api.ts
 * ============================================================================
 * 
 * Public API barrel for the Core domain.
 * 
 * All exports from the core domain MUST go through this file.
 * Other domains MUST use:
 *   import { EntityManager, Entity, ... } from '@engine/core/public-api'
 * 
 * NOT:
 *   import { EntityManager } from './EntityManager'
 *   import { Entity } from './Entity'
 * 
 * ============================================================================
 */

// ─── Core Types ──────────────────────────────────────────────────────────────
export type {
  EntityID,
  System,
  Component,
  GameEvents,
  EditorTool,
  EditorMode,
  EditorComponentPathSegment,
  EditorEntityTransformSnapshot,
  EditorComponentSnapshot,
  EditorEntitySelectionPayload,
} from './types';

// ─── Entity System ───────────────────────────────────────────────────────────
export { Entity } from './Entity';
export type { Vector3, Transform, Component as EntityComponent, EntityData } from './Entity';

export { EntityManager } from './EntityManager';
export type {
  EntityManagerConfig,
  EntityQueryOptions,
  ActiveEntityDebugRecord,
  PlayerInitPhase,
} from './EntityManager';

// ─── Transform System ────────────────────────────────────────────────────────
export { TransformSystem } from './Transform';
export {
  initializeEntityTransform,
  syncEntityTransformFromState,
  getPosition,
  setPosition,
  getRotation,
  setRotation,
  getScale,
  setScale,
  translate,
  rotateAxis,
  scale,
  setPositionVec,
  getTransform,
  setTransform,
  removeEntityTransform,
  subscribeToTransform,
} from './Transform';

// ─── Event System ────────────────────────────────────────────────────────────
export { gameBus, EventBus } from './EventBus';
export type { Listener } from './EventBus';

export { logEvent, getRecentEvents } from './EventLogger';

// ─── Teardown Registry ───────────────────────────────────────────────────────
// TeardownRegistry is owned by 0-foundation/public-api (the layer below).
// Kernel consumers import it from '@engine/0-foundation/public-api' or from
// the dedicated '@engine/1-kernel/core/TeardownRegistry' barrel — not from here,
// to avoid a duplicate mapping of the same symbol.

// ─── System Registry ────────────────────────────────────────────────────────
export {
  registerSystem,
  registerSystemMetadata,
  getSystem,
  listSystems,
  markSystemUpdated,
  markSystemError,
  disableSystem,
  getActiveSystemNames,
  getSystemStateSnapshot,
  getSystemCapabilitiesSnapshot,
  getSystemDebugProperties,
  getSystemDebugValue,
  setSystemDebugValue,
  bindRuntimeRegistry,
  unbindRuntimeRegistry,
  resetKernelRegistry,
  isRuntimeRegistryBound,
} from './SystemRegistry';

export type {
  SystemStatus,
  DebugControlType,
  SystemDebugProperty,
  SystemDebugMetadata,
  RegisteredSystem,
} from './SystemRegistry';

// ─── System Contract (System Contracts; formerly SystemHealthCorridor) ──────
export {
  ensureEngineSystemContract,
  enforceSystemDisposeContract,
  bindSystemContext,
  getBoundSystemContext,
  deriveSystemCapabilities,
  createSystemAccessProxy,
  deriveSystemDebugState,
  createNetworkFacade,
  createReplicationFacade,
  markCorridorProxy,
  markBootstrapComplete,
  resetCorridorBootstrapState,
  setCorridorLogger,
  getCorridorLogger,
  NULL_ENGINE_LOGGER,
  SystemContractStore,
} from './SystemContract';

export type {
  EngineEvent,
  SystemCapabilities,
  SystemContextSystems,
  GameplayCommand,
  NetworkFacade,
  ReplicationFacade,
  SystemContext,
  EngineSystem,
  ContractEntry,
  IEngineLogger,
} from './SystemContract';

// ─── Input System ───────────────────────────────────────────────────────────
export { setContext, getContext, onContextChange } from './InputContext';
export type { InputContext } from './InputContext';

export { InputManager } from './InputManager';

export { InputRouter } from './InputRouter';
export type { RoutedInputHandler } from './InputRouter';

export { InputContextManager } from './InputContextManager';

// ─── Engine Controller ───────────────────────────────────────────────────────
export { EngineController } from './EngineController';
export { PlayEditStateMachine } from './PlayEditStateMachine';
export type { PlayEditStateMachineConfig, PlayEditSnapshot } from './PlayEditStateMachine';
export type { AppState, ControllerSystems } from './EngineController';

// ─── Engine Diagnostics ─────────────────────────────────────────────────────
export { EngineDiagnostics } from './EngineDiagnostics';
export type { EngineStats } from './EngineDiagnostics';

// ─── Runtime Performance ────────────────────────────────────────────────────
export {
  RuntimePerformanceMode,
  getRuntimePerformanceMode,
  setRuntimePerformanceMode,
  isDevMode,
  isReleaseMode,
  initRuntimePerformanceMode,
} from './RuntimePerformanceMode';
// ─── Command / Hermetic State Model ───────────────────────────────────────────
export type { DeepReadonly } from './CommandState';
export { HermeticStateStore, SYSTEM_TICK_TOKEN } from './CommandState';
export { CommandProcessor } from './CommandProcessor';
export type { ICommandDefinition, CommandContext, ValidationResult, EngineCommand } from './CommandProcessor';
// ─── Scene Graph ────────────────────────────────────────────────────────────
export { SceneGraph, registerEntityInSceneGraph, unregisterEntityFromSceneGraph } from './SceneGraph';
export type { SceneNode, HierarchyChangedEvent, HierarchyChangeCallback } from './SceneGraph';

// ─── Save/Load System ──────────────────────────────────────────────────────
export { SaveLoadManager } from './SaveLoadManager';
export type { SavedEntity, SavedWorldState } from './SaveLoadManager';

// ─── Replay System ─────────────────────────────────────────────────────────
export { ReplaySystem } from './ReplaySystem';

// ─── Undo/Redo System ─────────────────────────────────────────────────────
export { UndoRedoSystem } from './UndoRedoSystem';
export type { UndoRedoAction, UndoRedoSnapshot } from './UndoRedoSystem';

// ─── Entity Rendering ────────────────────────────────────────────────────────
// EntityRenderer lives in 2-systems/render (moved out of the kernel by the
// systems restructure). Layer rules forbid the kernel barrel from re-exporting
// upward, so consumers should reference the 2-systems module directly.

// ─── Scripting System ──────────────────────────────────────────────────────
export { ScriptingSystem, LifetimeScript, SpinScript } from './ScriptingSystem';
export type { SpawnDef, ScriptAPI, ScriptHostAPI, ScriptVec3, ScriptEventType, Script, AttachSourceResult } from './ScriptingSystem';
export {
  compileScriptSource,
  readScriptParamDefaults,
  normalizeScriptHooks,
  unknownScriptHooks,
  hasAnyHook,
  extractAuthorLine,
  ScriptShapeError,
  SCRIPT_HOOK_NAMES,
  SCRIPT_SHADOWED_GLOBALS,
} from './ScriptSource';
export type { CompiledScript, ScriptCompileResult, ScriptHookName } from './ScriptSource';

// ─── Editor Transaction Kernel (Milestone 1) ─────────────────────────────────
export type { IEditorCommand, CommandEntry, HistoryBranch, CoalescePolicy } from './editor/EditorCommand';
export { adaptLegacyAction } from './editor/EditorCommand';
export { CommandHistory } from './editor/CommandHistory';
export type { CommandHistoryOptions } from './editor/CommandHistory';
export { diffSnapshots, applyPatch } from './editor/SnapshotDiff';
export type { JsonPatchOp } from './editor/SnapshotDiff';
export { runCommand, runTransaction, rollback } from './editor/TransactionRunner';
export type { TransactionResult } from './editor/TransactionRunner';
export {
  createEmptyEditorDocument, editorDocumentFromEntities, editorEntityRecordFromSource,
  entitySourceFromEditorRecord, validateEditorDocument, serializeEditorDocument,
  deserializeEditorDocument, cloneEditorDocument,
} from './editor/EditorDocument';
export type {
  EditorDocument, EditorEntityRecord, EditorEntitySource, EditorVec3, EditorDocumentTerrain,
} from './editor/EditorDocument';

// ─── Editor architectural contracts (M1–M24 authority of truth) ──────────────
export type {
  AssetId, ICommand, ICommandBus, GizmoMode, TransformSpace, PivotMode,
  IGizmoRaycastHit, IEditorViewport, IAssetMetadata, IVirtualFileSystem, IAssetDatabase,
  IPrefabOverride, IPrefabInstance, ISelectionManager, PIEState, IPlayInEditorKernel,
} from './contracts/EditorContracts';
export { defineCommand, createCommandBus } from './contracts/EditorContracts';

// ─── Schema inspector (M6) ───────────────────────────────────────────────────
export { buildSchema, commonSchema, isMixed, offsetValues } from './editor/SchemaInspector';
export type { FieldSchema, FieldType, ComponentMeta } from './editor/SchemaInspector';

// ─── Node graph (M11) ────────────────────────────────────────────────────────
export { topoSort, reachableFromOutput, deadNodes, coerce } from './nodegraph/NodeGraph';
export type { GraphNode, GraphEdge, Coercion } from './nodegraph/NodeGraph';

// ─── Assets & VFS (M4) ───────────────────────────────────────────────────────
export { MemoryVFS, AssetDatabase, contentHash } from './assets/AssetDatabase';
export type { AssetType } from './assets/AssetDatabase';

// ─── Prefab overrides (M5) ───────────────────────────────────────────────────
export { computeOverrideDiff, applyOverrides, isOverridden } from './editor/PrefabOverrides';

// ─── Play-in-editor (M12) ────────────────────────────────────────────────────
export { PlayInEditorKernel } from './editor/PlayInEditorKernel';
export type { PlayInEditorHooks } from './editor/PlayInEditorKernel';

// ─── Localization (M22) ──────────────────────────────────────────────────────
export { StringTable, pseudolocalize, toPo } from './localization/Localization';

// ─── Plugin / extension API (M24) ────────────────────────────────────────────
export { EditorPluginRegistry } from './plugin/EditorPluginRegistry';
export type { InspectorDrawerRegistration, AssetTypeRegistration, ToolbarActionRegistration, ViewportOverlayRegistration } from './plugin/EditorPluginRegistry';

// ─── Profiler (M13) ──────────────────────────────────────────────────────────
export { FrameProfiler } from './profiler/FrameProfiler';
export type { MetricSet, ProfilerSnapshot } from './profiler/FrameProfiler';

// ─── Spline / path (M7) ──────────────────────────────────────────────────────
export { catmullRom, hermite, bezier, sampleSpline } from './geometry/Spline';
export type { SplineVec3 } from './geometry/Spline';

// ─── Collision matrix / joints (M9) ──────────────────────────────────────────
export { LayerCollisionMatrix, clampJoint, clampLinear } from './physics/CollisionMatrix';
export type { LayerInteraction } from './physics/CollisionMatrix';

// ─── Sequencer (M10) ─────────────────────────────────────────────────────────
export { evaluateTrack, findKeyframe } from './sequencer/Sequencer';
export type { Track, Keyframe, Interpolation } from './sequencer/Sequencer';

// ─── Audio graph (M17) ───────────────────────────────────────────────────────
export { attenuationGain, weightedPick, mixGains } from './audio/AudioGraph';
export type { AttenuationCurve, AttenuationParams, WeightedEntry } from './audio/AudioGraph';

// ─── UI canvas layout (M21) ──────────────────────────────────────────────────
export { resolveAnchorRect, flexStack, applySafeZone } from './ui/UiCanvas';
export type { AnchorPreset, Rect as UiRect, Size as UiSize, Insets } from './ui/UiCanvas';

// ─── Lighting (M8) ───────────────────────────────────────────────────────────
export { probeLattice, resolvePostVolume, probeWeight } from './lighting/Lighting';
export type { Bounds as LightBounds, PostVolume } from './lighting/Lighting';

// ─── Replication (M23) ───────────────────────────────────────────────────────
export { simulateDelivery, rttTicks, fieldsToReplicate, authorityColor } from './replication/Replication';
export type { NetMode, FieldNetFlag, Authority, NetworkProfile, DeliveryResult } from './replication/Replication';

// ─── Cooking / build (M14) ───────────────────────────────────────────────────
export { dependencyCrawl, buildManifest } from './build/Cooking';
export type { CookEntry, CookManifest } from './build/Cooking';

// ─── Material graph (M15) ────────────────────────────────────────────────────
export { packUniforms, countNodeTypes } from './material/MaterialGraph';
export type { MaterialNode, MaterialNodeType, UniformSpec, PackedBuffer } from './material/MaterialGraph';

// ─── Particles (M16) ─────────────────────────────────────────────────────────
export { Spawner, curlNoise, integrate, burst } from './particles/ParticleGraph';
export type { Particle } from './particles/ParticleGraph';

// ─── Navmesh + behavior tree (M18) ───────────────────────────────────────────
export { findPath, tickNode } from './nav/NavMesh';
export type { GridPoint, WalkGrid, BehaviorNode, BehaviorStatus } from './nav/NavMesh';

// ─── Terrain (M19) ───────────────────────────────────────────────────────────
export { Heightmap, Splatmap } from './terrain/Terrain';
export type { BrushMode } from './terrain/Terrain';

// ─── World partition / HLOD (M20) ────────────────────────────────────────────
export { cellOf, cellKey, cellsInBounds, applyStreaming, qemError } from './partition/WorldPartition';
export type { CellCoord, StreamCell } from './partition/WorldPartition';

// ─── UI shell mount (M24 / M6) ───────────────────────────────────────────────
export {
  panel, split, tabs, flattenPanels, findPanel, replacePanel, serializeLayout, deserializeLayout, WORKSPACE_PRESETS,
} from './shell/DockLayout';
export type { DockNode } from './shell/DockLayout';
export { EditorShell } from './shell/EditorShell';
export type { ShellSelection } from './shell/EditorShell';

// ─── Curious Agent (chain test harness) ──────────────────────────────────────
export { CuriousAgent, createDefaultAgent, DEFAULT_PROBES, mulberry32 } from './agent/CuriousAgent';
export type { Finding, Probe } from './agent/CuriousAgent';

// ─── Kernel System (Phase 2: DOD Architecture) ──────────────────────────────
export { KernelValidator, kernelValidator } from './kernel/KernelValidator';
export type { KernelValidationReport, KernelValidationError } from './kernel/KernelValidator';

export { CombatSystemDOD, queryEntityHealth } from './kernel/CombatSystemDOD';
export type { CombatConfig, CombatState } from './kernel/CombatSystemDOD';

export {
  KernelCommandType,
  KernelCommands,
  type KernelCommand,
  type ApplyDamageCommand,
  type ApplyHealingCommand,
  type KillEntityCommand,
  type FireWeaponCommand,
  type CreateProjectileCommand,
  type AnyKernelCommand,
} from './kernel/KernelCommandTypes';

// ─── Kernel Ports (circular dependency decoupling) ─────────────────────────
export type { RegistryPort, RegistryAdminPort } from './RegistryPort';
export type { EventBusPort } from './EventBusPort';
export type { CommandPort } from './kernel/CommandPort';
export type { PhasePort } from './kernel/PhasePort';
export type { TickPort } from './kernel/TickPort';
export type { AuditPort } from './AuditPort';
export type { ContractPort } from './ContractPort';
export type { FilterPort } from './FilterPort';
export type { GameSessionPort } from './GameSessionPort';
export type { HealthPort } from './HealthPort';

// ─── Raycast Layers ────────────────────────────────────────────────────────
export type { RaycastLayer } from './RaycastLayers';
export { matchesRaycastLayers, setRaycastLayers, setRaycastLayersRecursive } from './RaycastLayers';

// ─── Object Pool ──────────────────────────────────────────────────────────
export { ObjectPool } from './ObjectPool';
export type { IPoolable } from './ObjectPool';

// ─── System Watchdog (Monitoring) ────────────────────────────────────────
export { SystemWatchdog } from './SystemWatchdog';

// ─── Feature Manager ─────────────────────────────────────────────────────
export { FeatureManager, FEATURE_META } from './FeatureManager';
export type { FeatureKey } from './FeatureManager';

// ─── Entity Attributes ──────────────────────────────────────────────────────
export type { EntityAttributes } from './EntityAttributes';
export {
  initializeEntityAttributes,
  getEntityAttributes,
  setEntityAttributes,
  getEntityAttribute,
  setEntityAttribute,
  hasHitbox,
  setHitbox,
  isScriptGate,
  setScriptGate,
  isInvisible,
  setInvisible,
  addTag,
  removeTag,
  hasTag,
  setMetadata,
  getMetadata,
  subscribeToAttributes,
} from './EntityAttributes';

// ─── Entity Architecture (Phase 2 / P1) ─────────────────────────────────────
export { EntityRangeManager } from '../entity/EntityRangeManager';
export type {
  EntityRangeId,
  StaticEntityId,
  DynamicEntityId,
  EntityRangeLayout,
} from '../entity/EntityRangeManager';
export { defaultEntityRangeManager } from '../entity/EntityRangeManager';

export { SocketAttachmentSystem } from '../entity/SocketAttachmentSystem';
export type {
  SocketName,
  AttachmentId,
  SocketTransform,
  SocketDef,
  SkeletonDef,
  Attachment,
} from '../entity/SocketAttachmentSystem';
export {
  resolveSocketWorldMatrices,
  socketAttachmentSystem,
} from '../entity/SocketAttachmentSystem';

export { SubMeshSwapRegistry } from '../entity/SubMeshSwapRegistry';
export type {
  SubMeshSlotId,
  SubMeshIndex,
  SubMeshSlotDef,
  RaceTierKey,
  SubMeshMap,
  EntitySwapState,
} from '../entity/SubMeshSwapRegistry';
export { NO_SUB_MESH, subMeshSwapRegistry } from '../entity/SubMeshSwapRegistry';

// ─── Terrain Editing Tools Core (Phase 2 / P1) ──────────────────────────────
export { raycastHeightfield } from '../terrain/HeightfieldRaycaster';
export type {
  HeightSampler,
  RaycastHit,
  HeightfieldRaycastOptions,
} from '../terrain/HeightfieldRaycaster';

export { poissonDiskScatter, scatterPoissonDisk } from '../terrain/PoissonDiskScatter';
export type { PoissonPoint, PoissonDiskScatterOptions } from '../terrain/PoissonDiskScatter';

export {
  unit,
  smoothstep,
  smootherstep,
  linearFalloff,
  cosineFalloff,
  gaussianFalloff,
  radialFalloff,
  blendHeight,
  softTransitionHeight,
  gaussianBump,
} from '../terrain/TerrainStampMath';
export type { SoftTransitionParams } from '../terrain/TerrainStampMath';

// ─── Spatial Partitioning & Culling Core (Phase 3) ──────────────────────────
export { SpatialHashGrid3D } from '../spatial/SpatialHashGrid3D';
export type { EntityId as SpatialEntityId } from '../spatial/SpatialHashGrid3D';
export { defaultSpatialHashGrid } from '../spatial/SpatialHashGrid3D';

export { DynamicBVH } from '../spatial/DynamicBVH';
export type { EntityId as BvhEntityId } from '../spatial/DynamicBVH';
export { defaultDynamicBVH } from '../spatial/DynamicBVH';

export {
  extractFrustumPlanes,
  createFrustumPlanes,
  testAABB,
  testSphere,
  testSphereCenterRadius,
  cullAABBs,
  cullSpheres,
} from '../spatial/FrustumCullingMath';
export type { FrustumClassification } from '../spatial/FrustumCullingMath';
export { FRUSTUM_PLANE } from '../spatial/FrustumCullingMath';

// ─── Physics & Collision Core (Phase 3) ─────────────────────────────────────
export { sweptAABB, raySphere, rayAABB, capsuleAABB } from '../physics/AABBColliderCore';
export type {
  SweptHit,
  RaySphereHit,
  RayAABBHit,
  CapsuleAABBHit,
} from '../physics/AABBColliderCore';
export { aabb } from '../physics/AABBColliderCore';

export {
  slideVector,
  detectGround,
  slopeSlide,
  stepUp,
  snapToGround,
  clampVertical,
} from '../physics/CharacterControllerMath';
export type { GroundResult, SlideResult } from '../physics/CharacterControllerMath';

export { CollisionMatrix, defaultCollisionMatrix, type CollisionLayer } from '../physics/CollisionMatrix';
export { COLLISION_LAYER } from '../physics/CollisionMatrix';

// ─── Performance Budgets ────────────────────────────────────────────────────
export { NETWORK_PERFORMANCE_BUDGETS, RENDER_PERFORMANCE_BUDGETS, BUILD_PERFORMANCE_BUDGETS } from './PerformanceBudgets';

// ─── Editor State & History (Phase 2 / P1) ──────────────────────────────────
export { UndoRedoDiffBuffer } from '../editor/UndoRedoDiffBuffer';
export type {
  DiffKind,
  TransformDiff,
  SpawnDiff,
  DeleteDiff,
  DiffEntry,
  UndoRedoDiffBufferSnapshot,
  DiffBufferHandlers,
} from '../editor/UndoRedoDiffBuffer';
export { defaultUndoRedoDiffBuffer } from '../editor/UndoRedoDiffBuffer';

export { EditorWorldBusSeparator } from '../editor/EditorWorldBusSeparator';
export type { EditorEvents, WorldEvents } from '../editor/EditorWorldBusSeparator';
export {
  editorWorldBusSeparator,
  editorBus,
  worldBus,
} from '../editor/EditorWorldBusSeparator';

export { CameraContextStash } from '../editor/CameraContextStash';
export type { CameraMode, CameraContext, CameraContextStashOptions } from '../editor/CameraContextStash';
export { cameraContextStash } from '../editor/CameraContextStash';

// ─── Project Config ────────────────────────────────────────────────────────
export type { ProjectConfig } from './ProjectConfig';

// ─── Kernel (Physics Layer - under core) ──────────────────────────────────
export { SimulationKernel } from './kernel/SimulationKernel';

export { EntityMigrationSystem } from './kernel/EntityMigrationSystem';
export { ComponentMapper } from './kernel/ComponentMapper';
export { InventorySystem } from './kernel/InventorySystem';

// ─── Kernel Types and Storage Systems ───────────────────────────────
export type { EntityHandle, SimulationCommandSource, AuthoritativeSnapshot } from './kernel/types';
export { EntityRegistry } from './kernel/EntityRegistry';
export { PositionStorage } from './kernel/PositionStorage';
export { VelocityStorage } from './kernel/VelocityStorage';

// ─── Phase 2B Systems (DOD Kernel Layer) ────────────────────────────────────
export { KernelCommandQueue } from './kernel/KernelCommandQueue';
export { SnapshotReader } from './kernel/SnapshotReader';
export { SnapshotWriter, type KernelSnapshot } from './kernel/SnapshotWriter';
export { KernelStateHash, type KernelHashReference } from './kernel/KernelStateHash';
export { Float32BufferProxy, Int32BufferProxy, type DODBufferProxyConfig } from './kernel/DODBufferProxy';
export { KernelAuditSystem, type KernelAuditResult, createAuditSystemForKernel } from './kernel/KernelAuditSystem';
export { TransactionalKernelMode, type PhaseResolveResult, TransactionalCommandType } from './kernel/TransactionalKernelMode';
export { initTransactionalKernel } from './kernel/initTransactionalKernel';
export { MovementIntegrateSystem } from './kernel/MovementIntegrateSystem';
export { DODWeaponSystem } from './kernel/DODWeaponSystem';
export { HUDSyncSystem } from './kernel/HUDSyncSystem';

// ─── Runtime Infrastructure Exports ───────────────────────────────────────
export { HandleAllocator, EntityLifetimeRegistry, RuntimeHandleValidator } from './runtime';
export { FrameMemoryArena, RuntimeAllocator, ScratchBufferPool } from './runtime';
export { Vec2, Vec3, Vec4, Quaternion, Matrix4, AABB, Plane, Frustum, BoundingSphere, SIMDGeometryLibrary } from './runtime';

// ─── Save/Load & World Serialization Core (Phase 4) ───────────────────────
export { BinaryWorldWriter, BinaryWorldReader } from '../storage/BinaryWorldSerializer';
export {
  serializeWorldSnapshot,
  deserializeWorldSnapshot,
} from '../storage/BinaryWorldSerializer';
export type {
  TerrainChunkDelta,
  EntityStateSnapshot,
  CharacterDataSnapshot,
} from '../storage/BinaryWorldSerializer';
export { WORLD_SERIALIZATION_MAGIC, WORLD_SERIALIZATION_VERSION } from '../storage/BinaryWorldSerializer';
export type { SectionTag } from '../storage/BinaryWorldSerializer';

export { encodeRLE, decodeRLE } from '../storage/DeltaStateCompressor';
export {
  encodeDeltaInt32,
  decodeDeltaInt32,
  encodeDeltaFloat32,
  decodeDeltaFloat32,
  encodeDeltaThenRLE,
  decodeDeltaThenRLE,
  compressionRatio,
} from '../storage/DeltaStateCompressor';

export { SaveSchemaValidator, defaultSaveValidator, migrateV1ToV2 } from '../storage/SaveSchemaValidator';
export type {
  SchemaField,
  SchemaVersion,
  ValidationResult as SaveValidationResult,
  ValidationError as SaveValidationError,
} from '../storage/SaveSchemaValidator';
export { SAVE_MAGIC, CURRENT_SAVE_VERSION } from '../storage/SaveSchemaValidator';

// ─── Deterministic Time & Task Scheduler Core (Phase 4) ─────────────────────
export {
  DeterministicTimeLoop,
  defaultTimeLoop,
} from '../time/DeterministicTimeLoop';
export type { TimeLoopAdvance, TimeLoopOptions } from '../time/DeterministicTimeLoop';
export {
  DEFAULT_TICK_RATE_HZ,
  FIXED_DELTA_TIME_SECONDS,
  MAX_FRAME_SKIP,
} from '../time/DeterministicTimeLoop';

export { TimeDilationManager, defaultTimeDilationManager } from '../time/TimeDilationManager';
export type { TimeDilationOptions } from '../time/TimeDilationManager';

export { LockFreeRingBuffer, defaultLockFreeRingBuffer } from '../task/LockFreeRingBuffer';
export type { LockFreeRingBufferStats } from '../task/LockFreeRingBuffer';

// ─── Netcode Core (Phase 4) ─────────────────────────────────────────────────
export {
  BinaryPacketWriter,
  BinaryPacketReader,
  encodePlayerInput,
  encodeMoveCmd,
  encodeSnapshotDiff,
  encodePingPong,
  decodePacket,
} from '../netcode/BinaryPacketProtocol';
export type {
  PacketTag,
  PlayerInputPacket,
  MoveCmdPacket,
  SnapshotDiffPacket,
  PingPongPacket,
} from '../netcode/BinaryPacketProtocol';
export { PACKET_MAGIC, PACKET_PROTOCOL_VERSION, COORD_QUANT_RANGE } from '../netcode/BinaryPacketProtocol';
export {
  quantizeCoord,
  dequantizeCoord,
  quantizeAngle,
  dequantizeAngle,
} from '../netcode/BinaryPacketProtocol';

export {
  PredictionHistoryRingbuffer,
  checkReconciliation,
  applyReconciliation,
  RttTracker,
} from '../netcode/ClientPredictionMath';
export type { PredictionEntry, ReconciliationResult } from '../netcode/ClientPredictionMath';

export { EntityReplicationBuffer } from '../netcode/EntityReplicationBuffer';
export type { ReplicationFrame } from '../netcode/EntityReplicationBuffer';

// ─── ECS Component Pool Manager & Archetype Core (Phase 3) ──────────────────
export { ComponentPoolManager, componentPoolManager } from '../ecs/ComponentPoolManager';
export type { ComponentTypeId, EntityId, ComponentField } from '../ecs/ComponentPoolManager';
export { ComponentPool } from '../ecs/ComponentPoolManager';

export { ArchetypeBitmaskIndexer, archetypeBitmaskIndexer } from '../ecs/ArchetypeBitmaskIndexer';

export { EntityLifecycleManager, entityLifecycleManager } from '../ecs/EntityLifecycleManager';
export type { EntityId as EcsEntityId } from '../ecs/EntityLifecycleManager';

// ─── Worker Thread Pool, Bump Allocator & Kernel Metrics Profiler (Phase 4) ─
export {
  WorkerThreadPoolDispatcher,
} from '../worker/WorkerThreadPoolDispatcher';
export type {
  WorkerId,
  TaskId,
  Task,
  TaskResult,
  WorkerStats,
  WorkerConstructor,
  WorkerLike,
} from '../worker/WorkerThreadPoolDispatcher';

export { BumpArrayAllocator, bumpArrayAllocator } from '../memory/BumpArrayAllocator';
export type { BumpElementType, BumpArrayAllocatorOptions } from '../memory/BumpArrayAllocator';

export { KernelMetricsProfiler, kernelMetricsProfiler } from '../metrics/KernelMetricsProfiler';
export type {
  TimeSource,
  MetricSnapshot,
  FrameStats,
} from '../metrics/KernelMetricsProfiler';

// ─── Spatial Audio Event Engine (Phase 3) ──────────────────────────────────
export {
  distanceAttenuation,
  dopplerRatio,
  occlusionMuffling,
  SpatialAudioEngineCore,
  spatialAudioEngineCore,
} from '../audio/SpatialAudioEngineCore';
export type {
  AudioListener,
  PlayingVoice,
  VoiceSlot,
  AudioEvent,
  DispatchResult,
  SpatialAudioEngineCoreOptions,
} from '../audio/SpatialAudioEngineCore';
export type { AttenuationModel } from '../audio/SpatialAudioEngineCore';

// ─── Behavior Tree & Utility AI Core (Phase 3 & 4) ─────────────────────────
export {
  BehaviorTree,
  behaviorTree,
  SelectorNode,
  SequenceNode,
  ParallelNode,
  InverterNode,
  CooldownNode,
  RepeaterNode,
  Blackboard,
  ThreatTable,
  evaluatePathTargets,
  BlackboardEqualsNode,
  BlackboardSetNode,
  InRangeNode,
  SelectThreatTargetNode,
} from '../ai/BehaviorTreeCoreEngine';
export type {
  BTStatus,
  BTNode,
  BTActionNode,
  UtilityScore,
  ThreatEntry,
  PathTargetCandidate,
} from '../ai/BehaviorTreeCoreEngine';
