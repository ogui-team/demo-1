import type { NetworkSyncBinding } from './NetworkSyncSystemTypes';
import type { MovementTuningConfig, ResolvedMovementTuningConfig } from './MovementTuningConfig';
import type { StatusMovementModifier } from './MovementModifierContracts';

export function getDiagnostics(context: any): Record<string, unknown> {
  return {
    tick: context.tick,
    authorityMode: context.authorityMode,
    localPlayerId: context.localPlayerId,
    localBinding: context.getLocalBindingStatus(),
    lastAppliedSnapshotTick: context.lastAppliedSnapshotTick,
    lastLocalSnapshotTick: context.lastLocalSnapshotTick,
    pendingInputs: Object.fromEntries([...context.pendingInputs.entries()].map(([playerId, queue]) => [playerId, queue.length])),
    // WHAT HAPPENED TO EVERY OUTBOUND INPUT COMMAND.
    //
    // The counters are the report. The old shape of this file reported the
    // same condition with a `console.warn` per input, which is a log that has
    // scrolled off the screen by the time anybody reads it — and the
    // condition it reported (a full replay buffer) was a symptom of inputs
    // going nowhere, not of a buffer that was too small.
    inputDelivery: { ...context.inputDeliveryCounters },
    // A command waiting for a delivery path. Non-null means the player's
    // input is not reaching the authority RIGHT NOW.
    heldInput: context.heldInput
      ? { playerId: context.heldInput.playerId, seq: context.heldInput.seq }
      : null,
    // A CLIENT-LOCAL readiness fact, reported because it is a fact and other
    // code reads it. It does not decide where an input command goes.
    playerInitReady: context.playerInitReady,
    bindings: [...context.bindings.entries()].map(([playerId, binding]: [string, NetworkSyncBinding]) => ({
      playerId,
      entityId: binding.entity.id,
      networkEntityId: context.networkEntityIdsByPlayer.get(playerId),
      position: binding.entity.getPosition(),
      rotation: binding.entity.getRotation(),
      velocity: context.getVelocity(playerId),
      correctionDistance: context.movementState.get(playerId)?.lastCorrectionDistance ?? 0,
      statusMovementModifier: context.statusMovementModifiers.get(playerId) ?? null,
      derivedStatusMovementModifier: context.derivedStatusMovementModifiers.get(playerId) ?? null,
      debugStatusMovementModifier: context.debugStatusMovementModifiers.get(playerId) ?? null,
      effectiveStatusMovementModifier: context.toStatusMovementModifier(context.resolveStatusMovementModifier(playerId)),
    })),
    historyFrames: context.historyBuffer.length,
    predictionEnabled: context.predictionEnabled,
    reconciliationThreshold: context.reconciliationThreshold,
    softReconciliationThreshold: context.softReconciliationThreshold,
    bufferSize: context.getBufferedInputCount(),
  };
}
