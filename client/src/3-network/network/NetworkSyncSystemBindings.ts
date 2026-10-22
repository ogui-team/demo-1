import { gameBus } from '../../1-kernel/core/EventBus';
import { Vector3 } from '../../1-kernel/core/Entity';
import { PERF_DEBUG_ENABLED } from '../../1-kernel/core/PerfLogger';
import {
  NetworkAbilityRequest,
  NetworkHitValidationRequest,
  NetworkInputCommand,
} from './NetworkRuntimeContracts';
import { resolveAuthoritativeMovementSpeed } from './LocalPlayerMovementSpeed';
import { applyInput, applyRotation, resolveStatusMovementModifier } from './NetworkMovementPrediction';
import {
  reportHeldInput,
  reportInputOverflow,
  resolveInputDeliveryPath,
} from './InputDelivery';
import type { NetworkSyncBinding } from './NetworkSyncSystemImpl';
import type { NetworkSyncRemoteBindOptions } from './NetworkSyncSystemTypes';
import { DEFAULT_MOVEMENT_TUNING_CONFIG } from './MovementTuningConfig';

export function registerPlayer(context: any, binding: NetworkSyncBinding, options: { local?: boolean } = {}): void {
  const networkEntityId = binding.networkEntityId ?? binding.playerId;
  const previousNetworkEntityId = context.networkEntityIdsByPlayer.get(binding.playerId);
  if (previousNetworkEntityId && previousNetworkEntityId !== networkEntityId) {
    context.replicationSystem.unregisterBinding(previousNetworkEntityId);
  }

  context.bindings.set(binding.playerId, binding);
  context.networkEntityIdsByPlayer.set(binding.playerId, networkEntityId);
  context.networkEntityIdRegistrar?.reserveHandleForPlayer(binding.playerId);
  context.tryRegisterNetworkEntityMapping(binding.playerId, networkEntityId);
  context.replicationSystem.registerBinding(networkEntityId, {
    entity: binding.entity,
    instance: binding.replicatedInstance,
    velocityProvider: () => context.getVelocity(binding.playerId),
    // Explicit, not left to the default. `registerPlayer` is also the entry
    // point for non-local bindings created by gameplay code that DO own their
    // entity, and this system has to be the one that tears them down when they
    // leave relevance — and the one that writes their transform.
    mode: 'authoritative',
  });
  if (PERF_DEBUG_ENABLED && context.movementState.has(binding.playerId)) {
    console.log('[NetworkSyncSystem] Resetting movement state for player bind', {
      playerId: binding.playerId,
      entityId: binding.entity.id,
      networkEntityId,
    });
  }
  context.movementState.set(binding.playerId, {
    ...context.createMovementRuntimeState(context.tick),
    groundHeight: binding.entity.getPosition().y,
    lastCorrectionTick: context.tick,
  });
  context.spatialPartition.updateEntry(binding.entity.id, binding.entity.getPosition(), {
    radius: binding.collisionRadius ?? 0.8,
    tags: [binding.entity.type, options.local ? 'local' : 'networked'],
    isActive: binding.entity.isActive,
    lastUsedTime: binding.entity.lastUsedTime,
  });

  if (options.local) {
    context.localPlayerId = binding.playerId;
    context.movementDebugState.lastBindingResetAt = Engine.time.now();
    context.movementDebugState.lastBindingResetDetails = {
      playerId: binding.playerId,
      entityId: binding.entity.id,
      networkEntityId,
    };
    context.movementDebugState.lastInputSource = 'bindLocalPlayer';
    context.movementDebugState.timestamp = Engine.time.now();
  }
}

export function bindLocalPlayer(context: any, playerId: string, entity: any, options: Omit<NetworkSyncBinding, 'playerId' | 'entity'> = {}): void {
  if (!playerId) {
    console.error('[NetworkSyncSystem] bindLocalPlayer called with invalid playerId', { playerId, entityId: entity?.id });
    return;
  }
  const existingBinding = context.bindings.get(playerId);
  const newNetworkEntityId = options.networkEntityId ?? playerId;
  const previousNetworkEntityId = context.networkEntityIdsByPlayer.get(playerId);
  const isLocalBindingRebind = existingBinding && (
    existingBinding.entity !== entity
    || previousNetworkEntityId !== newNetworkEntityId
  );

  if (isLocalBindingRebind) {
    if (previousNetworkEntityId) {
      context.replicationSystem.unregisterBinding(previousNetworkEntityId);
    }
    context.bindings.delete(playerId);
    context.networkEntityIdsByPlayer.delete(playerId);
    context.pendingInputs.delete(playerId);
    context.pendingMovementIntent.delete(playerId);
    context.lastProcessedInputSeq.delete(playerId);
    context.movementState.delete(playerId);
    context.statusMovementModifiers.delete(playerId);
    context.derivedStatusMovementModifiers.delete(playerId);
    context.debugStatusMovementModifiers.delete(playerId);
  }

  if (context.localPlayerId && context.localPlayerId !== playerId) {
    const previousPlayerId = context.localPlayerId;
    const previousBinding = context.bindings.get(previousPlayerId);
    if (previousBinding?.entity === entity) {
      const previousNetworkEntityId = context.networkEntityIdsByPlayer.get(previousPlayerId);
      if (previousNetworkEntityId) {
        context.replicationSystem.unregisterBinding(previousNetworkEntityId);
      }
      context.bindings.delete(previousPlayerId);
      context.networkEntityIdsByPlayer.delete(previousPlayerId);
      context.pendingInputs.delete(previousPlayerId);
      context.pendingMovementIntent.delete(previousPlayerId);
      context.lastProcessedInputSeq.delete(previousPlayerId);
      context.movementState.delete(previousPlayerId);
      context.statusMovementModifiers.delete(previousPlayerId);
      context.derivedStatusMovementModifiers.delete(previousPlayerId);
      context.debugStatusMovementModifiers.delete(previousPlayerId);
    }
  }

  // A HELD command belongs to the player it was queued for. If the local
  // player is being rebound as somebody else, the held command belongs to the
  // session that is ending — carrying it forward would send one player's
  // input to another.
  if (context.heldInput && context.heldInput.playerId !== playerId) {
    context.heldInput = null;
  }

  // The single choke point every local bind passes through, so this is also the
  // right place to mint the local `replicatedInstance`.
  //
  // It did not used to be. `NetworkSyncBinding.replicatedInstance` existed and
  // `registerPlayer` forwarded it as `instance`, but all six callers passed the
  // same four-key options object without it — so `binding.instance` was
  // `undefined`, and `ReplicationSystem.applySnapshot`'s
  // `if (binding.instance && snapshot.replicated)` guard could never be true.
  // The server's authoritative `moveSpeed` / `damageReduction` /
  // `damageMultiplier` / `attackSpeed` had no destination on this client.
  //
  // Minting here rather than at each call site is the same reasoning as
  // `resolveAuthoritativeMovementSpeed` a few lines down: a future seventh bind
  // site cannot reintroduce the omission by forgetting. An explicit
  // `options.replicatedInstance` still wins, so a caller that owns a
  // long-lived mirror (a reconnect, a respawn) can supply its own.
  const replicatedInstance = options.replicatedInstance
    ?? context.resolveReplicatedInstance?.(playerId);

  registerPlayer(context, {
    playerId,
    entity,
    // Resolved HERE, at the single choke point every local bind passes
    // through, rather than at each of the six call sites. They all used to
    // pass `DEFAULT_MOVEMENT_TUNING_CONFIG.maxSpeed` (a flat 6), which meant a
    // Ranger whose sheet derives 7.37 predicted locally at 6 for the whole
    // session. Resolving once, here, also means a future seventh bind site
    // cannot reintroduce the constant by forgetting.
    //
    // An explicit `options.movementSpeed` still wins: authority and
    // reconciliation paths pass a snapshot-derived value on purpose.
    movementSpeed: resolveAuthoritativeMovementSpeed(context, options.movementSpeed),
    acceleration: options.acceleration,
    collisionRadius: options.collisionRadius,
    replicatedInstance,
    networkEntityId: options.networkEntityId ?? playerId,
  }, { local: true });
}

export function setAbilityValidator(context: any, validator: (request: NetworkAbilityRequest) => boolean | string): void {
  context.abilityValidator = validator;
}

/**
 * Bind a REMOTE player so the replication layer has somewhere to write the
 * server's authoritative state.
 *
 * This function did not exist. Remote players were given no binding at all:
 * `PlayerModelSystem.spawnPlayer` created their entity and drove its transform
 * through interpolation, and `ReplicationSystem.applySnapshots` silently
 * returned `false` for every remote snapshot because `bindings.get(entityId)`
 * was `undefined`. Nothing crashed, which is why it went unnoticed — there was
 * simply no path by which a remote player's stats could ever be read.
 *
 * It is intentionally NOT `registerPlayer`. That one also seeds a movement
 * runtime state, claims a kernel network handle, and tags the spatial
 * partition entry as a simulation participant. A remote player is none of
 * those: it is a read-only mirror. The one thing it must have is a replication
 * binding, because `applySnapshot` needs one before it will apply a snapshot.
 *
 * The entity itself is still driven by `PlayerModelSystem`'s interpolation, so
 * the binding is registered with velocity suppression left to that system and
 * no prediction runtime is created here. Calling this repeatedly for the same
 * player is a no-op beyond refreshing the instance, which matters because it is
 * driven from the snapshot path.
 */
export function bindRemotePlayer(
  context: any,
  playerId: string,
  entity: any,
  options: NetworkSyncRemoteBindOptions = {},
): void {
  if (!playerId || !entity) {
    console.warn('[NetworkSyncSystem] bindRemotePlayer called without a player id or entity', {
      playerId,
      entityId: entity?.id,
    });
    return;
  }

  const networkEntityId = options.networkEntityId ?? playerId;
  const existingBinding = context.bindings.get(playerId);

  // Idempotent rebind. The snapshot path calls this every tick for every
  // visible player; re-registering an unchanged binding would churn the
  // `ReplicationSystem` Map and, worse, drop the `lastSnapshots` entry that
  // delta comparison depends on.
  if (existingBinding) {
    const existingInstance = (existingBinding as NetworkSyncBinding).replicatedInstance;
    if (existingInstance === options.replicatedInstance && existingBinding.entity === entity) {
      return;
    }
    if (existingInstance !== options.replicatedInstance && existingInstance !== undefined) {
      // The instance is being swapped out. Forget the delta baseline: the new
      // object has none of the old object's values, and keeping the old
      // baseline would make the first real change look unchanged.
      context.replicationSystem.unregisterBinding(networkEntityId);
      context.bindings.delete(playerId);
      context.networkEntityIdsByPlayer.set(playerId, networkEntityId);
    }
  }

  context.bindings.set(playerId, {
    playerId,
    entity,
    collisionRadius: options.collisionRadius,
    replicatedInstance: options.replicatedInstance,
    networkEntityId,
  });
  context.networkEntityIdsByPlayer.set(playerId, networkEntityId);

  context.replicationSystem.registerBinding(networkEntityId, {
    entity,
    instance: options.replicatedInstance,
    // The entity belongs to `PlayerModelSystem`: it is destroyed by that
    // system's own stale-prune and its transform is driven by that system's
    // interpolation. `'mirror'` keeps this system out of both, and leaves the
    // state mirror as its only job.
    mode: 'mirror',
  });

  if (options.collisionRadius !== undefined) {
    context.spatialPartition.updateEntry(entity.id, entity.getPosition(), {
      radius: options.collisionRadius,
      tags: [entity.type, 'networked'],
      isActive: entity.isActive,
      lastUsedTime: entity.lastUsedTime,
    });
  }
}

/**
 * Drop a remote player's replication binding.
 *
 * Separate from `unregisterBinding` because a remote player's entity is owned
 * by `PlayerModelSystem`, not by the sync system. This releases only what the
 * sync system holds: the binding, the id mapping, and the delta baseline. The
 * caller destroys the entity.
 */
export function unbindRemotePlayer(context: any, playerId: string): void {
  const binding = context.bindings.get(playerId) as NetworkSyncBinding | undefined;
  if (!binding) {
    return;
  }
  const networkEntityId = binding.networkEntityId
    ?? context.networkEntityIdsByPlayer.get(playerId)
    ?? playerId;

  context.replicationSystem.unregisterBinding(networkEntityId);
  context.bindings.delete(playerId);
  context.networkEntityIdsByPlayer.delete(playerId);
}

/**
 * Queue one local input command, deliver it, and decide whether it belongs in
 * the replay buffer.
 *
 * THE THREE THINGS THIS DOES, AND WHY THEY ARE ONE DECISION
 * --------------------------------------------------------
 *
 * Where the command goes, and whether it enters `pendingInputs`, are the same
 * question asked twice. The answer is `resolveInputDeliveryPath` — see
 * `InputDelivery.ts` for why the "fallback" this used to take is a road that
 * goes nowhere in remote authority, and why the replay buffer must hold only
 * what an authority will acknowledge.
 *
 * The old shape of this function was:
 *
 *   · push EVERY command into `pendingInputs`, and
 *   · send it through the command sink only if the authority was remote AND
 *     the sink existed AND `playerInitReady` was true, and
 *   · otherwise hand it to `networkManager.sendInputCommand`, which in remote
 *     authority is a loopback whose handler discards it, and
 *   · report the whole thing with a `console.warn` at twenty lines a second.
 *
 * The consequence was that a session whose `playerInitReady` never opened
 * queued inputs that nothing would ever acknowledge, filled the buffer, and
 * dropped the oldest entries — the rising edge of a jump — while the
 * commands themselves went nowhere. Both halves of that are now counted
 * instead of shouted about, and neither half loses an input.
 */
export function queueLocalInput(context: any, input: Record<string, unknown>): NetworkInputCommand | null {
  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId) return null;

  context.liveInputs.set(localPlayerId, { ...input });

  const command: NetworkInputCommand = {
    playerId: localPlayerId,
    seq: context.networkManager.nextInputSequence(),
    tick: context.lastServerTick,
    timestamp: Engine.time.now(),
    input,
  };

  const delivery = resolveInputDeliveryPath(context);

  if (delivery === 'authority') {
    // A HELD command goes first: it is older than this one, and the server
    // applies inputs in sequence order.
    flushHeldInput(context);

    // THE REPLAY BUFFER TAKES DELIVERED COMMANDS ONLY.
    //
    // `pruneAcknowledgedInputs` is the only thing that ever removes an entry
    // from this queue, and it is reached only when the server acknowledges the
    // input in a snapshot. A command that was not delivered will never be
    // acknowledged, so putting it here turns the buffer into a leak that ends
    // in the overflow dropping the oldest — and the oldest entry of a
    // movement stream is the rising edge of a jump.
    const queue = context.pendingInputs.get(localPlayerId) ?? [];
    queue.push(command);

    const maxBufferedInputs = Math.max(4, Math.ceil(context.tickRate * context.historySeconds * 2));
    let droppedThisCall = 0;
    while (queue.length > maxBufferedInputs) {
      const dropped = queue.shift();
      if (!dropped) break;
      droppedThisCall += 1;
    }
    if (droppedThisCall > 0) {
      context.inputDeliveryCounters.dropped += droppedThisCall;
      context.inputDeliveryCounters.overflowEvents += 1;
      reportInputOverflow(
        context.inputDeliveryCounters,
        localPlayerId,
        droppedThisCall,
        maxBufferedInputs,
        queue.length,
      );
    }
    context.pendingInputs.set(localPlayerId, queue);
    context.movementDebugState.pendingInputCount = queue.length;
  } else if (delivery === 'held') {
    // NOTHING CAN CARRY IT YET. The newest command wins — an input command is
    // a movement STATE, so the newest one supersedes the older ones, and it
    // is delivered the moment a path exists. It is not queued for replay,
    // because it was never sent and the server has nothing to acknowledge.
    context.heldInput = command;
    context.inputDeliveryCounters.held += 1;
    reportHeldInput(context.inputDeliveryCounters, localPlayerId, command.seq);
    context.movementDebugState.pendingInputCount = context.pendingInputs.get(localPlayerId)?.length ?? 0;
  } else {
    // LOCAL AUTHORITY: the loopback IS the delivery — the local simulation
    // consumes it through `authoritativeInputQueue`, and nothing will ever
    // acknowledge it. The replay buffer has no consumer in this mode, so it
    // must not hold anything.
    context.inputDeliveryCounters.localAuthority += 1;
    context.movementDebugState.pendingInputCount = context.pendingInputs.get(localPlayerId)?.length ?? 0;
  }

  context.movementDebugState.lastQueuedInputCommand = command;
  context.movementDebugState.lastInputSource = 'queueLocalInput';
  context.movementDebugState.lastMovementIntentSource = null;
  context.movementDebugState.timestamp = Engine.time.now();

  gameBus.emit('playerInput', { ...command, input: { ...input } });

  if (delivery === 'authority') {
    gameBus.emit('INPUT_BUFFERED', {
      playerId: localPlayerId,
      seq: command.seq,
      tick: command.tick,
      timestamp: command.timestamp,
      input: { ...input },
    });
    context.commandSink!(command);
    context.inputDeliveryCounters.delivered += 1;
  } else if (delivery === 'local-authority') {
    context.networkManager.sendInputCommand(command);
  }
  // 'held': NOTHING WAS SENT, so `COMMAND_SENT` is not emitted. It would be a
  // lie, and `ControlTower` renders it as "the player's last input".

  if (delivery !== 'held') {
    gameBus.emit('COMMAND_SENT', {
      playerId: localPlayerId,
      seq: command.seq,
      tick: command.tick,
      timestamp: command.timestamp,
      input: { ...input },
    });
  }
  return command;
}

/**
 * Deliver a held command, if there is one and if a path exists now.
 *
 * Called before every delivery to the authority, and from `setCommandSink` —
 * a sink can be installed at any moment (the authority bind installs it), and
 * the command that was waiting for it should not wait for the NEXT input.
 *
 * The held command enters the replay buffer BEFORE the command that follows
 * it, because the server applies inputs in sequence order and a later
 * sequence must not overtake an earlier one.
 */
export function flushHeldInput(context: any): void {
  const held = context.heldInput as NetworkInputCommand | null;
  if (!held) return;
  const sink = context.commandSink as ((command: NetworkInputCommand) => void) | null;
  if (typeof sink !== 'function') return;

  context.heldInput = null;

  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId || held.playerId !== localPlayerId) return;

  const queue = context.pendingInputs.get(localPlayerId) ?? [];
  queue.push(held);
  context.pendingInputs.set(localPlayerId, queue);
  context.movementDebugState.pendingInputCount = queue.length;

  sink(held);
  context.inputDeliveryCounters.delivered += 1;

  gameBus.emit('INPUT_BUFFERED', {
    playerId: held.playerId,
    seq: held.seq,
    tick: held.tick,
    timestamp: held.timestamp,
    input: { ...held.input },
  });
  gameBus.emit('COMMAND_SENT', {
    playerId: held.playerId,
    seq: held.seq,
    tick: held.tick,
    timestamp: held.timestamp,
    input: { ...held.input },
  });
}

export function stepLocalInput(context: any, input: Record<string, unknown>, dt: number): void {
  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId) return;
  
  if (PERF_DEBUG_ENABLED) {
    if (!context._stepLocalInputLogCount) context._stepLocalInputLogCount = 0;
    context._stepLocalInputLogCount++;
    const hasMovement = input.forward || input.backward || input.left || input.right || input.jump;
    if (context._stepLocalInputLogCount % 10 === 0 || hasMovement) {
      console.log(`[stepLocalInput] CALLED. playerId=${localPlayerId}, f=${input.forward} b=${input.backward} l=${input.left} r=${input.right} jump=${input.jump} dt=${dt.toFixed(4)} hasMovement=${hasMovement}`);
    }
  }
  
  context.liveInputs.set(localPlayerId, { ...input });
  const binding = context.bindings.get(localPlayerId);
  if (!binding) {
    if (PERF_DEBUG_ENABLED) {
      console.warn(`[stepLocalInput] NO BINDING for ${localPlayerId}`);
    }
    return;
  }

  context.movementDebugState.lastLiveInput = { ...input };
  context.movementDebugState.lastLiveInputDt = dt;
  context.movementDebugState.lastInputSource = 'stepLocalInput';
  context.movementDebugState.timestamp = Engine.time.now();

  if (context.authorityMode === 'remote' && context.remotePredictionMode === 'rotation-only') {
    applyRotation({
      binding,
      input,
      movementState: context.movementState,
      currentTick: context.tick,
    });
    return;
  }

  const runtime = context.movementState.get(localPlayerId) ?? {
    ...context.createMovementRuntimeState(),
    groundHeight: binding.entity.getPosition().y,
    lastCorrectionTick: context.tick,
  };
  const yaw = typeof input.yaw === 'number' ? input.yaw : binding.entity.getRotation().y;
  const pitch = typeof input.pitch === 'number' ? input.pitch : binding.entity.getRotation().x;
  runtime.isCrouching = input.crouch === true;
  binding.entity.setRotation({
    ...binding.entity.getRotation(),
    x: pitch,
    y: yaw,
  });
  context.movementState.set(localPlayerId, runtime);

  context.localStepAccumulator = Math.min(
    context.localStepAccumulator + Math.max(1 / 240, dt),
    context.localInputFixedStep * 4,
  );

  try {
    while (context.localStepAccumulator >= context.localInputFixedStep) {
      applyInput({
        binding,
        input,
        dt: context.localInputFixedStep,
        currentTick: context.tick,
        movementState: context.movementState,
        collisionResolver: context.collisionResolver,
        movementFeelDebugConfigs: context.movementFeelDebugConfigs,
        resolvedMovementTuningScratch: context.resolvedMovementTuningScratch,
        pendingMovementIntent: context.pendingMovementIntent,
        resolveStatusMovementModifier: (playerId: string) => resolveStatusMovementModifier(
          playerId,
          context.statusMovementModifiers,
          context.derivedStatusMovementModifiers,
          context.debugStatusMovementModifiers,
        ),
        localPlayerId: context.localPlayerId,
        spatialPartition: context.spatialPartition,
      });
      context.localStepAccumulator -= context.localInputFixedStep;
    }
  } catch (error) {
    console.error('[NetworkSyncSystem] stepLocalInput crash', { playerId: binding.playerId, input, error });
  }

  gameBus.emit('playerInput', {
    playerId: localPlayerId,
    seq: -1,
    tick: context.tick,
    timestamp: Engine.time.now(),
    input: { ...input },
  });
}

export function setLiveLocalInput(context: any, input: Record<string, unknown>): void {
  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId) return;
  context.liveInputs.set(localPlayerId, { ...input });
}

export function clearLiveLocalInput(context: any): void {
  const localPlayerId = context.localPlayerId;
  if (!localPlayerId) return;
  context.liveInputs.delete(localPlayerId);
}

export function requestAbilityActivation(context: any, abilityId: string, payload?: Record<string, unknown>): boolean {
  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId) return false;
  const request: NetworkAbilityRequest = {
    playerId: localPlayerId,
    abilityId,
    timestamp: Engine.time.now(),
    payload,
  };
  gameBus.emit('abilityActivationRequested', {
    entityId: localPlayerId,
    abilityId,
    payload,
  });
  context.networkManager.sendAbilityRequest(request);
  return true;
}

export function requestHitscanValidation(context: any, request: Omit<NetworkHitValidationRequest, 'shooterId' | 'timestamp'>): boolean {
  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId) return false;
  context.networkManager.sendHitValidationRequest({
    ...request,
    shooterId: localPlayerId,
    timestamp: Engine.time.now(),
  });
  return true;
}

export function forceLocalState(
  context: any,
  position: Vector3,
  rotation: Vector3,
  velocity?: Vector3,
  options: { clearPendingInputs?: boolean } = {},
): void {
  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId) return;
  const binding = context.bindings.get(localPlayerId);
  if (!binding) return;

  binding.entity.setPosition(position);
  binding.entity.setRotation(rotation);
  const runtime = context.movementState.get(localPlayerId) ?? {
    ...context.createMovementRuntimeState(),
    groundHeight: position.y,
    lastCorrectionTick: context.tick,
  };
  runtime.velocity = velocity ? cloneVector(velocity) : { x: 0, y: 0, z: 0 };
  runtime.groundHeight = position.y;
  context.movementState.set(localPlayerId, runtime);

  if (options.clearPendingInputs !== false) {
    context.pendingInputs.set(localPlayerId, []);
    context.movementDebugState.pendingInputCount = 0;
    context.movementDebugState.lastInputSource = 'forceLocalState';
    context.movementDebugState.timestamp = Engine.time.now();
  }

  context.spatialPartition.updateEntry(binding.entity.id, binding.entity.getPosition(), {
    radius: binding.collisionRadius ?? 0.8,
    tags: [binding.entity.type, 'local'],
    isActive: binding.entity.isActive,
    lastUsedTime: binding.entity.lastUsedTime,
  });
}

export function clearPendingInputs(context: any, playerId?: string): void {
  const targetId = playerId ?? context.localPlayerId;
  if (!targetId) return;
  context.pendingInputs.set(targetId, []);
  context.pendingMovementIntent.delete(targetId);
  context.lastProcessedInputSeq.delete(targetId);
  // A held command for this player goes with it: the replay buffer was
  // cleared because the session is being torn down, and a command still
  // waiting for a delivery path belongs to that same session.
  if (context.heldInput && context.heldInput.playerId === targetId) {
    context.heldInput = null;
  }
}

function cloneVector(vector: Vector3 | undefined): Vector3 {
  if (!vector) return { x: 0, y: 0, z: 0 };
  return { x: vector.x, y: vector.y, z: vector.z };
}
