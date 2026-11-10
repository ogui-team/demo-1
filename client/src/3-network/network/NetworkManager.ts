/**
 * Network Manager
 * Minimal multiplayer synchronization system
 * Handles player state sync, interpolation, and remote player management
 */

import { Entity } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type {
  INetworkTransport,
  NetworkAbilityRequest,
  NetworkAbilityValidation,
  NetworkHitValidationRequest,
  NetworkHitValidationResult,
  NetworkInputCommand,
  NetworkReplicatedEntityState,
  NetworkSnapshot,
  PlayerNetworkState,
} from './NetworkRuntimeContracts';

interface NetworkEntityManagerAdapter {
  createEntity(entityType: string, config: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } }): Entity;
  getEntities(): Entity[];
  destroyEntity(entity: Entity | string): void;
}

/**
 * The tick rate the client assumes when the server does not say.
 *
 * 60 Hz is the historical server rate, so a server that does not advertise
 * one keeps the client's behaviour unchanged. It is a FALLBACK, not a
 * preference: the authoritative value is the one in the handshake's
 * `simulation` block, and reading it is what lets the server drop to 20 Hz
 * without the client having to be rebuilt.
 */
export const DEFAULT_SERVER_TICK_RATE_HZ = 60;

/**
 * The bounds a handshake's tick rate must fall inside to be believed.
 *
 * A rate of 0 would make every derived interval infinite; a rate of 10_000
 * would make the client spin. Both are rejected rather than clamped, because
 * a clamped value is a value the client invented and the server never sent —
 * the "one owner" rule, applied to a number.
 */
export const MIN_SERVER_TICK_RATE_HZ = 1;
export const MAX_SERVER_TICK_RATE_HZ = 240;

/**
 * The remote-player interpolation time constant, in seconds.
 *
 * 125 ms — the same filter the real renderer uses
 * (`PlayerModelSystem.INTERP_SPEED = 8`, i.e. 1/8 s). It is a smoothing time
 * constant and NOT a function of the server's tick rate; see
 * `NetworkManager.maxInterpolationDelay` for the measurements that chose
 * it and why a tick-derived window is wrong.
 */
export const REMOTE_INTERPOLATION_TIME_CONSTANT_SECONDS = 0.125;

/**
 * The part of the server's handshake this client understands.
 *
 * Every field is OPTIONAL. The server owns these numbers (task B1 puts them
 * in the shared contract); the client only READS them, and a field that is
 * absent leaves the client on its documented default. That is what lets the
 * server-side and client-side branches be developed independently: a client
 * built before the block existed, and a server built after, still work.
 */
export interface SimulationProfile {
  /** The server's simulation tick rate, in Hz. */
  tickRateHz?: number;
  /** The server's cap on replicated pack actors. */
  maxPackActors?: number;
  /** The server's relevance radius, in metres. */
  relevanceRadiusM?: number;
  /** The server's snapshot schema version. */
  snapshotSchemaVersion?: number;
  /**
   * World seed for procedural terrain generation. Mixed into every terrain
   * noise call via `hash2`, so identical seeds produce identical terrain on
   * every machine. Zero means "no seed" (legacy deterministic behaviour).
   */
  worldSeed?: number;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Read the server's simulation profile out of a handshake envelope.
 *
 * PURE, and total: it answers for every input, including the ones that are
 * not a handshake at all. Nothing here throws, and nothing here invents a
 * value — a field that is absent comes back absent, and the caller decides
 * what to do about it.
 *
 * WHERE THE NUMBERS COME FROM
 * ---------------------------
 * The server's handshake is the `protocol` envelope, and the simulation
 * profile is the `simulation` block inside it:
 *
 *   protocol = {
 *     collisionAuthority: { version, checksum, colliderChecksum },
 *     snapshotSchemaVersion: number,
 *     simulation: { tickRateHz, maxPackActors, relevanceRadiusM, snapshotSchemaVersion },
 *   }
 *
 * `protocol.simulation.tickRateHz` is the documented path and it wins.
 * `protocol.tickRateHz` — the same number, flat — is accepted as an alias,
 * because the two sides of this feature are on separate branches and a
 * client that only understood one spelling would silently fall back to 60 Hz
 * against a 20 Hz server, which looks exactly like "the tick rate change did
 * not work". The precedence is fixed and stated here so there is no
 * ambiguity about which number was read.
 *
 * WHY IT IS DEFENSIVE
 * -------------------
 * The envelope arrives as `JSON.parse` output, so every field is
 * `unknown`: it can be missing, null, a string, a number, or an object of
 * the wrong shape. `readSimulationProfile` narrows each field on its own
 * terms, and a field that fails its narrowing is simply not reported. A
 * garbage tick rate must not become the client's tick rate.
 */
export function readSimulationProfile(protocol: Record<string, unknown> | undefined): SimulationProfile {
  const profile: SimulationProfile = {};
  if (!protocol || typeof protocol !== 'object' || Array.isArray(protocol)) {
    return profile;
  }

  const simulation = protocol['simulation'];
  if (simulation && typeof simulation === 'object' && !Array.isArray(simulation)) {
    const block = simulation as Record<string, unknown>;
    const tickRate = readFiniteNumber(block['tickRateHz']);
    if (tickRate !== undefined && tickRate >= MIN_SERVER_TICK_RATE_HZ && tickRate <= MAX_SERVER_TICK_RATE_HZ) {
      profile.tickRateHz = tickRate;
    }
    const maxPackActors = readFiniteNumber(block['maxPackActors']);
    if (maxPackActors !== undefined && maxPackActors > 0) {
      profile.maxPackActors = maxPackActors;
    }
    const relevanceRadiusM = readFiniteNumber(block['relevanceRadiusM']);
    if (relevanceRadiusM !== undefined && relevanceRadiusM > 0) {
      profile.relevanceRadiusM = relevanceRadiusM;
    }
    const schemaVersion = readFiniteNumber(block['snapshotSchemaVersion']);
    if (schemaVersion !== undefined) {
      profile.snapshotSchemaVersion = schemaVersion;
    }
    const worldSeed = readFiniteNumber(block['worldSeed']);
    if (worldSeed !== undefined) {
      profile.worldSeed = worldSeed;
    }
  }

  // The flat alias. Only consulted when the block did not supply a rate.
  if (profile.tickRateHz === undefined) {
    const flat = readFiniteNumber(protocol['tickRateHz']);
    if (flat !== undefined && flat >= MIN_SERVER_TICK_RATE_HZ && flat <= MAX_SERVER_TICK_RATE_HZ) {
      profile.tickRateHz = flat;
    }
  }

  return profile;
}

/**
 * Remote player interpolation data
 */
interface RemotePlayerData {
  playerId: string; // Track the player ID for reference
  entity?: Entity | null; // Optional: PlayerModelSystem handles entity creation from authoritative snapshots
  currentState: PlayerNetworkState;
  previousState: PlayerNetworkState;
  interpolationFactor: number;
  /**
   * The position this manager last INTERPOLATED, in world units.
   *
   * This is the field that makes the interpolation correct, and it is new.
   * The old pair (`previousState`/`currentState`) was slid on every packet:
   * `previousState` became the previous `currentState` and the factor reset
   * to 0, so the rendered position jumped BACK to the previous packet's
   * position on every arrival and then ramped forward again. At 60 Hz the
   * jump was small; at 20 Hz it was three times as large, and it was a
   * jump, not motion.
   *
   * The rendered position is the right base for the new ramp: the position
   * the player is AT is where the next ramp starts from, so the ramp is
   * continuous (C0) instead of discontinuous.
   */
  renderedPosition?: { x: number; y: number; z: number };
  renderedRotation?: { x: number; y: number; z: number };
}

/**
 * NetworkManager - Handles multiplayer state synchronization
 */
export class NetworkManager {
  private entityManager: NetworkEntityManagerAdapter;
  private networkTransport: INetworkTransport;
  private localPlayerId: string;
  private remotePlayersMap: Map<string, RemotePlayerData> = new Map();
  /**
   * The server's simulation tick rate, in Hz.
   *
   * Read from the handshake's `simulation` block (see `readSimulationProfile`)
   * and NEVER assumed. It is 60 only because that is the documented default
   * for a server that does not advertise one.
   */
  private serverTickRateHz: number = DEFAULT_SERVER_TICK_RATE_HZ;
  /**
   * How often the local player's state is sent, in seconds.
   *
   * DERIVED from the server's tick rate, not fixed. The old value was the
   * literal `1 / 60` with the comment "Fixed to 60Hz to match server kernel
   * tick" — which is the assumption this task exists to remove. A client
   * that sends at 60 Hz to a 20 Hz server spends three times the bandwidth
   * on state the server has already superseded.
   */
  private stateUpdateInterval: number = 1 / DEFAULT_SERVER_TICK_RATE_HZ;
  private stateSendAccumulator: number = 0;
  /**
   * The interpolation time constant, in seconds.
   *
   * A TIME CONSTANT, NOT A TICK COUNT — and that distinction is the whole
   * fix. The window used to be a tick-derived interval (or, before that, a
   * fixed 200 ms) and the interpolation was measured against a link with
   * 150 ms of latency and ±15 ms of jitter:
   *
   *   window        60 Hz server          20 Hz server
   *   1 tick        p95 6.000 (frozen)    p95 6.000 (frozen)
   *   2 ticks       p95 3.000             p95 0.954
   *   3 ticks       p95 1.962             p95 0.586
   *   4 ticks       p95 1.409             p95 0.422
   *   125 ms        p95 0.691             p95 0.723
   *   200 ms        p95 0.421             p95 0.422
   *
   * (p95 of the per-frame speed error, m/s; the metric and the window are
   * in `test/network/RemotePlayerSmoothness.test.ts`.)
   *
   * A tick-derived window is wrong twice over: it is a DIFFERENT absolute
   * time at every server rate, so the smoothness changed with the server's
   * tick rate — which is precisely the thing the tick-rate change was
   * supposed to leave alone — and at one tick per window the ramp finishes
   * in a single frame, so the rendered position becomes a staircase of the
   * packet positions and the player FREEZES whenever the link's jitter
   * bunches two packets into one frame.
   *
   * 125 ms is the time constant of the class that actually renders remote
   * players (`PlayerModelSystem`'s `INTERP_SPEED = 8`, i.e. 1/8 s), so the
   * two interpolators behave the same and the number is not a magic value:
   * it is the same filter the real renderer uses.
   */
  private maxInterpolationDelay: number = REMOTE_INTERPOLATION_TIME_CONSTANT_SECONDS;
  private enableLogging: boolean = false;
  private inputSequence: number = 0;
  private inputCallbacks: Array<(command: NetworkInputCommand) => void> = [];
  private snapshotCallbacks: Array<(snapshot: NetworkSnapshot) => void> = [];
  private hitRequestCallbacks: Array<(request: NetworkHitValidationRequest) => void> = [];
  private hitResultCallbacks: Array<(result: NetworkHitValidationResult) => void> = [];
  private abilityRequestCallbacks: Array<(request: NetworkAbilityRequest) => void> = [];
  private abilityValidationCallbacks: Array<(validation: NetworkAbilityValidation) => void> = [];
  private systemContext: SystemContext | null = null;

  constructor(
    entityManager: NetworkEntityManagerAdapter,
    networkTransport: INetworkTransport,
    localPlayerId: string,
    enableLogging: boolean = false
  ) {
    this.entityManager = entityManager;
    this.networkTransport = networkTransport;
    this.localPlayerId = localPlayerId;
    this.enableLogging = enableLogging;

    // Setup network listener
    this.networkTransport.onStateReceived((state) => {
      this.handleRemoteStateReceived(state);
    });
    this.networkTransport.onInputReceived?.((command) => {
      this.inputCallbacks.forEach((callback) => callback(command));
    });
    this.networkTransport.onSnapshotReceived?.((snapshot) => {
      this.snapshotCallbacks.forEach((callback) => callback(snapshot));
    });
    this.networkTransport.onHitValidationRequestReceived?.((request) => {
      this.hitRequestCallbacks.forEach((callback) => callback(request));
    });
    this.networkTransport.onHitValidationResultReceived?.((result) => {
      this.hitResultCallbacks.forEach((callback) => callback(result));
    });
    this.networkTransport.onAbilityRequestReceived?.((request) => {
      this.abilityRequestCallbacks.forEach((callback) => callback(request));
    });
    this.networkTransport.onAbilityValidationReceived?.((validation) => {
      this.abilityValidationCallbacks.forEach((callback) => callback(validation));
    });

    if (this.enableLogging) {
      console.log(`[NetworkManager] Initialized with player: ${localPlayerId}`);
    }
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (ctx.entityManager) {
      this.entityManager = ctx.entityManager as NetworkEntityManagerAdapter;
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: this.getDiagnostics(),
    };
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      localPlayerId: this.localPlayerId,
      remotePlayerCount: this.remotePlayersMap.size,
      inputSequence: this.inputSequence,
      inputCallbackCount: this.inputCallbacks.length,
      snapshotCallbackCount: this.snapshotCallbacks.length,
      predictionDelaySeconds: this.maxInterpolationDelay,
      serverTickRateHz: this.serverTickRateHz,
      stateUpdateIntervalSeconds: this.stateUpdateInterval,
      hasSystemContext: this.systemContext !== null,
    };
  }

  /**
   * The server's simulation tick rate, in Hz.
   *
   * 60 until a handshake says otherwise.
   */
  getServerTickRateHz(): number {
    return this.serverTickRateHz;
  }

  /**
   * Adopt the server's simulation profile from a handshake envelope.
   *
   * The `protocol` argument is the server's handshake envelope — the same
   * object `MultiplayerClient._validateServerProtocol` reads — and the
   * `simulation` block inside it is the server's.
   *
   * FALLING BACK IS A REPORTED DECISION, NOT A SILENT ONE. A handshake
   * without a `simulation` block leaves the client on
   * `DEFAULT_SERVER_TICK_RATE_HZ`, and that is logged: a client quietly
   * assuming 60 against a 20 Hz server is indistinguishable from "the tick
   * rate change did not work", which is exactly the failure this read
   * exists to prevent.
   *
   * Returns the profile that was read, so a caller can log or assert on it.
   */
  applyServerHandshake(protocol: Record<string, unknown> | undefined): SimulationProfile {
    const profile = readSimulationProfile(protocol);
    if (profile.tickRateHz !== undefined) {
      this.setServerTickRateHz(profile.tickRateHz);
      if (this.enableLogging) {
        console.log(`[NetworkManager] Server tick rate from handshake: ${profile.tickRateHz} Hz`);
      }
    } else {
      console.info(
        '[NetworkManager] Handshake carried no simulation.tickRateHz; keeping the default server tick rate',
        { tickRateHz: this.serverTickRateHz },
      );
    }
    return profile;
  }

  /**
   * Set the server's tick rate and re-derive everything that depends on it.
   *
   * A value that is not a finite number in range is IGNORED, not clamped:
   * a clamped value is a number the client invented.
   */
  setServerTickRateHz(tickRateHz: number): void {
    if (
      !Number.isFinite(tickRateHz)
      || tickRateHz < MIN_SERVER_TICK_RATE_HZ
      || tickRateHz > MAX_SERVER_TICK_RATE_HZ
    ) {
      console.warn('[NetworkManager] Ignoring an out-of-range server tick rate', { tickRateHz });
      return;
    }
    this.serverTickRateHz = tickRateHz;
    this.stateUpdateInterval = 1 / tickRateHz;
    // The interpolation window is NOT re-derived here: it is a client-side
    // smoothing time constant, and re-deriving it from the server's tick
    // rate is what made the smoothness depend on the server's rate. See
    // `maxInterpolationDelay`.
  }

  /**
   * Update network state (called every frame)
   */
  update(deltaTime: number): void {
    // Send local player state at regular intervals
    this.stateSendAccumulator += deltaTime;
    if (this.stateSendAccumulator >= this.stateUpdateInterval) {
      this.sendLocalPlayerState();
      // SUBTRACT, do not zero. Zeroing throws away the remainder, so the send
      // phase drifts against the frame clock forever — a send rate that is
      // nominally the right one but never lands on it.
      this.stateSendAccumulator -= this.stateUpdateInterval;
    }

    // Update remote player interpolation
    this.updateRemotePlayersInterpolation(deltaTime);
  }

  nextInputSequence(): number {
    this.inputSequence += 1;
    return this.inputSequence;
  }

  sendInputCommand(command: NetworkInputCommand): void {
    this.networkTransport.sendInput?.(command);
  }

  onInputCommand(callback: (command: NetworkInputCommand) => void): () => void {
    this.inputCallbacks.push(callback);
    return () => {
      this.inputCallbacks = this.inputCallbacks.filter((current) => current !== callback);
    };
  }

  sendSnapshot(snapshot: NetworkSnapshot): void {
    this.networkTransport.sendSnapshot?.(snapshot);
  }

  onSnapshot(callback: (snapshot: NetworkSnapshot) => void): () => void {
    this.snapshotCallbacks.push(callback);
    return () => {
      this.snapshotCallbacks = this.snapshotCallbacks.filter((current) => current !== callback);
    };
  }

  sendHitValidationRequest(request: NetworkHitValidationRequest): void {
    this.networkTransport.sendHitValidationRequest?.(request);
  }

  onHitValidationRequest(callback: (request: NetworkHitValidationRequest) => void): () => void {
    this.hitRequestCallbacks.push(callback);
    return () => {
      this.hitRequestCallbacks = this.hitRequestCallbacks.filter((current) => current !== callback);
    };
  }

  sendHitValidationResult(result: NetworkHitValidationResult): void {
    this.networkTransport.sendHitValidationResult?.(result);
  }

  onHitValidationResult(callback: (result: NetworkHitValidationResult) => void): () => void {
    this.hitResultCallbacks.push(callback);
    return () => {
      this.hitResultCallbacks = this.hitResultCallbacks.filter((current) => current !== callback);
    };
  }

  sendAbilityRequest(request: NetworkAbilityRequest): void {
    this.networkTransport.sendAbilityRequest?.(request);
  }

  onAbilityRequest(callback: (request: NetworkAbilityRequest) => void): () => void {
    this.abilityRequestCallbacks.push(callback);
    return () => {
      this.abilityRequestCallbacks = this.abilityRequestCallbacks.filter((current) => current !== callback);
    };
  }

  sendAbilityValidation(validation: NetworkAbilityValidation): void {
    this.networkTransport.sendAbilityValidation?.(validation);
  }

  onAbilityValidation(callback: (validation: NetworkAbilityValidation) => void): () => void {
    this.abilityValidationCallbacks.push(callback);
    return () => {
      this.abilityValidationCallbacks = this.abilityValidationCallbacks.filter((current) => current !== callback);
    };
  }

  /**
   * Send local player state to network
   */
  private sendLocalPlayerState(): void {
    // Find local player entity
    const localPlayerEntity = this.findLocalPlayerEntity();
    if (!localPlayerEntity) {
      return;
    }

    const transform = localPlayerEntity.getTransform();
    const state: PlayerNetworkState = {
      playerId: this.localPlayerId,
      position: { ...transform.position },
      rotation: { ...transform.rotation },
      timestamp: Engine.time.now(),
    };

    this.networkTransport.sendState(state);

    if (this.enableLogging) {
      console.log(`[NetworkManager] Sent state for player ${this.localPlayerId}`);
    }
  }

  /**
   * Handle incoming remote player state
   */
  private handleRemoteStateReceived(state: PlayerNetworkState): void {
    // Ignore our own state broadcasts
    if (state.playerId === this.localPlayerId) {
      return;
    }

    // Check if remote player entity exists
    let remotePlayerData = this.remotePlayersMap.get(state.playerId);

    if (!remotePlayerData) {
      // DISABLED: Entity spawning moved to PlayerModelSystem which handles authoritative snapshots
      // This prevents duplicate entity creation from two independent spawn sources
      // createRemotePlayer(state.playerId);
      
      // Instead, create tracking data entry (PlayerModelSystem will handle actual entity creation)
      remotePlayerData = {
        playerId: state.playerId,
        entity: undefined,
        previousState: state,
        currentState: state,
        interpolationFactor: 0,
      };
      this.remotePlayersMap.set(state.playerId, remotePlayerData);
    }

    if (remotePlayerData) {
      // Update interpolation data.
      //
      // The base of the next ramp is WHERE THE PLAYER IS, not where the last
      // packet said it was. The old code slid the pair (`previousState` became
      // the old `currentState`) and reset the factor to 0, so the rendered
      // position jumped to the last packet's position on EVERY arrival and
      // then ramped forward again — a discontinuity, and one that grew as the
      // server's tick rate fell, because a slower server means bigger steps
      // between packets. At 20 Hz the jump was three times the 60 Hz jump.
      //
      // `renderedPosition` is the last interpolated position, so the new ramp
      // starts from exactly where the player already is and the rendered
      // position is continuous (C0) across a packet arrival.
      const basePosition = remotePlayerData.renderedPosition ?? remotePlayerData.currentState.position;
      const baseRotation = remotePlayerData.renderedRotation ?? remotePlayerData.currentState.rotation;
      remotePlayerData.previousState = {
        ...remotePlayerData.currentState,
        position: { ...basePosition },
        rotation: { ...baseRotation },
      };
      remotePlayerData.currentState = state;
      remotePlayerData.interpolationFactor = 0; // Start interpolation from 0

      if (this.enableLogging) {
        console.log(`[NetworkManager] Received state from player ${state.playerId}`);
      }
    }
  }

  /**
   * Create a remote player entity
   */
  private createRemotePlayer(playerId: string): void {
    // Get default position
    const defaultPosition = {
      x: Engine.random.next() * 10 - 5,
      y: 0,
      z: Engine.random.next() * 10 - 5,
    };

    // Create entity
    const entity = this.entityManager.createEntity('RemotePlayer', {
      position: defaultPosition,
      rotation: { x: 0, y: 0, z: 0 },
    });

    // Add render component
    entity.addComponent({
      name: 'render',
      data: {
        meshType: 'capsule',
        color: 0x00ff00, // Green for remote players
        geometry: { radius: 0.4, height: 1.0, radialSegments: 8 },
      },
    });

    // Store in remote players map
    this.remotePlayersMap.set(playerId, {
      playerId,
      entity,
      currentState: {
        playerId,
        position: defaultPosition,
        rotation: { x: 0, y: 0, z: 0 },
        timestamp: Engine.time.now(),
      },
      previousState: {
        playerId,
        position: defaultPosition,
        rotation: { x: 0, y: 0, z: 0 },
        timestamp: Engine.time.now(),
      },
      interpolationFactor: 0,
    });

    if (this.enableLogging) {
      console.log(`[NetworkManager] Created remote player: ${playerId}`);
    }
    gameBus.emit('networkLifecycle', {
      source: 'NetworkManager',
      state: 'remote_player_created',
      detail: playerId,
      playerId,
    });
  }

  /**
   * Update remote player positions with interpolation
   */
  private updateRemotePlayersInterpolation(deltaTime: number): void {
    for (const [playerId, remoteData] of this.remotePlayersMap.entries()) {
      if (!remoteData) continue;

      // Increase interpolation factor
      remoteData.interpolationFactor += deltaTime / this.maxInterpolationDelay;

      // Clamp to [0, 1]
      if (remoteData.interpolationFactor > 1.0) {
        remoteData.interpolationFactor = 1.0;
      }

      const t = remoteData.interpolationFactor;
      const prev = remoteData.previousState;
      const curr = remoteData.currentState;

      // Interpolate position
      const position = {
        x: prev.position.x + (curr.position.x - prev.position.x) * t,
        y: prev.position.y + (curr.position.y - prev.position.y) * t,
        z: prev.position.z + (curr.position.z - prev.position.z) * t,
      };

      // Interpolate rotation
      const rotation = {
        x: prev.rotation.x + (curr.rotation.x - prev.rotation.x) * t,
        y: prev.rotation.y + (curr.rotation.y - prev.rotation.y) * t,
        z: prev.rotation.z + (curr.rotation.z - prev.rotation.z) * t,
      };

      // Update entity transform (only if entity exists - PlayerModelSystem handles entity from authoritative snapshots)
      if (remoteData.entity) {
        remoteData.entity.setTransform({ position, rotation });
      }

      // REMEMBER WHERE THE PLAYER IS.
      //
      // Without this the interpolation is a private computation whose result
      // is thrown away: the entity is created by `PlayerModelSystem`, so the
      // branch above never runs and there is no way to observe what this
      // manager believes the remote player is doing. Storing it makes the
      // interpolation MEASURABLE — which is the only way to know whether it
      // is smooth.
      remoteData.renderedPosition = position;
      remoteData.renderedRotation = rotation;
    }
  }

  /**
   * The interpolated position of a remote player, in world units.
   *
   * `undefined` for a player this manager has never heard of. The value is
   * the RENDERED position — the same one the entity branch of
   * `updateRemotePlayersInterpolation` would write — so a caller can read
   * what the manager believes without owning an entity.
   */
  getRemotePlayerPosition(playerId: string): { x: number; y: number; z: number } | undefined {
    const position = this.remotePlayersMap.get(playerId)?.renderedPosition;
    return position ? { ...position } : undefined;
  }

  /**
   * Find the local player entity
   */
  private findLocalPlayerEntity(): Entity | undefined {
    // Look for entity with 'localPlayer' component
    const allEntities = this.entityManager.getEntities();
    return allEntities.find((entity) => entity.hasComponent('localPlayer'));
  }

  /**
   * Remove a remote player
   */
  removeRemotePlayer(playerId: string): void {
    const remoteData = this.remotePlayersMap.get(playerId);
    if (remoteData) {
      if (remoteData.entity) {
        this.entityManager.destroyEntity(remoteData.entity);
      }
      this.remotePlayersMap.delete(playerId);

      if (this.enableLogging) {
        console.log(`[NetworkManager] Removed remote player: ${playerId}`);
      }
      gameBus.emit('networkLifecycle', {
        source: 'NetworkManager',
        state: 'remote_player_removed',
        detail: playerId,
        playerId,
      });
    }
  }

  /**
   * Get all remote player IDs
   */
  getRemotePlayerIds(): string[] {
    return Array.from(this.remotePlayersMap.keys());
  }

  /**
   * Get remote player entity
   */
  getRemotePlayer(playerId: string): Entity | undefined {
    const data = this.remotePlayersMap.get(playerId);
    return data?.entity ?? undefined;
  }

  /**
   * Get local player ID
   */
  getLocalPlayerId(): string {
    return this.localPlayerId;
  }

  setLocalPlayerId(playerId: string): void {
    if (!playerId || playerId === this.localPlayerId) {
      return;
    }
    this.localPlayerId = playerId;
    if (this.enableLogging) {
      console.log(`[NetworkManager] Local player ID updated to ${playerId}`);
    }
  }

  /**
   * Get network transport
   */
  getNetworkTransport(): INetworkTransport {
    return this.networkTransport;
  }

  /**
   * Cleanup
   */
  destroy(): void {
    // Remove all remote players
    for (const playerId of this.remotePlayersMap.keys()) {
      this.removeRemotePlayer(playerId);
    }

    this.networkTransport.disconnect();

    gameBus.emit('networkLifecycle', {
      source: 'NetworkManager',
      state: 'destroyed',
      playerId: this.localPlayerId,
    });

    if (this.enableLogging) {
      console.log('[NetworkManager] Destroyed');
    }
  }
}
