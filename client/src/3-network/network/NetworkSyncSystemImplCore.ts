import type { SystemCapabilities, SystemContext } from '../../1-kernel/core/SystemContract';
import { Entity, Vector3 } from '../../1-kernel/core/Entity';
import {
  NetworkAbilityRequest,
  NetworkAbilityValidation,
  NetworkHitValidationRequest,
  NetworkHitValidationResult,
  NetworkInputCommand,
  NetworkReplicatedEntityState,
  NetworkSnapshot,
} from './NetworkRuntimeContracts';
import type { StatusMovementModifier } from './MovementModifierContracts';
// Imported as a TYPE, not re-exported only: `bindRemotePlayer` below uses it
// as a parameter type. The re-export at the bottom of this file does not bring
// the name into local scope, so without this import the parameter resolved to
// nothing and TS reported `Cannot find name 'NetworkSyncRemoteBindOptions'`.
import type { NetworkSyncRemoteBindOptions } from './NetworkSyncSystemTypes';
import {
  DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG,
  createResolvedMovementTuningConfig,
  hasMovementFeelDebugOverride,
  sanitizeMovementFeelDebugConfig,
  type MovementFeelDebugConfig,
  type MovementTuningConfig,
  type ResolvedMovementTuningConfig,
} from './MovementTuningConfig';
import {
  applyInput,
  applyRotation,
  buildBaseMovementTuning,
  createMovementRuntimeState,
  parseStatusMovementModifier,
  resolveMovementTuning,
  resolveStatusMovementModifier,
  toStatusMovementModifier,
  normalizePlanarIntentDirection,
  MovementRuntimeState,
  MovementCollisionContext,
  angleDelta,
} from './NetworkMovementPrediction';
import {
  applyAuthoritativeSnapshot as applyAuthoritativeSnapshotImpl,
} from './NetworkSyncReconciliation';
import {
  processAuthoritativeInputs as processAuthoritativeInputsImpl,
  applyLiveLocalInput as applyLiveLocalInputImpl,
  broadcastSnapshot as broadcastSnapshotImpl,
  captureHistoryFrame as captureHistoryFrameImpl,
  findHistoryFrame as findHistoryFrameImpl,
  validateHitscan as validateHitscanImpl,
  validateAbilityRequest as validateAbilityRequestImpl,
  handleAbilityValidation as handleAbilityValidationImpl,
  resolveLastProcessedInputSequence,
  resolveLastProcessedInputTick,
  pruneAcknowledgedInputs,
} from './NetworkSyncRuntime';
import { applyPositionErrorDecay as applyPositionErrorDecayImpl } from './NetworkSyncVisualCorrection';
import {
  resetRuntimeState,
  setStatusMovementModifier as setStatusMovementModifierImpl,
  setDerivedStatusMovementModifier as setDerivedStatusMovementModifierImpl,
  setDebugStatusMovementModifier as setDebugStatusMovementModifierImpl,
  setMovementFeelDebugConfig as setMovementFeelDebugConfigImpl,
  getMovementTuningDebugState as getMovementTuningDebugStateImpl,
  getMovementAuthorityDebugState as getMovementAuthorityDebugStateImpl,
  getAllMovementAuthorityDebugStates as getAllMovementAuthorityDebugStatesImpl,
} from './NetworkSyncDebug';
import {
  registerPlayer as registerPlayerImpl,
  bindLocalPlayer as bindLocalPlayerImpl,
  bindRemotePlayer as bindRemotePlayerImpl,
  unbindRemotePlayer as unbindRemotePlayerImpl,
  setAbilityValidator as setAbilityValidatorImpl,
  queueLocalInput as queueLocalInputImpl,
  flushHeldInput as flushHeldInputImpl,
  stepLocalInput as stepLocalInputImpl,
  setLiveLocalInput as setLiveLocalInputImpl,
  clearLiveLocalInput as clearLiveLocalInputImpl,
  requestAbilityActivation as requestAbilityActivationImpl,
  requestHitscanValidation as requestHitscanValidationImpl,
  forceLocalState as forceLocalStateImpl,
  clearPendingInputs as clearPendingInputsImpl,
} from './NetworkSyncSystemBindings';
import {
  createInputDeliveryCounters,
  type InputDeliveryCounters,
} from './InputDelivery';
import {
  isSnapshotDataComplete as isSnapshotDataCompleteImpl,
  queuePendingAuthorityBinding as queuePendingAuthorityBindingImpl,
  processPendingAuthorityBindings as processPendingAuthorityBindingsImpl,
} from './NetworkSyncSystemAwaitReady';
import { getDiagnostics as getDiagnosticsImpl } from './NetworkSyncDiagnostics';
import { applyAuthoritativeMovementState as applyAuthoritativeMovementStateImpl } from './NetworkSyncMovementState';
import { initializeNetworkSyncSystem, initNetworkSyncSystem, disposeNetworkSyncSystem } from './NetworkSyncSystemLifecycle';
import { updateNetworkSyncSystem } from './NetworkSyncSystemRuntime';
import {
  ensureLocalPlayerBinding,
  tryRegisterNetworkEntityMapping,
  flushPendingNetworkMappings,
  getVelocity as getVelocityImpl,
  getLocalPlayerTransform as getLocalPlayerTransformImpl,
  getLocalResolvedMovementState as getLocalResolvedMovementStateImpl,
  getLocalBindingStatus as getLocalBindingStatusImpl,
  dropNetworkEntityCache as dropNetworkEntityCacheImpl,
} from './NetworkSyncSystemLocalBinding';
import {
  enforceLocalIdentityRebind as enforceLocalIdentityRebindImpl,
  hasConfirmedNetworkHandle as hasConfirmedNetworkHandleImpl,
} from './NetworkSyncSystemAuthority';
import type {
  NetworkManagerAdapter,
  NetworkSyncEntityManagerAdapter,
  ReplicationSystemAdapter,
  SpatialPartitionAdapter,
  NetworkEntityIdRegistrar,
  NetworkSyncBinding,
  NetworkMovementIntent,
  MovementAuthorityDebugState,
  MovementTuningDebugState,
  NetworkSyncConfig,
  NetworkAuthorityMode,
  RemotePredictionMode,
  HistoryFrame,
  PendingAuthorityBinding,
  ResolvedStatusMovementModifier,
  NetworkSyncContext,
} from './NetworkSyncSystemTypes';

interface MovementDebugState {
  localPlayerId: string | null;
  localEntityId: string | null;
  localNetworkEntityId: string | null;
  bindingIsBound: boolean;
  lastQueuedInputCommand: NetworkInputCommand | null;
  pendingInputCount: number;
  lastLiveInput: Record<string, unknown> | null;
  lastLiveInputDt: number | null;
  lastProcessedAuthoritativeInput: NetworkInputCommand | null;
  lastMovementIntent: NetworkMovementIntent | null;
  lastInputSource: string | null;
  lastMovementIntentSource: string | null;
  lastBindingResetAt: number | null;
  lastBindingResetDetails: {
    playerId: string;
    entityId: string | null;
    networkEntityId: string | null;
  } | null;
  tick: number;
  timestamp: number;
  [key: string]: unknown;
}

function createMovementDebugState(): MovementDebugState {
  return {
    localPlayerId: null,
    localEntityId: null,
    localNetworkEntityId: null,
    bindingIsBound: false,
    lastQueuedInputCommand: null,
    pendingInputCount: 0,
    lastLiveInput: null,
    lastLiveInputDt: null,
    lastProcessedAuthoritativeInput: null,
    lastMovementIntent: null,
    lastInputSource: null,
    lastMovementIntentSource: null,
    lastBindingResetAt: null,
    lastBindingResetDetails: null,
    tick: 0,
    timestamp: 0,
  };
}

export type {
  NetworkSyncConfig,
  NetworkAuthorityMode,
  RemotePredictionMode,
  NetworkSyncBinding,
  NetworkSyncRemoteBindOptions,
  NetworkMovementIntent,
  MovementAuthorityDebugState,
  MovementTuningDebugState,
} from './NetworkSyncSystemTypes';

export class NetworkSyncSystem implements NetworkSyncContext {
  public readonly networkManager!: NetworkManagerAdapter;
  public entityManager!: NetworkSyncEntityManagerAdapter;
  public replicationSystem!: ReplicationSystemAdapter;
  public spatialPartition!: SpatialPartitionAdapter;
  public readonly tickRate!: number;
  public readonly fixedStep!: number;
  public readonly localInputFixedStep!: number;
  public readonly historySeconds!: number;
  public readonly relevanceRadius!: number;
  public readonly simulateAuthority!: boolean;

  public readonly bindings = new Map<string, NetworkSyncBinding>();
  public readonly networkEntityIdsByPlayer = new Map<string, string>();
  public readonly pendingInputs = new Map<string, NetworkInputCommand[]>();
  public readonly liveInputs = new Map<string, Record<string, unknown>>();
  public readonly authoritativeInputQueue: NetworkInputCommand[] = [];
  public readonly historyBuffer: HistoryFrame[] = [];
  public readonly lastProcessedInputSeq = new Map<string, number>();
  public readonly movementState = new Map<string, MovementRuntimeState>();
  public readonly pendingMovementIntent = new Map<string, NetworkMovementIntent>();
  public readonly statusMovementModifiers = new Map<string, StatusMovementModifier>();
  public readonly derivedStatusMovementModifiers = new Map<string, StatusMovementModifier>();
  public readonly debugStatusMovementModifiers = new Map<string, StatusMovementModifier>();
  public readonly movementFeelDebugConfigs = new Map<string, MovementFeelDebugConfig>();
  public readonly pendingNetworkMappings = new Map<string, string>();
  public readonly movementDebugState = createMovementDebugState();

  /** ─ AWAIT-READY HANDSHAKE: Entities waiting for complete authoritativeSnapshot before bind ─ */
  public readonly pendingAuthorityBindings = new Map<string, PendingAuthorityBinding>();

  /** Kernel bridge — registered by bootstrap to keep DOD buffers in sync with network bindings. */
  public networkEntityIdRegistrar: NetworkEntityIdRegistrar | null = null;
  /**
   * Mints the `replicatedInstance` for a local bind when the caller supplied
   * none. Installed by the runtime coordinator, which owns the concrete mirror
   * type — this layer must not name a 2-systems class, since 3-network is
   * below 2-systems in the dependency direction and a 2 → 3 import is what the
   * architecture forbids.
   */
  public replicatedStateFactory: ((playerId: string) => object) | null = null;
  /** Emitted once per session when the first snapshot containing the local player is applied. */
  public hasEmittedFullSyncData = false;

  public authorityMode: NetworkAuthorityMode = 'local';
  public remotePredictionMode: RemotePredictionMode = 'full';
  public predictionEnabled = true;
  public localReconciliationEnabled = false;
  public visualCorrectionEnabled = false;
  public reconciliationOverrideEnabled = false;
  private reconciliationThreshold = 0.5;
  private softReconciliationThreshold = 1.1;
  public localPlayerId: string | null = null;
  private lastAppliedSnapshotTick: number | null = null;
  private lastLocalSnapshotTick: number | null = null;
  public lastServerTick: number = 0; // MILESTONE 1: Track server tick for Tick-Ack protocol
  /** Server-to-client clock offset in ms: `serverTimestamp - clientNow` at snapshot receipt. */
  private serverClockOffsetMs: number = 0; // MILESTONE 1: Cloud-synced global time offset
  private fixedAccumulator = 0;
  public localStepAccumulator = 0;
  public tick = 0;
  public abilityValidator: ((request: NetworkAbilityRequest) => boolean | string) | null = null;
  public commandSink: ((command: NetworkInputCommand) => void) | null = null;
  /**
   * A CLIENT-LOCAL fact: all four `PlayerInitPhase` entries (entity,
   * inventory, abilities, avatar) are marked ready.
   *
   * It used to gate the outbound input command, which was a category error
   * and the direct cause of the persistent hub losing every movement input: the
   * four phases describe the LOCAL player model, and in a session where the
   * server owns the inventory the 'inventory' phase is never marked at all,
   * so the gate never opened and every command was diverted into the
   * loopback — which discards it in remote authority.
   *
   * The gate that actually matters belongs to the layers that can see the
   * connection: the server adds the player before it sends GAME_START, and
   * `MultiplayerClient.sendMovementCommand` refuses to send until the socket
   * is open and the game has started. See `InputDelivery.ts`.
   *
   * The flag is still recorded, and it is still reported by `getDiagnostics`,
   * because it is a fact about the local player and other code reads it.
   */
  private playerInitReady = false;
  /**
   * An input command that nothing could carry yet, waiting for a delivery
   * path. The newest one wins; it is delivered as soon as the authority is
   * reachable. `null` when there is nothing waiting.
   */
  public heldInput: NetworkInputCommand | null = null;
  /**
   * What happened to every outbound input command. The observable half of
   * the input-queue fix — a counter is still true an hour later, and a
   * twenty-hertz `console.warn` is not.
   */
  public readonly inputDeliveryCounters = createInputDeliveryCounters();
  public collisionResolver: ((context: MovementCollisionContext) => Vector3) | null = null;
  private systemContext: SystemContext | null = null;
  public readonly resolvedMovementTuningScratch = createResolvedMovementTuningConfig();
  public _stepLocalInputLogCount?: number;

  constructor(config: NetworkSyncConfig) {
    initializeNetworkSyncSystem(this, config);
  }

  init(ctx: SystemContext): void {
    initNetworkSyncSystem(this, ctx);
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  /**
   * Attaches the game-mode loadout port used to seed local movement speed.
   *
   * A setter rather than a constructor argument because the two systems are
   * built independently: `EngineBootstrapCore` constructs NetworkSyncSystem
   * long before `bootstrapClientRuntime` constructs the GameModeSystem, and
   * threading the port through the constructor would invert that order or
   * force a global. Missing port is a supported state — the resolver then
   * falls back to the tuning constant, which is the pre-existing behaviour.
   */
  setGameModesPort(port: { getSpawnLoadout(playerId: string): { moveSpeed?: number } | undefined } | undefined): void {
    (this as unknown as { gameModes?: unknown }).gameModes = port;
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: true,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      reconciliationEnabled: this.localReconciliationEnabled,
      visualCorrectionEnabled: this.visualCorrectionEnabled,
      overrideCorrectionEnabled: this.reconciliationOverrideEnabled,
      metrics: this.getDiagnostics(),
    };
  }

  setLocalReconciliationEnabled(enabled: boolean): void {
    this.localReconciliationEnabled = enabled;
  }

  isLocalReconciliationEnabled(): boolean {
    return this.localReconciliationEnabled;
  }

  setVisualCorrectionEnabled(enabled: boolean): void {
    this.visualCorrectionEnabled = enabled;
  }

  isVisualCorrectionEnabled(): boolean {
    return this.visualCorrectionEnabled;
  }

  setReconciliationOverrideEnabled(enabled: boolean): void {
    this.reconciliationOverrideEnabled = enabled;
  }

  isReconciliationOverrideEnabled(): boolean {
    return this.reconciliationOverrideEnabled;
  }

  setAuthorityMode(mode: NetworkAuthorityMode): void {
    this.authorityMode = mode;
    if (mode === 'remote') {
      this.authoritativeInputQueue.length = 0;
    }
  }

  /**
   * Install (or remove) the path that carries an input command to a remote
   * authority.
   *
   * Installing a sink releases a HELD command immediately: a command that was
   * waiting for a path should not wait for the next input to arrive. Removing
   * the sink drops the held command — the session it belonged to is ending,
   * and a command for a session that no longer exists is not worth sending
   * to the next one.
   */
  setCommandSink(sink: ((command: NetworkInputCommand) => void) | null): void {
    this.commandSink = sink;
    if (sink) {
      flushHeldInputImpl(this);
    } else {
      this.heldInput = null;
    }
  }

  /**
   * Record that all four `PlayerInitPhase` entries are marked ready.
   *
   * It no longer decides where an input command goes — see the field's
   * docblock, and `InputDelivery.ts` for the whole argument. It is a fact
   * about the local player model, and it is reported by `getDiagnostics`.
   *
   * Movement prediction (`stepLocalInput`) was never gated by it and still is
   * not.
   */
  setPlayerInitReady(ready: boolean): void {
    this.playerInitReady = ready;
  }

  isPlayerInitReady(): boolean {
    return this.playerInitReady;
  }

  /**
   * The input-delivery counters.
   *
   * `delivered`      commands that reached a remote authority through the sink
   * `localAuthority` commands consumed by the local authority simulation
   * `held`           commands waiting for a delivery path
   * `dropped`        commands dropped from the replay buffer by an overflow
   * `overflowEvents` how many times the replay buffer was over its limit
   */
  getInputDeliveryCounters(): InputDeliveryCounters {
    return { ...this.inputDeliveryCounters };
  }

  /** Wire the DOD kernel so it receives networkEntityId → handle mappings on every player registration. */
  setNetworkEntityIdRegistrar(registrar: NetworkEntityIdRegistrar | null): void {
    this.networkEntityIdRegistrar = registrar;
  }

  getNetworkEntityIdRegistrar(): NetworkEntityIdRegistrar | null {
    return this.networkEntityIdRegistrar;
  }

  setRemotePredictionMode(mode: RemotePredictionMode): void {
    this.remotePredictionMode = mode;
    this.predictionEnabled = mode === 'full';
  }

  setPredictionEnabled(enabled: boolean): void {
    this.predictionEnabled = enabled;
    this.remotePredictionMode = enabled ? 'full' : 'rotation-only';
  }

  isPredictionEnabled(): boolean {
    return this.predictionEnabled;
  }

  setReconciliationThreshold(value: number): void {
    this.reconciliationThreshold = Math.max(0, value);
  }

  getReconciliationThreshold(): number {
    return this.reconciliationThreshold;
  }

  setSoftReconciliationThreshold(value: number): void {
    this.softReconciliationThreshold = Math.max(this.reconciliationThreshold, value);
  }

  getSoftReconciliationThreshold(): number {
    return this.softReconciliationThreshold;
  }

  getBufferedInputCount(): number {
    return [...this.pendingInputs.values()].reduce((total, queue) => total + queue.length, 0);
  }

  setCollisionResolver(resolver: ((context: MovementCollisionContext) => Vector3) | null): void {
    this.collisionResolver = resolver;
  }

  registerPlayer(binding: NetworkSyncBinding, options: { local?: boolean } = {}): void {
    registerPlayerImpl(this, binding, options);
  }

  bindLocalPlayer(playerId: string, entity: Entity, options: Omit<NetworkSyncBinding, 'playerId' | 'entity'> = {}): void {
    bindLocalPlayerImpl(this, playerId, entity, options);
  }

  /**
   * Bind a remote player to the replication layer.
   *
   * Remote players previously had no binding, so every remote snapshot was
   * dropped by `ReplicationSystem.applySnapshot` (it returns `false` when
   * `bindings.get(entityId)` is undefined) and the authoritative stat fields
   * had no destination. The player's visible transform continues to come from
   * `PlayerModelSystem`'s interpolation; this only gives the replication layer
   * a target to write the server's state into.
   */
  bindRemotePlayer(playerId: string, entity: Entity, options: NetworkSyncRemoteBindOptions = {}): void {
    bindRemotePlayerImpl(this, playerId, entity, options);
  }

  unbindRemotePlayer(playerId: string): void {
    unbindRemotePlayerImpl(this, playerId);
  }

  /**
   * Install the factory that mints a local player's `replicatedInstance`.
   *
   * Optional: with no factory installed, `bindLocalPlayer` behaves exactly as
   * it did before this existed (no `instance`, no `applyReplicatedState`), which
   * is what keeps non-multiplayer modes free of a new required dependency.
   */
  setReplicatedStateFactory(factory: ((playerId: string) => object) | null): void {
    this.replicatedStateFactory = factory;
  }

  public resolveReplicatedInstance(playerId: string): object | undefined {
    if (!this.replicatedStateFactory) return undefined;
    try {
      return this.replicatedStateFactory(playerId);
    } catch (error) {
      // A throwing factory must not take the local bind down with it. Without
      // an instance the player still moves, still reconciles, still renders —
      // they just do not receive the server's stat mirror. A hard failure here
      // would turn a cosmetic loss into an unplayable session.
      console.error('[NetworkSyncSystem] replicatedStateFactory threw; continuing without a stat mirror', {
        playerId,
        error,
      });
      return undefined;
    }
  }

  /** The `replicatedInstance` currently bound to a player, if any. */
  getReplicatedInstance(playerId: string): object | undefined {
    return this.bindings.get(playerId)?.replicatedInstance;
  }

  setAbilityValidator(validator: (request: NetworkAbilityRequest) => boolean | string): void {
    setAbilityValidatorImpl(this, validator);
  }

  queueLocalInput(input: Record<string, unknown>): NetworkInputCommand | null {
    return queueLocalInputImpl(this, input);
  }

  stepLocalInput(input: Record<string, unknown>, dt: number): void {
    stepLocalInputImpl(this, input, dt);
  }

  setLiveLocalInput(input: Record<string, unknown>): void {
    setLiveLocalInputImpl(this, input);
  }

  clearLiveLocalInput(): void {
    clearLiveLocalInputImpl(this);
  }

  requestAbilityActivation(abilityId: string, payload?: Record<string, unknown>): boolean {
    return requestAbilityActivationImpl(this, abilityId, payload);
  }

  requestHitscanValidation(request: Omit<NetworkHitValidationRequest, 'shooterId' | 'timestamp'>): boolean {
    return requestHitscanValidationImpl(this, request);
  }

  forceLocalState(
    position: Vector3,
    rotation: Vector3,
    velocity?: Vector3,
    options: { clearPendingInputs?: boolean } = {},
  ): void {
    forceLocalStateImpl(this, position, rotation, velocity, options);
  }

  clearPendingInputs(playerId?: string): void {
    clearPendingInputsImpl(this, playerId);
  }

  // ─ AWAIT-READY HANDSHAKE HELPERS ─
  
  /** Check if entity snapshot contains required data for successful binding */
  private isSnapshotDataComplete(entitySnapshot: NetworkReplicatedEntityState): boolean {
    return isSnapshotDataCompleteImpl(this, entitySnapshot);
  }

  private queuePendingAuthorityBinding(playerId: string, networkEntityId: string): void {
    queuePendingAuthorityBindingImpl(this, playerId, networkEntityId);
  }

  private processPendingAuthorityBindings(snapshot: NetworkSnapshot): void {
    processPendingAuthorityBindingsImpl(this, snapshot);
  }

  resetRuntimeState(): void {
    resetRuntimeState(this);
  }

  setStatusMovementModifier(playerId: string, modifier: StatusMovementModifier | null): void {
    setStatusMovementModifierImpl(this, playerId, modifier);
  }

  setDerivedStatusMovementModifier(playerId: string, modifier: StatusMovementModifier | null): void {
    setDerivedStatusMovementModifierImpl(this, playerId, modifier);
  }

  setDebugStatusMovementModifier(playerId: string, modifier: StatusMovementModifier | null): void {
    setDebugStatusMovementModifierImpl(this, playerId, modifier);
  }

  setMovementFeelDebugConfig(playerId: string, config: MovementFeelDebugConfig | null): void {
    setMovementFeelDebugConfigImpl(this, playerId, config);
  }

  getMovementTuningDebugState(playerId?: string): MovementTuningDebugState {
    return getMovementTuningDebugStateImpl(this, playerId);
  }

  getMovementAuthorityDebugState(playerId?: string): MovementAuthorityDebugState {
    return getMovementAuthorityDebugStateImpl(this, playerId);
  }

  getAllMovementAuthorityDebugStates(): MovementAuthorityDebugState[] {
    return getAllMovementAuthorityDebugStatesImpl(this);
  }

  queueMovementIntent(playerId: string, intent: NetworkMovementIntent): void {
    const normalized = this.normalizePlanarIntentDirection(intent.direction);
    const queuedIntent = {
      horizontalImpulse: Math.max(0, intent.horizontalImpulse),
      direction: normalized,
      jump: intent.jump === true,
      crouch: intent.crouch === true,
      verticalImpulse: typeof intent.verticalImpulse === 'number' ? intent.verticalImpulse : undefined,
    };
    this.pendingMovementIntent.set(playerId, queuedIntent);
    this.movementDebugState.lastMovementIntent = queuedIntent;
    this.movementDebugState.lastMovementIntentSource = 'queueMovementIntent';
    this.movementDebugState.lastInputSource = 'movement_intent';
    this.movementDebugState.timestamp = Engine.time.now();
  }

  update(dt: number): void {
    updateNetworkSyncSystem(this, dt);
  }

  applyAuthoritativeSnapshot(snapshot: NetworkSnapshot): void {
    applyAuthoritativeSnapshotImpl(this, snapshot);
  }

  private enforceLocalIdentityRebind(source: string, tick: number): void {
    enforceLocalIdentityRebindImpl(this, source, tick);
  }

  hasConfirmedNetworkHandle(playerId: string): boolean {
    return hasConfirmedNetworkHandleImpl(this, playerId);
  }

  public tryRegisterNetworkEntityMapping(playerId: string, networkEntityId: string): boolean {
    return tryRegisterNetworkEntityMapping(this, playerId, networkEntityId);
  }

  private flushPendingNetworkMappings(): void {
    flushPendingNetworkMappings(this);
  }

  getVelocity(playerId: string): Vector3 {
    return getVelocityImpl(this, playerId);
  }

  getLocalPlayerTransform(): { position: Vector3; rotation: Vector3; velocity: Vector3 } | null {
    return getLocalPlayerTransformImpl(this);
  }

  syncTransform(reason = 'manual_sync'): { position: Vector3; rotation: Vector3; velocity: Vector3 } | null {
    const transform = this.getLocalPlayerTransform();
    if (!transform) {
      return null;
    }

    this.forceLocalState(transform.position, transform.rotation, transform.velocity, {
      clearPendingInputs: false,
    });

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('network:sync-transform', {
        detail: {
          playerId: this.localPlayerId,
          reason,
          timestamp: Engine.time.now(),
          transform,
        },
      }));
    }

    return transform;
  }

  reconcile(reason = 'manual_reconcile'): { position: Vector3; rotation: Vector3; velocity: Vector3 } | null {
    return this.syncTransform(reason);
  }

  getLocalResolvedMovementState(): { isCrouching: boolean; isAirborne: boolean; groundHeight: number; velocity: Vector3 } | null {
    return getLocalResolvedMovementStateImpl(this);
  }

  getLocalBindingStatus(): {
    playerId: string | null;
    entityId: string | null;
    networkEntityId: string | null;
    isBound: boolean;
  } {
    return getLocalBindingStatusImpl(this);
  }

  getMovementDebugState(): MovementDebugState {
    const binding = this.localPlayerId ? this.bindings.get(this.localPlayerId) : undefined;
    return {
      ...this.movementDebugState,
      localPlayerId: this.localPlayerId,
      localEntityId: binding?.entity.id ?? null,
      localNetworkEntityId: this.localPlayerId ? (this.networkEntityIdsByPlayer.get(this.localPlayerId) ?? this.localPlayerId) : null,
      bindingIsBound: !!(this.localPlayerId && binding),
      tick: this.tick,
      timestamp: Engine.time.now(),
    };
  }

  getLastAppliedSnapshotTick(): number | null {
    return this.lastAppliedSnapshotTick;
  }

  getLastLocalSnapshotTick(): number | null {
    return this.lastLocalSnapshotTick;
  }

  /** Server-to-client clock offset in ms (server ahead is positive). */
  getServerClockOffsetMs(): number {
    return this.serverClockOffsetMs;
  }

  /** Client-local time adjusted by the server clock offset: a shared "global" time. */
  getSynchronizedTimeMs(): number {
    return Engine.time.now() + this.serverClockOffsetMs;
  }

  /** Call from the snapshot-apply path when a server timestamp arrives. */
  updateServerClockOffset(serverTimestamp: number): void {
    this.serverClockOffsetMs = serverTimestamp - Engine.time.now();
  }

  dropNetworkEntityCache(networkEntityId: string, reason = 'unspecified'): void {
    dropNetworkEntityCacheImpl(this, networkEntityId, reason);
  }

  getDiagnostics(): Record<string, unknown> {
    return getDiagnosticsImpl(this);
  }

  public ensureLocalPlayerBinding(): string | null {
    return ensureLocalPlayerBinding(this);
  }

  flushHeldInput(): void {
    flushHeldInputImpl(this);
  }

  findHistoryFrame(timestamp: number): { timestamp: number; tick?: number; entities: Map<string, unknown> } | undefined {
    return findHistoryFrameImpl(this, timestamp);
  }

  private processAuthoritativeInputs(): void {
    processAuthoritativeInputsImpl(this);
  }

  private applyLiveLocalInput(dt: number): void {
    applyLiveLocalInputImpl(this, dt);
  }

  private applyAuthoritativeMovementState(
    runtime: MovementRuntimeState,
    authoritative: NetworkReplicatedEntityState,
    currentPosition: Vector3,
  ): void {
    applyAuthoritativeMovementStateImpl(runtime, authoritative, currentPosition);
  }

  private broadcastSnapshot(): void {
    broadcastSnapshotImpl(this);
  }

  /**
   * Snapshot sequence ack resolver.
   * Priority:
   * 1) `lastProcessedInput` (explicit sequence ack)
   * 2) `ackInputSeq` (legacy sequence ack)
   * 3) undefined
   */
  private resolveLastProcessedInputSequence(snapshot: NetworkSnapshot): number | undefined {
    return resolveLastProcessedInputSequence(snapshot);
  }

  private resolveLastProcessedInputTick(snapshot: NetworkSnapshot): number | undefined {
    return resolveLastProcessedInputTick(snapshot);
  }

  /**
   * In-place prune of acknowledged inputs from pending history.
   * Keeps command objects and array storage stable for replay loops.
   */
  private pruneAcknowledgedInputs(
    playerId: string,
    lastProcessedSequence: number | undefined,
    lastProcessedTick: number | undefined,
  ): NetworkInputCommand[] {
    return pruneAcknowledgedInputs(this, playerId, lastProcessedSequence, lastProcessedTick);
  }

  private captureHistoryFrame(): void {
    captureHistoryFrameImpl(this);
  }

  private validateHitscan(request: NetworkHitValidationRequest): void {
    validateHitscanImpl(this, request);
  }

  private validateAbilityRequest(request: NetworkAbilityRequest): void {
    validateAbilityRequestImpl(this, request);
  }

  private handleAbilityValidation(validation: NetworkAbilityValidation): void {
    handleAbilityValidationImpl(this, validation);
  }

  private applyInput(binding: NetworkSyncBinding, input: Record<string, unknown>, dt: number): void {
    applyInput({
      binding,
      input,
      dt,
      currentTick: this.tick,
      movementState: this.movementState,
      collisionResolver: this.collisionResolver,
      movementFeelDebugConfigs: this.movementFeelDebugConfigs,
      resolvedMovementTuningScratch: this.resolvedMovementTuningScratch,
      pendingMovementIntent: this.pendingMovementIntent,
      resolveStatusMovementModifier: (playerId) => resolveStatusMovementModifier(
        playerId,
        this.statusMovementModifiers,
        this.derivedStatusMovementModifiers,
        this.debugStatusMovementModifiers,
      ),
      localPlayerId: this.localPlayerId,
      spatialPartition: this.spatialPartition,
    });
  }

  private applyRotation(binding: NetworkSyncBinding, input: Record<string, unknown>): void {
    applyRotation({
      binding,
      input,
      movementState: this.movementState,
      currentTick: this.tick,
    });
  }

  private parseStatusMovementModifier(raw: unknown): StatusMovementModifier | null {
    return parseStatusMovementModifier(raw);
  }

  public resolveStatusMovementModifier(playerId: string): ResolvedStatusMovementModifier {
    return resolveStatusMovementModifier(
      playerId,
      this.statusMovementModifiers,
      this.derivedStatusMovementModifiers,
      this.debugStatusMovementModifiers,
    );
  }

  private toStatusMovementModifier(resolved: ResolvedStatusMovementModifier): StatusMovementModifier | null {
    return toStatusMovementModifier(resolved);
  }

  private normalizePlanarIntentDirection(direction: Vector3): Vector3 {
    return normalizePlanarIntentDirection(direction);
  }

  public createMovementRuntimeState(): MovementRuntimeState {
    return createMovementRuntimeState(this.tick);
  }

  private buildBaseMovementTuning(binding: NetworkSyncBinding | undefined): MovementTuningConfig {
    return buildBaseMovementTuning(binding);
  }

  private resolveMovementTuning(binding: NetworkSyncBinding | undefined): ResolvedMovementTuningConfig {
    return resolveMovementTuning(binding, this.movementFeelDebugConfigs, this.resolvedMovementTuningScratch);
  }

  // ─ POSITION ERROR DECAY: Gradual visual correction ─
  // Apply position error blending each frame to prevent snap-back jerk
  // Error decays over 100ms window instead of snapping immediately
  private applyPositionErrorDecay(dt: number): void {
    applyPositionErrorDecayImpl(this, dt);
  }

  /**
   * Tear down all tracked gameBus subscriptions (v0.1.4 Issue #1 fix).
   * Safe to call multiple times.
   */
  dispose(): void {
    disposeNetworkSyncSystem(this);
    this.bindings.clear();
    this.networkEntityIdsByPlayer.clear();
    this.pendingInputs.clear();
    this.liveInputs.clear();
    this.authoritativeInputQueue.length = 0;
    this.historyBuffer.length = 0;
    this.lastProcessedInputSeq.clear();
    this.movementState.clear();
    this.pendingMovementIntent.clear();
    this.statusMovementModifiers.clear();
    this.derivedStatusMovementModifiers.clear();
    this.debugStatusMovementModifiers.clear();
  }
}
