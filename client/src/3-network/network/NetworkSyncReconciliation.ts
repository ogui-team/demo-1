import { gameBus } from '../../1-kernel/core/EventBus';
import { PHYSICS_CONSTANTS } from '../../PhysicsConstants';
import { applyInput, subtract, dot, magnitude, angleDelta, createMovementRuntimeState } from './NetworkMovementPrediction';
import {
  DEFAULT_MOVEMENT_TUNING_CONFIG,
} from './MovementTuningConfig';
import {
  resolveLastProcessedInputSequence,
  resolveLastProcessedInputTick,
  pruneAcknowledgedInputs,
} from './NetworkSyncRuntime';
import type {
  NetworkSnapshot,
  NetworkReplicatedEntityState,
} from './NetworkRuntimeContracts';

const MOVEMENT_COYOTE_TIME_SECONDS = PHYSICS_CONSTANTS.PLAYER_COYOTE_TIME_SECONDS;
const LOCAL_DESYNC_WARNING_DISTANCE = PHYSICS_CONSTANTS.CLIENT_DESYNC_WARNING_DISTANCE;
const LOCAL_DESYNC_WARNING_STREAK = PHYSICS_CONSTANTS.CLIENT_DESYNC_WARNING_STREAK;
const CORRECTION_THRESHOLD = PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD;

/**
 * Distance past which the server's position is ADOPTED instead of preserved.
 *
 * See the adoption block below for why this exists and why it is not
 * CORRECTION_THRESHOLD. It is a local constant rather than a shared-contract one because it
 * is a CLIENT-SIDE POLICY about when to stop trusting prediction � the server has no
 * opinion about it, and putting it in the contract would imply there is one.
 */
const HARD_ADOPT_DISTANCE = 100;
const POSITION_ERROR_DECAY_MS = PHYSICS_CONSTANTS.CLIENT_POSITION_ERROR_DECAY_MS;

/**
 * Split a correction into its planar and vertical shares.
 *
 * Pure so the two reconciliation logs can report WHICH axis disagrees without
 * duplicating the math — and so the split itself is unit-testable. A 0.11 m
 * correction that is all Y (ground disagreement, snapped instantly) is a
 * different bug from one that is all XZ (prediction drift, decayed over
 * 100 ms), and `correctionDistance` alone cannot tell them apart.
 */
export function splitCorrectionDelta(dx: number, dy: number, dz: number): {
  distance: number;
  planar: number;
  vertical: number;
} {
  return {
    distance: Math.hypot(dx, dy, dz),
    planar: Math.hypot(dx, dz),
    vertical: dy,
  };
}

/**
 * The movement speed a snapshot says this player has.
 *
 * WHY A SEPARATE READER INSTEAD OF THE USUAL RESOLVER
 * ---------------------------------------------------
 * `resolveAuthoritativeMovementSpeed` reads the character's authored SHEET (the
 * mode's spawn loadout) and falls back to a flat constant. That is right for
 * the FIRST bind, which happens before any snapshot has arrived and needs a
 * starting guess.
 *
 * These two call sites are the opposite situation. They re-bind a player the
 * snapshot has just described, so the snapshot IS the answer. They used to pass
 * the constant, which meant a respawn silently downgraded an authoritative
 * speed to a guess — in FFA that is 6 locally against 5.7 on the wire, so the
 * client predicted at one rate and was corrected to another every tick.
 *
 * Returns `undefined` when the snapshot carries no usable number. The caller
 * passes that straight through to `bindLocalPlayer`, whose own resolver then
 * falls back to the sheet/constant — which is the correct behaviour for a
 * partial snapshot, and is why this returns undefined rather than defaulting
 * here: defaulting here would hide the difference between "the server says 6"
 * and "the server did not say".
 */
export function readSnapshotMovementSpeed(
  snapshot: NetworkReplicatedEntityState | undefined,
): number | undefined {
  const value = snapshot?.replicated?.moveSpeed;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

export function applyAuthoritativeSnapshot(context: any, snapshot: NetworkSnapshot): void {
  context.lastAppliedSnapshotTick = snapshot.tick;
  context.lastServerTick = snapshot.tick;
  context.updateServerClockOffset(snapshot.timestamp);
  const appliedIds: string[] = [];
  const expectedLocalPlayerId = context.networkManager.getLocalPlayerId();
  if (expectedLocalPlayerId && context.localPlayerId !== expectedLocalPlayerId) {
    context.localPlayerId = expectedLocalPlayerId;
  }

  if (snapshot.entities.length === 0) {
    const localBinding = context.localPlayerId ? context.bindings.get(context.localPlayerId) : undefined;
    if (!localBinding) {
      console.warn('[SYNC_WARNING] Local player missing in snapshot', {
        tick: snapshot.tick,
        ackInputSeq: snapshot.ackInputSeq,
        timestamp: snapshot.timestamp,
        reason: 'Empty snapshot received; preserving current entity state',
      });
    }
    return;
  }

  context.processPendingAuthorityBindings(snapshot);

  const controlledSnapshot = snapshot.entities.find(
    (entitySnapshot) => entitySnapshot.replicated?.isPlayerControlled === true,
  );

  if (controlledSnapshot) {
    const controlledPlayerId = expectedLocalPlayerId ?? context.localPlayerId ?? controlledSnapshot.entityId;
    if (!context.localPlayerId && controlledPlayerId) {
      context.localPlayerId = controlledPlayerId;
    }

    const localEntity = context.entityManager.getEntities().find((candidate: any) => candidate.hasComponent('localPlayer'));
    const currentNetworkEntityId = context.networkManager?.getNetworkEntityId?.(controlledPlayerId) ?? context.networkEntityIdsByPlayer.get(controlledPlayerId);
    if (localEntity && currentNetworkEntityId && currentNetworkEntityId !== controlledSnapshot.entityId) {
      context.bindLocalPlayer(controlledPlayerId, localEntity, {
        // From the SNAPSHOT, not the constant. Both re-bind paths below used to
        // pass `DEFAULT_MOVEMENT_TUNING_CONFIG.maxSpeed` (a flat 6), which
        // silently overrode the server-authoritative speed the snapshot carries
        // in `replicated.moveSpeed`. In FFA that constant is 6 while the wire
        // says 5.7, so after any respawn the client predicted at one rate and
        // was corrected to another every tick — exactly the drift
        // `m14_movement_seed_from_loadout` exists to catch.
        movementSpeed: readSnapshotMovementSpeed(controlledSnapshot),
        acceleration: DEFAULT_MOVEMENT_TUNING_CONFIG.acceleration,
        collisionRadius: 0.8,
        networkEntityId: controlledSnapshot.entityId,
      });
    }

    if (!context.bindings.has(controlledPlayerId)) {
      const hasRequiredData = context.isSnapshotDataComplete(controlledSnapshot);
      if (!hasRequiredData) {
        context.queuePendingAuthorityBinding(controlledPlayerId, controlledSnapshot.entityId);
        console.log('[AwaitReady] Queued pending authority - waiting for complete snapshot', {
          playerId: controlledPlayerId,
          networkEntityId: controlledSnapshot.entityId,
          tick: snapshot.tick,
        });
        return;
      }

      if (localEntity) {
        context.bindLocalPlayer(controlledPlayerId, localEntity, {
          // Same reason as above — the snapshot is the authority for speed.
          movementSpeed: readSnapshotMovementSpeed(controlledSnapshot),
          acceleration: DEFAULT_MOVEMENT_TUNING_CONFIG.acceleration,
          collisionRadius: 0.8,
          networkEntityId: controlledSnapshot.entityId,
        });
        console.log('[AwaitReady] Binding successful - data verified', {
          playerId: controlledPlayerId,
          networkEntityId: controlledSnapshot.entityId,
          tick: snapshot.tick,
          hasPosition: !!controlledSnapshot.transform?.position,
          hasHealth: !!controlledSnapshot.replicated?.health,
        });
      }
    }
  }

  const localBinding = context.localPlayerId ? context.bindings.get(context.localPlayerId) : undefined;

  if (!context.hasEmittedFullSyncData && localBinding) {
    context.hasEmittedFullSyncData = true;
    gameBus.emit('FULL_SYNC_DATA', {
      playerId: context.localPlayerId,
      tick: snapshot.tick,
      entityCount: snapshot.entities.length,
      timestamp: snapshot.timestamp,
      localPlayerId: context.localPlayerId,
      entities: snapshot.entities.map((entity: any) => ({
        id: entity.entityId,
        networkEntityId: entity.entityId,
        isPlayerControlled: entity.replicated?.isPlayerControlled === true,
        IS_PLAYER_CONTROLLED: entity.replicated?.isPlayerControlled === true,
      })),
    });
    if (localBinding.networkEntityId) {
      gameBus.emit('SYNC_VERIFIED', {
        playerId: context.localPlayerId,
        tick: snapshot.tick,
        networkEntityId: localBinding.networkEntityId,
        timestamp: snapshot.timestamp,
        reason: 'Initial snapshot binding complete with verified data',
      });
      console.log('[AwaitReady] SYNC_VERIFIED emitted - ready for hydration', {
        playerId: context.localPlayerId,
        tick: snapshot.tick,
      });
    }
  }

  const localNetworkEntityId = controlledSnapshot?.entityId
    ?? (context.localPlayerId ? context.networkEntityIdsByPlayer.get(context.localPlayerId) : undefined);
  const localSnapshots: NetworkReplicatedEntityState[] = [];
  const remoteSnapshots: NetworkReplicatedEntityState[] = [];

  gameBus.emit('SNAPSHOT_RECEIVED', {
    tick: snapshot.tick,
    ackInputSeq: snapshot.ackInputSeq,
    lastProcessedInput: resolveLastProcessedInputSequence(snapshot),
    timestamp: snapshot.timestamp,
    entityIds: snapshot.entities.map((entity) => entity.entityId),
  });

  for (const entitySnapshot of snapshot.entities) {
    if (entitySnapshot.entityId === localNetworkEntityId) {
      localSnapshots.push(entitySnapshot);
    } else {
      remoteSnapshots.push(entitySnapshot);
    }
  }

  if (context.authorityMode === 'remote' && !localBinding && snapshot.entities.length > 0) {
    console.warn('[SpawnDiagnostics] PLAYER SPAWN REQUEST', {
      source: 'network_sync_snapshot_before_local_bind',
      tick: snapshot.tick,
      localPlayerId: context.localPlayerId,
      snapshotEntityIds: snapshot.entities.map((entity) => entity.entityId),
    });
  }

  appliedIds.push(...context.replicationSystem.applySnapshots(remoteSnapshots));

  if (localBinding && localSnapshots[0]) {
    context.lastLocalSnapshotTick = snapshot.tick;
    const authoritative = localSnapshots[0];

    if (context.authorityMode === 'local') {
      context.setStatusMovementModifier(
        localBinding.playerId,
        context.parseStatusMovementModifier(authoritative.replicated?.statusMovementModifier),
      );
    } else {
      context.setStatusMovementModifier(
        localBinding.playerId,
        context.parseStatusMovementModifier(authoritative.replicated?.statusMovementModifier),
      );
      const before = localBinding.entity.getPosition();
      const beforeRotation = localBinding.entity.getRotation();
      const correctionDistance = authoritative.transform
        ? magnitude(subtract(authoritative.transform.position, before))
        : 0;
      const authoritativeRotation = authoritative.transform?.rotation;
      const rotationCorrection = authoritativeRotation
        ? Math.max(
            Math.abs(angleDelta(authoritativeRotation.x, beforeRotation.x)),
            Math.abs(angleDelta(authoritativeRotation.y, beforeRotation.y)),
            Math.abs(angleDelta(authoritativeRotation.z, beforeRotation.z)),
          )
        : 0;
      const requiresPositionCorrection = correctionDistance > CORRECTION_THRESHOLD && !!authoritative.transform;
      const preserveRotation = context.authorityMode === 'remote' || rotationCorrection <= 0.025;

      if (!context.localReconciliationEnabled) {
        context.replicationSystem.applySnapshot(authoritative, {
          preservePosition: true,
          preserveRotation: true,
        });

        const currentPosition = before;
        if (authoritative.transform && Math.abs(authoritative.transform.position.y - currentPosition.y) > 0.0001) {
          localBinding.entity.setPosition({
            x: currentPosition.x,
            y: authoritative.transform.position.y,
            z: currentPosition.z,
          });
        }
        const runtime = context.movementState.get(localBinding.playerId) ?? {
          ...createMovementRuntimeState(context.tick),
          groundHeight: currentPosition.y,
          lastCorrectionTick: snapshot.tick,
        };

        runtime.positionError = { x: 0, y: 0, z: 0 };
        runtime.positionErrorDecayRemaining = 0;
        runtime.lastCorrectionTick = snapshot.tick;
        context.applyAuthoritativeMovementState(runtime, authoritative, currentPosition);
        context.movementState.set(localBinding.playerId, runtime);

        const ackSequence = resolveLastProcessedInputSequence(snapshot);
        const ackTick = resolveLastProcessedInputTick(snapshot);
        pruneAcknowledgedInputs(
          context,
          localBinding.playerId,
          ackSequence,
          ackTick,
        );

        appliedIds.push(authoritative.entityId);
        if (appliedIds.length > 0) {
          gameBus.emit('replicationSnapshotApplied', {
            tick: snapshot.tick,
            entityIds: appliedIds,
          });
        }
        return;
      }

      if (requiresPositionCorrection) {
        gameBus.emit('RECONCILIATION_BEGIN', {
          playerId: localBinding.playerId,
          tick: snapshot.tick,
          timestamp: Engine.time.now(),
        });
      }

      // ── THE REPLAY BASE IS THE SERVER'S POSITION ─────────────────────────
      //
      // This used to be `preservePosition: true` — "the client keeps its own X
      // and Z, and only Y is corrected" — and that is the bug the live join
      // measured. With the client's own position as the base, the un-acked
      // inputs are replayed ON TOP of a position that already includes them
      // (the live input is applied every fixed step in
      // `applyLiveLocalInput`), so every snapshot pushes the player forward
      // again by the size of the in-flight backlog. The correction then arms
      // `positionError` from the PRE-replay position and drags them back —
      // against the replay that just moved them. The result is a sawtooth with
      // no exit, reported as "everywhere I move I get nudged back a few
      // inches": three steps forward, one back, forever.
      //
      // Live on the deployed box, per-snapshot:
      //   [PERF_WARNING] Physics Desync Detected {correctionDistance: 0.463,
      //     sustainedFrames: 920, ackInputSeq: 7810}
      //   [KernelMovementIntegration] reconciliation lock released
      //     {tick: 155611, replayedInputCount: 2}
      // 0.463 m ≈ the two in-flight inputs at 6 m/s, and the NUDGE — the
      // correction that arms is measured before those two inputs are replayed,
      // so it undoes 0.463 m of legitimate prediction on every single snapshot.
      //
      // A backlog of two is not an error. At 20 Hz input and 20 Hz snapshots
      // over real RTT it is the NORMAL state, so the correction loop must not
      // treat it as one. Taking the server's position as the replay base makes
      // the residual vanish by construction in exactly that case: the client
      // lands on server + the inputs the server has not simulated yet, which is
      // the definition of a correct prediction. The residual that remains is
      // the real one — the part prediction actually got wrong — and that is
      // what `positionError` should carry.
      //
      // `preserveRotation` stays: the client KEEPS its own yaw. The server
      // broadcasts rotation from the player's own input, so adopting it would
      // only copy back what the client sent a round trip ago, with a visible
      // camera snap on top of it.
      context.replicationSystem.applySnapshot(authoritative, {
        preservePosition: false,
        preserveRotation,
      });

      let after = localBinding.entity.getPosition();
      if (authoritative.transform) {
        const authoritativeY = authoritative.transform.position.y;
        if (Math.abs(authoritativeY - after.y) > 0.0001) {
          localBinding.entity.setPosition({
            x: after.x,
            y: authoritativeY,
            z: after.z,
          });
          after = localBinding.entity.getPosition();
        }
      }
      const runtime = context.movementState.get(localBinding.playerId) ?? {
        ...createMovementRuntimeState(context.tick),
        groundHeight: after.y,
        lastCorrectionTick: snapshot.tick,
      };

      // THE ADOPTION. Now that the replay base is the server's own position
      // (above), a client whose prediction cannot reach the server is already
      // placed there by the base — this branch is the guard for the case the
      // base cannot fix: prediction itself is broken (a wrong origin, a
      // collision disagreement), where re-simulating inputs from the wrong
      // place never converges however long the client waits.
      //
      // Observed from play before the spawn fix: a player stood still with
      // velocity 0 while the log produced, every single tick,
      // `DESYNC_CRITICAL` → `INPUT_REPLAY Starting replay` → `Correction
      // Applied` → `reconciliation lock enabled` — forever. Over 100 m apart
      // with the correction measured and then thrown away, which is a loop
      // with no exit: the client could not move and the warning never stopped.
      //
      // WHY A BIG NUMBER AND NOT `CORRECTION_THRESHOLD` (5 cm). Below it, snapping
      // would fight prediction over ordinary jitter and make the game feel sticky. Over
      // it, prediction is not "slightly wrong", it has failed — most often because the
      // client never adopted the server's spawn, in which case NO amount of input
      // replay finds the right answer, because the client's origin is wrong.
      if (authoritative.transform && correctionDistance > HARD_ADOPT_DISTANCE) {
        console.warn('[DESYNC_CRITICAL] Adopting the authoritative position; prediction could not reach it', {
          playerId: localBinding.playerId,
          tick: snapshot.tick,
          correctionDistance: correctionDistance.toFixed(2),
          from: { x: after.x.toFixed(2), y: after.y.toFixed(2), z: after.z.toFixed(2) },
          to: {
            x: authoritative.transform.position.x.toFixed(2),
            y: authoritative.transform.position.y.toFixed(2),
            z: authoritative.transform.position.z.toFixed(2),
          },
        });
        context.replicationSystem.applySnapshot(authoritative, {
          preservePosition: false,
          preserveRotation,
        });
        after = localBinding.entity.getPosition();
        // The error is now zero BY CONSTRUCTION rather than by decay, so the decay
        // timer is cleared instead of left to pull the client back toward the position
        // it was just moved off.
        runtime.positionError = { x: 0, y: 0, z: 0 };
        runtime.positionErrorDecayRemaining = 0;
        runtime.lastCorrectionTick = snapshot.tick;
        runtime.groundHeight = after.y;
      }

      if (correctionDistance > 100) {
        console.warn('[DESYNC_CRITICAL] Massive position correction!', {
          playerId: localBinding.playerId,
          tick: snapshot.tick,
          correctionDistance: correctionDistance.toFixed(2),
          clientPos: {
            x: after.x.toFixed(2),
            y: after.y.toFixed(2),
            z: after.z.toFixed(2),
          },
          serverPos: authoritative.transform ? {
            x: authoritative.transform.position.x.toFixed(2),
            y: authoritative.transform.position.y.toFixed(2),
            z: authoritative.transform.position.z.toFixed(2),
          } : null,
          clientVel: {
            x: runtime?.velocity?.x?.toFixed(2) ?? '?',
            y: runtime?.velocity?.y?.toFixed(2) ?? '?',
            z: runtime?.velocity?.z?.toFixed(2) ?? '?',
          },
          serverVel: authoritative.velocity ? {
            x: authoritative.velocity.x.toFixed(2),
            y: authoritative.velocity.y.toFixed(2),
            z: authoritative.velocity.z.toFixed(2),
          } : null,
        });
      }

      // ── THE ERROR IS MEASURED AFTER THE REPLAY, NOT BEFORE IT ────────────
      //
      // Positioning happens above (the server's position is the replay base) and
      // the replay below re-applies the inputs the server has not acknowledged,
      // so the client ends up where a correct prediction should be. The
      // residual to correct is what SURVIVES that — measuring it before the
      // replay counts the in-flight backlog as drift, and the correction
      // against a drift that is not there is the "nudged back a few inches"
      // the join report describes.
      //
      // A backlog of two un-acked inputs is not an error. At 20 Hz input and
      // 20 Hz snapshots over real RTT it is the normal state, and until this
      // split it was armed as `positionError` on every single snapshot —
      // `{correctionDistance: 0.463, sustainedFrames: 920, ackInputSeq: 7810}`
      // on the deployed box, 0.463 m ≈ the two in-flight inputs at 6 m/s.
      if (authoritative.velocity) {
        runtime.velocity = {
          x: authoritative.velocity.x,
          y: authoritative.velocity.y,
          z: authoritative.velocity.z,
        };
        const velMagnitude = Math.hypot(authoritative.velocity.x, authoritative.velocity.z);
        if (velMagnitude > 10) {
          console.log('[VEL_DEBUG] Massive velocity from server', {
            playerId: localBinding.playerId,
            velocity: {
              x: authoritative.velocity.x.toFixed(2),
              y: authoritative.velocity.y.toFixed(2),
              z: authoritative.velocity.z.toFixed(2),
            },
            magnitude: velMagnitude.toFixed(2),
          });
        }
      }

      if (context.authorityMode === 'remote') {
        runtime.jumpRequested = false;
        runtime.jumpBufferRemaining = 0;
        runtime.lastJumpImpulse = 0;
      }

      // Re-simulate from the authoritative base first (the replay below), then
      // measure what survives it — see `settledDistance`.
      context.applyAuthoritativeMovementState(runtime, authoritative, after);

      if (requiresPositionCorrection) {
        gameBus.emit('SMOOTHNESS_SAMPLE', {
          source: 'network_sync_local_reconciliation',
          playerId: localBinding.playerId,
          tick: snapshot.tick,
          correctionDistance,
          lerpFactor: 0.15,
          threshold: context.reconciliationThreshold,
        });
      }

      const ackSequence = resolveLastProcessedInputSequence(snapshot);
      const ackTick = resolveLastProcessedInputTick(snapshot);
      const remaining = pruneAcknowledgedInputs(
        context,
        localBinding.playerId,
        ackSequence,
        ackTick,
      );

      const MAX_REPLAY_INPUTS = 120;
      const replayCount = Math.min(remaining.length, MAX_REPLAY_INPUTS);

      if (remaining.length > 0) {
        if (remaining.length > MAX_REPLAY_INPUTS) {
          console.warn('[INPUT_REPLAY] Input buffer overflowed!', {
            playerId: localBinding.playerId,
            tick: snapshot.tick,
            pendingInputCount: remaining.length,
            maxAllowed: MAX_REPLAY_INPUTS,
            dropped: remaining.length - MAX_REPLAY_INPUTS,
            ackSequence,
            ackTick,
          });
        }

        console.log('[INPUT_REPLAY] Starting replay', {
          playerId: localBinding.playerId,
          tick: snapshot.tick,
          pendingInputCount: replayCount,
          totalBuffered: remaining.length,
          ackSequence,
          ackTick,
        });
      }

      for (let i = 0; i < replayCount; i += 1) {
        applyInput({
          binding: localBinding,
          input: remaining[i].input,
          dt: context.fixedStep,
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
      }

      if (remaining.length > 0) {
        const posAfterReplay = localBinding.entity.getPosition();
        console.log('[INPUT_REPLAY] Replay complete', {
          playerId: localBinding.playerId,
          replayed: replayCount,
          overflowed: remaining.length > MAX_REPLAY_INPUTS,
          positionAfter: {
            x: posAfterReplay.x.toFixed(3),
            y: posAfterReplay.y.toFixed(3),
            z: posAfterReplay.z.toFixed(3),
          },
        });
      }

      // ── THE RESIDUAL, TARGETED AT THE RE-SIMULATED POSITION ────────────
      //
      // The replay above re-simulated the un-acked inputs from the server's
      // position, so `settled` is where the client SHOULD be: the server's
      // truth plus what the server has not simulated yet. The correction is
      // the move from where the client actually was (`before`) to there, and
      // measuring that — rather than the distance to the server alone — is
      // the whole fix:
      //
      //   · the distance to the server includes the in-flight backlog, which
      //     over real RTT is two inputs ≈ 0.46 m of ordinary round-trip lag,
      //     armed as `positionError` on every snapshot and decayed back —
      //     the "nudged back a few inches" the join report describes;
      //   · the move to the re-simulated position is zero by construction when
      //     prediction is working, because the client is already standing on
      //     the result of exactly that simulation.
      //
      // The entity is put back to `before` so the DECAY applies the correction
      // over `POSITION_ERROR_DECAY_MS`, exactly as before — the target changed,
      // not the smoothness. Y is kept from the re-simulation: vertical is
      // snapped, never decayed.
      const settled = localBinding.entity.getPosition();
      const correctionX = settled.x - before.x;
      const correctionZ = settled.z - before.z;
      const settledDistance = Math.hypot(correctionX, correctionZ);

      if (settledDistance > context.reconciliationThreshold) {
        const authoritativePos = authoritative.transform ? authoritative.transform.position : settled;
        const split = splitCorrectionDelta(correctionX, 0, correctionZ);
        // NOTHING IS ARMED. The re-simulation above IS the correction: it
        // placed the entity on the server's position and re-applied the inputs
        // the server has not acknowledged, so the entity now stands where the
        // client should be.
        //
        // The previous version moved the entity back to `before` here and armed
        // this vector for the decay instead — which undid the re-simulation it
        // had just performed, on every snapshot. The character trailed the
        // server further and further while walking: measured live on the box,
        // the entity advanced 0.28 m/s against the server's 2.2 m/s, and the
        // gap grew 0 → 49 m over 25 s. The replayed inputs and the correction
        // were both aimed at a position the entity was put back off.
        //
        // WHY THERE IS NO SNAP TO FEAR. `settledDistance` is not the distance
        // to the server; it is the distance between where the client had
        // simulated itself and where that same simulation lands when started
        // from the server's truth. When prediction is working those are the
        // same point, so there is nothing to feel. A non-zero value is a real
        // divergence — a collision disagreement, a stale input, a wrong origin
        // — and for those, placing the body on the truth is the correction the
        // report asked for, not a cosmetic jitter.
        //
        // Y is not decayed here either (and never was): the authoritative
        // transform's Y arrives with the replay base, so the ground is exact.
        runtime.positionError = { x: 0, y: 0, z: 0 };
        runtime.positionErrorDecayRemaining = 0;
        runtime.lastReconciliationTime = Engine.time.now();
        console.log('[INPUT_REPLAY] Correction Applied', {
          playerId: localBinding.playerId,
          // What the snapshot found the client holding — the distance to the
          // server, in-flight backlog included. Reported for the record: this
          // is the number the old code corrected against, and in the normal
          // case it is round-trip lag, not an error.
          correctionDistance,
          // How far the re-simulation moved the body, and what this correction
          // actually was. Zero while prediction is working.
          settledDistance,
          // Axis split: `planar` vs `vertical` decides between a prediction
          // drift and a ground disagreement. `vertical` keeps its sign —
          // negative means the server holds the player LOWER than prediction.
          planar: split.planar,
          vertical: split.vertical,
          clientY: settled.y,
          serverY: authoritativePos.y,
          airborne: runtime.isAirborne,
          errorVector: { x: '0.0000', y: '0.0000', z: '0.0000' },
          decayMs: 0,
          replayBase: 'server_position',
          pendingInputCount: replayCount,
          applied: 'resimulated',
        });
      } else {
        runtime.positionError = { x: 0, y: 0, z: 0 };
        runtime.positionErrorDecayRemaining = 0;
        // Below the threshold there is nothing to correct, so the entity stays
        // where the re-simulation put it — which is within
        // `CLIENT_CORRECTION_THRESHOLD` of where it was.
      }

      // The warning and the streak follow the RESIDUAL, not the backlog. This
      // is what silences the permanent `[PERF_WARNING] Physics Desync
      // Detected` on a healthy join: the backlog is ordinary, the residual is
      // not there.
      runtime.lastCorrectionDistance = settledDistance;
      runtime.lastCorrectionTick = snapshot.tick;
      runtime.sustainedHighDriftFrames = settledDistance >= LOCAL_DESYNC_WARNING_DISTANCE
        ? runtime.sustainedHighDriftFrames + 1
        : 0;

      context.movementState.set(localBinding.playerId, runtime);

      if (
        runtime.sustainedHighDriftFrames >= LOCAL_DESYNC_WARNING_STREAK
        && runtime.sustainedHighDriftFrames % LOCAL_DESYNC_WARNING_STREAK === 0
      ) {
        console.warn('[PERF_WARNING] Physics Desync Detected', {
          playerId: localBinding.playerId,
          tick: snapshot.tick,
          // What survived the replay. The backlog the snapshot arrived with is
          // `settledDistance`'s partner, logged alongside it as
          // `backlogBeforeReplay` below, so a real drift is still visible and
          // normal round-trip lag still is not.
          correctionDistance: settledDistance,
          backlogBeforeReplay: correctionDistance,
          threshold: context.reconciliationThreshold,
          lerpFactor: 0.15,
          ackInputSeq: resolveLastProcessedInputSequence(snapshot),
          lastProcessedInput: resolveLastProcessedInputSequence(snapshot),
          lastProcessedInputTick: resolveLastProcessedInputTick(snapshot),
          sustainedFrames: runtime.sustainedHighDriftFrames,
        });
      }

      if (requiresPositionCorrection) {
        gameBus.emit('RECONCILIATION_END', {
          playerId: localBinding.playerId,
          tick: snapshot.tick,
          replayedInputCount: remaining.length,
          timestamp: Engine.time.now(),
        });
      }

      appliedIds.push(authoritative.entityId);
      gameBus.emit('ENTITY_RECONCILED', {
        playerId: localBinding.playerId,
        entityId: authoritative.entityId,
        tick: snapshot.tick,
        correctionDistance: runtime.lastCorrectionDistance,
        authoritativePosition: after,
      });
    }
  }

  if (appliedIds.length > 0) {
    gameBus.emit('replicationSnapshotApplied', {
      tick: snapshot.tick,
      entityIds: appliedIds,
    });
  }
}
