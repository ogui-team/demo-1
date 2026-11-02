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
export type { SpawnDef, ScriptAPI, ScriptEventType, Script } from './ScriptingSystem';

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

// ─── Performance Budgets ────────────────────────────────────────────────────
export { NETWORK_PERFORMANCE_BUDGETS, RENDER_PERFORMANCE_BUDGETS, BUILD_PERFORMANCE_BUDGETS } from './PerformanceBudgets';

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