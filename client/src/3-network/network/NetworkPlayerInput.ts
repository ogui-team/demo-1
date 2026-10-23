import { gameBus } from '../../1-kernel/core/EventBus';
import { Vector3 } from '../../1-kernel/core/Entity';
import {
  NetworkInputCommand,
  NetworkAbilityRequest,
  NetworkHitValidationRequest,
  NetworkHitValidationResult,
} from './NetworkRuntimeContracts';
import { applyInput, applyRotation } from './NetworkMovementPrediction';
import type { NetworkSyncBinding } from './NetworkSyncSystemTypes';

// THE CANONICAL `queueLocalInput` lives in `NetworkSyncSystemBindings.ts` and
// is the only owner of the outbound-input delivery decision. This file used to
// carry its own copy with the same overflow and the same "send via
// networkManager" fallback — two copies of one mapping, each able to drift.
// It now delegates, so there is exactly one owner.
export { queueLocalInput } from './NetworkSyncSystemBindings';

export function stepLocalInput(context: any, input: Record<string, unknown>, dt: number): void {
  const localPlayerId = context.ensureLocalPlayerBinding();
  if (!localPlayerId) return;
  context.liveInputs.set(localPlayerId, { ...input });
  const binding = context.bindings.get(localPlayerId);
  if (!binding) return;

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
        resolveStatusMovementModifier: (playerId: string) => context.resolveStatusMovementModifier(playerId),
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
    lastCorrectionTick: context.tick,
  };
  runtime.velocity = velocity ? cloneVector(velocity) : { x: 0, y: 0, z: 0 };
  runtime.groundHeight = position.y - 1000;
  runtime.isAirborne = true;
  context.movementState.set(localPlayerId, runtime);

  if (options.clearPendingInputs !== false) {
    context.pendingInputs.set(localPlayerId, []);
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
}

function cloneVector(vector: Vector3 | undefined): Vector3 {
  if (!vector) return { x: 0, y: 0, z: 0 };
  return { x: vector.x, y: vector.y, z: vector.z };
}