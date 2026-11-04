import { PHYSICS_CONSTANTS } from '../../PhysicsConstants';
import { Entity, Vector3 } from '../../1-kernel/core/Entity';
import type { StatusMovementModifier } from './MovementModifierContracts';
import type { MovementFeelDebugConfig, MovementTuningConfig, ResolvedMovementTuningConfig } from './MovementTuningConfig';
import type { MovementRuntimeState, MovementCollisionContext } from './NetworkMovementPrediction';
import type { NetworkInputCommand, NetworkAbilityRequest } from './NetworkRuntimeContracts';
import type { InputDeliveryCounters } from './InputDelivery';

export interface NetworkManagerAdapter {
  onInputCommand(callback: (command: unknown) => void): () => void;
  onSnapshot(callback: (snapshot: unknown) => void): () => void;
  onHitValidationResult(callback: (result: unknown) => void): () => void;
  onHitValidationRequest(callback: (request: unknown) => void): () => void;
  onAbilityRequest(callback: (request: unknown) => void): () => void;
  onAbilityValidation(callback: (validation: unknown) => void): () => void;
  nextInputSequence(): number;
  sendInputCommand(command: unknown): void;
  sendAbilityRequest(request: unknown): void;
  sendHitValidationRequest(request: unknown): void;
  getLocalPlayerId(): string;
  sendSnapshot(snapshot: unknown): void;
  sendHitValidationResult(result: unknown): void;
  sendAbilityValidation(validation: unknown): void;
}

export interface NetworkSyncEntityManagerAdapter {
  getEntities(): Entity[];
}

interface ReplicationBindingAdapter {
  entity: Entity;
  instance?: object;
  velocityProvider?: () => Vector3;
  /**
   * `'authoritative'` (default) or `'mirror'`. See
   * `ReplicationSystem.ReplicationBinding.mode` for why this is one value and
   * not two independent booleans.
   */
  mode?: 'authoritative' | 'mirror';
}

export interface ReplicationSystemAdapter {
  unregisterBinding(entityId: string): void;
  registerBinding(entityId: string, binding: ReplicationBindingAdapter): void;
  applySnapshots(snapshots: unknown[]): string[];
  applySnapshot(snapshot: unknown, options?: { preservePosition?: boolean; preserveRotation?: boolean }): boolean;
  captureSnapshots(entityIds?: string[], tick?: number, deltaOnly?: boolean): unknown[];
}

export interface SpatialPartitionAdapter {
  updateEntry(id: string, position: Vector3, options?: {
    radius?: number;
    tags?: string[];
    isActive?: boolean;
    lastUsedTime?: number;
  }): void;
  markUsed(id: string, timestamp?: number): void;
  getRelevantEntityIds(center: Vector3, radius: number): string[];
}

export interface NetworkEntityIdRegistrar {
  reserveHandleForPlayer(playerId: string): boolean;
  registerNetworkEntityIdMapping(playerId: string, networkEntityId: string | number): boolean;
  hasHandleForNetworkEntityId(networkEntityId: string | number): boolean;
}

export interface NetworkSyncBinding {
  playerId: string;
  entity: Entity;
  movementSpeed?: number;
  acceleration?: number;
  collisionRadius?: number;
  replicatedInstance?: object;
  networkEntityId?: string;
}

/**
 * Options accepted by `bindRemotePlayer`.
 *
 * Deliberately narrower than the local path. A remote player is never
 * predicted, never owns a movement runtime state, and never claims a kernel
 * network handle — `bindLocalPlayer` does all three because the local player
 * has to survive a round trip to the server. Handing remotes the local options
 * shape would invite exactly that.
 */
export interface NetworkSyncRemoteBindOptions {
  /**
   * The `replicatedInstance` for this player: any object whose class carries
   * `@Replicated()` metadata, so `applyReplicatedState` can write the server's
   * authoritative values into it. `ReplicatedPlayerState` is the intended
   * implementation.
   *
   * Before this existed, `instance` was `undefined` on every single binding —
   * the field existed on `NetworkSyncBinding` and `registerPlayer` forwarded
   * it, but no caller ever supplied one, so `applyReplicatedState` could not
   * fire for any player, local or remote.
   */
  replicatedInstance?: object;
  networkEntityId?: string;
  collisionRadius?: number;
}

export interface NetworkMovementIntent {
  horizontalImpulse: number;
  direction: Vector3;
  jump?: boolean;
  crouch?: boolean;
  verticalImpulse?: number;
}

export interface MovementAuthorityDebugState {
  playerId: string | null;
  entityId: string | null;
  networkEntityId: string | null;
  currentPosition: Vector3 | null;
  movementIntent: NetworkMovementIntent | null;
  statusMovementModifier: StatusMovementModifier | null;
  derivedStatusMovementModifier: StatusMovementModifier | null;
  debugStatusMovementModifier: StatusMovementModifier | null;
  effectiveStatusMovementModifier: StatusMovementModifier | null;
}

export interface MovementTuningDebugState {
  playerId: string | null;
  base: MovementTuningConfig | null;
  live: ResolvedMovementTuningConfig | null;
  hasDebugOverride: boolean;
  hooks: {
    jumpPrepared: boolean;
    sprintPrepared: boolean;
    airControlPrepared: boolean;
    jumpRequested: boolean;
    sprintRequested: boolean;
    airborne: boolean;
    airControlEnabled: boolean;
    lastJumpImpulse: number;
  } | null;
}

export interface NetworkSyncConfig {
  networkManager: NetworkManagerAdapter;
  entityManager: NetworkSyncEntityManagerAdapter;
  replicationSystem: ReplicationSystemAdapter;
  spatialPartition: SpatialPartitionAdapter;
  /**
   * The active game mode's loadout port, used ONLY to seed the local
   * prediction's movement speed at bind time.
   *
   * Optional and deliberately narrow — `getSpawnLoadout` and nothing else.
   * Without it the system behaves exactly as before, which is what keeps
   * non-sheet modes (Horde, RTS, sandbox) free of a new dependency. The
   * alternative, reading the mode system from a global, is precisely what the
   * project's own architecture rules forbid.
   */
  gameModes?: NetworkSyncGameModePort;
  tickRate?: number;
  historySeconds?: number;
  relevanceRadius?: number;
  simulateAuthority?: boolean;
}

export interface NetworkSyncGameModePort {
  getSpawnLoadout(playerId: string): { moveSpeed?: number } | undefined;
}

export type NetworkAuthorityMode = 'local' | 'remote';
export type RemotePredictionMode = 'full' | 'rotation-only';

export interface HistoryFrame {
  tick: number;
  timestamp: number;
  entities: Map<string, unknown>;
}

export interface PendingAuthorityBinding {
  playerId: string;
  networkEntityId: string;
  queuedAt: number;
  lastCheckAt: number;
  checkCount: number;
}

export interface ResolvedStatusMovementModifier {
  speedMultiplier: number;
  blockMovement: boolean;
  impulseOverride: Vector3 | null;
}

/** The shape of the network sync system context that standalone bind/runtime functions operate on. */
export interface NetworkSyncContext {
  networkEntityIdsByPlayer: Map<string, string>;
  bindings: Map<string, NetworkSyncBinding>;
  replicationSystem: ReplicationSystemAdapter;
  networkEntityIdRegistrar: NetworkEntityIdRegistrar | null;
  tryRegisterNetworkEntityMapping(playerId: string, networkEntityId: string): boolean;
  getVelocity(playerId: string): Vector3;
  movementState: Map<string, MovementRuntimeState>;
  tick: number;
  createMovementRuntimeState(tick?: number): MovementRuntimeState;
  spatialPartition: SpatialPartitionAdapter;
  localPlayerId: string | null;
  movementDebugState: {
    localPlayerId: string | null;
    lastQueuedInputCommand: NetworkInputCommand | null;
    pendingInputCount: number;
    lastLiveInput: Record<string, unknown> | null;
    lastLiveInputDt: number | null;
    lastProcessedAuthoritativeInput: NetworkInputCommand | null;
    lastMovementIntent: NetworkMovementIntent | null;
    lastInputSource: string | null;
    lastMovementIntentSource: string | null;
    lastBindingResetAt: number | null;
    lastBindingResetDetails: { playerId: string; entityId: string | null; networkEntityId: string | null } | null;
    tick: number;
    timestamp: number;
    [key: string]: unknown;
  };
  pendingInputs: Map<string, NetworkInputCommand[]>;
  pendingMovementIntent: Map<string, NetworkMovementIntent>;
  lastProcessedInputSeq: Map<string, number>;
  statusMovementModifiers: Map<string, StatusMovementModifier>;
  derivedStatusMovementModifiers: Map<string, StatusMovementModifier>;
  debugStatusMovementModifiers: Map<string, StatusMovementModifier>;
  heldInput: NetworkInputCommand | null;
  commandSink: ((command: NetworkInputCommand) => void) | null;
  networkManager: NetworkManagerAdapter;
  lastServerTick: number;
  tickRate: number;
  historySeconds: number;
  inputDeliveryCounters: InputDeliveryCounters;
  authorityMode: 'local' | 'remote';
  remotePredictionMode: 'full' | 'rotation-only';
  liveInputs: Map<string, Record<string, unknown>>;
  entityManager: NetworkSyncEntityManagerAdapter;
  bindLocalPlayer(playerId: string, entity: Entity, options: Omit<NetworkSyncBinding, 'playerId' | 'entity'>): void;
  historyBuffer: Array<{ tick: number; timestamp: number; entities: Map<string, unknown> }>;
  abilityValidator: ((request: NetworkAbilityRequest) => boolean | string) | null;
  _stepLocalInputLogCount?: number;
  localStepAccumulator: number;
  localInputFixedStep: number;
  resolvedMovementTuningScratch: ResolvedMovementTuningConfig;
  movementFeelDebugConfigs: Map<string, MovementFeelDebugConfig>;
  collisionResolver: ((ctx: MovementCollisionContext) => Vector3) | null;
  pendingNetworkMappings: Map<string, string>;
  resolveStatusMovementModifier(playerId: string): ResolvedStatusMovementModifier;
  resolveReplicatedInstance?(playerId: string): object | undefined;
  ensureLocalPlayerBinding(): string | null;
  flushHeldInput(): void;
  findHistoryFrame(timestamp: number): { timestamp: number; tick?: number; entities: Map<string, unknown> } | undefined;
}

export function cloneVector(vector: Vector3 | undefined): Vector3 {
  if (!vector) return { x: 0, y: 0, z: 0 };
  return { x: vector.x, y: vector.y, z: vector.z };
}

export const MOVEMENT_JUMP_BUFFER_SECONDS = PHYSICS_CONSTANTS.PLAYER_JUMP_BUFFER_SECONDS;
export const MOVEMENT_COYOTE_TIME_SECONDS = PHYSICS_CONSTANTS.PLAYER_COYOTE_TIME_SECONDS;
export const LOCAL_RECONCILIATION_LERP_FACTOR = PHYSICS_CONSTANTS.CLIENT_RECONCILIATION_LERP_FACTOR;
export const LOCAL_DESYNC_WARNING_DISTANCE = PHYSICS_CONSTANTS.CLIENT_DESYNC_WARNING_DISTANCE;
export const LOCAL_DESYNC_WARNING_STREAK = PHYSICS_CONSTANTS.CLIENT_DESYNC_WARNING_STREAK;
export const LOCAL_VELOCITY_STOP_THRESHOLD = PHYSICS_CONSTANTS.CLIENT_LOCAL_VELOCITY_STOP_THRESHOLD;
export const CORRECTION_THRESHOLD = PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD;
export const POSITION_ERROR_DECAY_MS = PHYSICS_CONSTANTS.CLIENT_POSITION_ERROR_DECAY_MS;
export const POSITION_ERROR_DECAY_FACTOR = PHYSICS_CONSTANTS.CLIENT_POSITION_ERROR_DECAY_FACTOR;
