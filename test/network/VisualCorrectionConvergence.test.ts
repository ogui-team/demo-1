/**
 * THE FROZEN CORRECTION DISTANCE.
 *
 * From a two-client playtest on `aurelia_frontier`: `[PERF_WARNING] Physics
 * Desync Detected` repeating for the whole session with `correctionDistance`
 * pinned at ~2.2 against a threshold of 0.05, while client and server
 * disagreed about where the player stood by the width of the spawn ring
 * (client at the zone centre, server on a 3 m ring around it — measured at
 * 3.000 m, pure XZ, ΔY = 0).
 *
 * The machinery that is supposed to close that gap:
 *
 *   `applyAuthoritativeSnapshot` arms `runtime.positionError` to
 *   `authoritativePos - clientPos` and sets `positionErrorDecayRemaining` to
 *   `CLIENT_POSITION_ERROR_DECAY_MS` (100 ms) — `NetworkSyncReconciliation.ts`
 *   — and then, once per frame, `updateNetworkSyncSystem` calls
 *   `applyPositionErrorDecay`, which walks 10 % of the residual toward zero
 *   per frame, capped at 0.1 m, and writes the result onto the entity.
 *   That step size is deliberately independent of `dt`: it moves 0.1 m on the
 *   very first frame regardless of how long the frame was.
 *
 * So a 2.2 m residual should be gone in well under a second. In play it did
 * not move by more than 0.4 mm across eight consecutive snapshots.
 *
 * This harness is the arbiter. It drives the REAL `applyAuthoritativeSnapshot`
 * and the REAL `updateNetworkSyncSystem` — the production call,
 * `NetworkSyncSystemImplCore.update`, which owns the decay AND the prediction
 * step — over snapshot/frame cycles at production cadence, and measures the
 * same quantity the warning logs.
 *
 * What it establishes, by A/B against an otherwise identical harness:
 *
 *   1. Armed exactly as reported: `positionError = (3, 0, 0)`, a live 100 ms
 *      window, `preservePosition: true` (the entity is NOT snapped), and
 *      `sustainedHighDriftFrames` already counting.
 *   2. Collapses 3 m below the threshold in ~1 s on its own.
 *   3. Does NOT converge when `visualCorrectionEnabled` is false — and this is
 *      the reported symptom reproduced end to end: the residual still armed,
 *      the warning still firing on its 8-frame streak, and `correctionDistance`
 *      sitting at 3.0 for all 30 snapshots. Tests 2 and 3 differ in that one
 *      boolean and nothing else, which is what makes 2 load-bearing.
 *   4. Converges with an input queue the server never acks, i.e. with
 *      `[INPUT_REPLAY] Starting replay` running on every snapshot. Prediction
 *      runs AFTER the decay in the same frame, so an `applyInput` that
 *      re-derived an absolute position instead of starting from the current
 *      one would silently undo the correction every frame. It does not.
 *   5. Converges through a solid wall, using the real
 *      `CollisionAuthoritySystem.resolveMovement`. This closes the last
 *      unmodelled writer in the chain: `resolveMovement` only ever REFUSES a
 *      step (`CollisionAuthoritySystem.ts:1005`, `:1017`, `:1106`) or nudges
 *      away from an enemy (`:1143`); it has no path that puts a body back
 *      where it came from. And the decay never asks collision at all, so it
 *      walks the correction straight through the geometry.
 *
 * THE ANSWER — test 3 above is the reproduction.
 * ---------------------------------------------
 * `ClientWorldRuntimeCoordinator.debugVisualCorrectionEnabled` was `false`:
 * committed that way in c3a7d3f (2026-05-20, a documentation commit) and never
 * deliberately toggled since. Its sibling `debugLocalReconciliationEnabled` was
 * flipped to `true` in c5d1ca7 (2026-09-13) with a comment asserting "Default
 * ON … without it, the local player's position is never corrected from server
 * snapshots". That comment describes precisely the failure that the OTHER flag
 * being false produces: arming without applying.
 *
 * So they are one switch that was split into two fields. One decides whether
 * the snapshot ARMS `positionError` and warns about the drift; the other
 * decides whether anything ever applies it. With the second false, the first
 * half runs forever and the second never starts — which is why the log looked
 * like a system trying and failing when no attempt was being made at all.
 *
 * Guard: `test/client/engine/runtime/ClientWorldRuntimeCoordinator.visualCorrectionDefault.test.ts`
 * pins the two defaults as a pair.
 *
 * WHAT THIS DOES NOT EXPLAIN. The flag accounts for the FREEZE, not the
 * magnitude. The spawn probe put client and server 3.000 m apart; the log said
 * 2.200. Something still moves one side ~0.8 m off the documented pair —
 * spawn resolution / a walkability nudge — and the dead correction is the
 * reason that offset never closes. The 0.8 m is a separate, still-open
 * question, and fixing the flag does not answer it.
 */
import { Entity } from '../../client/src/1-kernel/core/Entity'
import { ReplicationSystem } from '../../client/src/3-network/network/ReplicationSystem'
import { CollisionAuthoritySystem } from '../../client/src/3-network/network/CollisionAuthoritySystem'
import { applyAuthoritativeSnapshot } from '../../client/src/3-network/network/NetworkSyncReconciliation'
import { updateNetworkSyncSystem } from '../../client/src/3-network/network/NetworkSyncSystemRuntime'
import { applyAuthoritativeMovementState } from '../../client/src/3-network/network/NetworkSyncMovementState'
import { applyPositionErrorDecay } from '../../client/src/3-network/network/NetworkSyncVisualCorrection'
import { applyLiveLocalInput } from '../../client/src/3-network/network/NetworkSyncRuntime'
import {
  createMovementRuntimeState,
  parseStatusMovementModifier,
  resolveStatusMovementModifier,
} from '../../client/src/3-network/network/NetworkMovementPrediction'
import { setStatusMovementModifier } from '../../client/src/3-network/network/NetworkSyncDebug'
import { createResolvedMovementTuningConfig } from '../../client/src/3-network/network/MovementTuningConfig'
import { PHYSICS_CONSTANTS } from '../../client/src/PhysicsConstants'
import type { NetworkSnapshot } from '../../client/src/3-network/network/NetworkRuntimeContracts'

const PLAYER_ID = 'player-1'
const NETWORK_ID = 'net-1'
const DT = 1 / 60
const SEPARATION = 3

interface V3 {
  x: number
  y: number
  z: number
}

/** The zone centre — where `resolveMultiplayerDefaultSpawn` puts the client. */
const CLIENT_SPAWN: V3 = { x: 175, y: 3.9, z: 128 }
/** The server's point on the 3 m spawn ring. */
const SERVER_SPAWN: V3 = { x: 178, y: 3.9, z: 128 }

const SNAPSHOT_INTERVAL_FRAMES = 3 // 60 fps client, 20 Hz snapshots
const SNAPSHOT_COUNT = 30
const TOTAL_FRAMES = SNAPSHOT_INTERVAL_FRAMES * SNAPSHOT_COUNT // 90 ≈ 1.5 s

interface Harness {
  context: any
  entity: Entity
  server: V3
  /** The exact quantity `[PERF_WARNING] Physics Desync Detected` logs. */
  correctionDistance: () => number
}

function createHarness(
  options: {
    visualCorrectionEnabled?: boolean
    collisionResolver?: ((context: any) => V3) | null
    spawns?: { client: V3; server: V3 }
    collisionRadius?: number
  } = {},
): Harness {
  const client = options.spawns?.client ?? CLIENT_SPAWN
  const server = options.spawns?.server ?? SERVER_SPAWN

  const entity = new Entity('local-1', 'player', {
    position: { ...client },
    rotation: { x: 0, y: 0, z: 0 },
  })

  const binding = {
    playerId: PLAYER_ID,
    entity,
    movementSpeed: 6,
    acceleration: 40,
    collisionRadius: options.collisionRadius ?? 0.8,
    networkEntityId: NETWORK_ID,
  }

  const replication = new ReplicationSystem()
  replication.registerBinding(NETWORK_ID, { entity, mode: 'authoritative' })

  const movementState = new Map()
  const seededRuntime = createMovementRuntimeState(0)
  seededRuntime.groundHeight = client.y
  movementState.set(PLAYER_ID, seededRuntime)

  const context: any = {
    // ── identity ──
    localPlayerId: PLAYER_ID,
    networkManager: {
      getLocalPlayerId: () => PLAYER_ID,
      getNetworkEntityId: () => NETWORK_ID,
    },
    networkEntityIdsByPlayer: new Map([[PLAYER_ID, NETWORK_ID]]),
    bindings: new Map([[PLAYER_ID, binding]]),
    entityManager: { getEntities: () => [] },
    replicationSystem: replication,
    spatialPartition: { updateEntry: () => {} },

    // ── snapshot path ports ──
    processPendingAuthorityBindings: () => {},
    isSnapshotDataComplete: () => true,
    queuePendingAuthorityBinding: () => {},
    bindLocalPlayer: () => {},
    hasEmittedFullSyncData: true,

    // ── modes and gates ──
    authorityMode: 'remote',
    predictionEnabled: true,
    remotePredictionMode: 'full',
    localReconciliationEnabled: true,
    visualCorrectionEnabled: options.visualCorrectionEnabled ?? true,
    reconciliationOverrideEnabled: false,
    reconciliationThreshold: PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,

    // ── tick bookkeeping ──
    tick: 0,
    fixedStep: DT,
    fixedAccumulator: 0,
    localStepAccumulator: 0,
    lastAppliedSnapshotTick: null,
    lastLocalSnapshotTick: null,
    lastServerTick: 0,

    // ── state stores ──
    movementState,
    liveInputs: new Map([[PLAYER_ID, { yaw: 0, pitch: 0 }]]),
    pendingInputs: new Map(),
    pendingMovementIntent: new Map(),
    movementFeelDebugConfigs: new Map(),
    resolvedMovementTuningScratch: createResolvedMovementTuningConfig(),
    movementDebugState: {},
    statusMovementModifiers: new Map(),
    derivedStatusMovementModifiers: new Map(),
    debugStatusMovementModifiers: new Map(),
    authoritativeInputQueue: [],
    lastProcessedInputSeq: new Map(),

    // Production registers `ClientWorldRuntimeCoordinator.resolveLocalMovement`
    // here, which forwards to `CollisionAuthoritySystem.resolveMovement`. It is
    // consulted inside `applyInput`, i.e. AFTER `applyPositionErrorDecay` has
    // already written the entity — the last writer of the frame.
    collisionResolver: options.collisionResolver ?? null,

    // ── the real implementations under test ──
    parseStatusMovementModifier,
    applyAuthoritativeMovementState,
    applyAuthoritativeSnapshot: (snapshot: NetworkSnapshot) => applyAuthoritativeSnapshot(context, snapshot),
    applyPositionErrorDecay: (dt: number) => applyPositionErrorDecay(context, dt),
    applyLiveLocalInput: (dt: number) => applyLiveLocalInput(context, dt),
    ensureLocalPlayerBinding: () => PLAYER_ID,
    flushPendingNetworkMappings: () => {},
    resolveStatusMovementModifier: (playerId: string) => resolveStatusMovementModifier(
      playerId,
      context.statusMovementModifiers,
      context.derivedStatusMovementModifiers,
      context.debugStatusMovementModifiers,
    ),
  }
  // Real, because `applyAuthoritativeSnapshot` writes the server's status
  // modifier and `applyInput` reads it back.
  context.setStatusMovementModifier = (playerId: string, modifier: any) => {
    setStatusMovementModifier(context, playerId, modifier)
  }

  return {
    context,
    entity,
    server,
    correctionDistance: () => {
      const position = entity.getPosition()
      return Math.hypot(
        server.x - position.x,
        server.y - position.y,
        server.z - position.z,
      )
    },
  }
}

/**
 * `ack` prunes nothing when it does not advance, so every queued input is
 * replayed on every snapshot — the `[INPUT_REPLAY] Starting replay` path.
 */
function makeSnapshot(harness: Harness, tick: number, ack?: number): NetworkSnapshot {
  return {
    tick,
    timestamp: (tick * 1000) / 60,
    ackInputSeq: ack ?? 0,
    lastProcessedInput: ack,
    entities: [
      {
        entityId: NETWORK_ID,
        tick,
        transform: {
          position: { ...harness.server },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        velocity: { x: 0, y: 0, z: 0 },
        replicated: {
          isPlayerControlled: true,
          moveSpeed: 6,
          health: 100,
          maxHealth: 100,
          movementState: { isGrounded: true, isAirborne: false, isCrouching: false },
        },
      },
    ],
  }
}

/** Snapshot, then the frames until the next one — production cadence. */
function runCycles(
  harness: Harness,
  snapshots: number,
  options: { ack?: boolean; queueIdleInputs?: boolean } = {},
): number[] {
  const distances: number[] = []
  let tick = 0
  for (let snapshotIndex = 0; snapshotIndex < snapshots; snapshotIndex += 1) {
    tick += 1
    harness.context.applyAuthoritativeSnapshot(
      makeSnapshot(harness, tick, options.ack === false ? undefined : tick),
    )
    distances.push(harness.correctionDistance())
    for (let frame = 0; frame < SNAPSHOT_INTERVAL_FRAMES; frame += 1) {
      if (options.queueIdleInputs) {
        // A standing player still produces input commands; the server acks
        // nothing, so `pruneAcknowledgedInputs` keeps them all.
        harness.context.pendingInputs.set(PLAYER_ID, [
          ...(harness.context.pendingInputs.get(PLAYER_ID) ?? []),
          {
            playerId: PLAYER_ID,
            seq: tick * SNAPSHOT_INTERVAL_FRAMES + frame,
            tick,
            timestamp: tick * 16,
            input: { yaw: 0, pitch: 0 },
          },
        ])
      }
      updateNetworkSyncSystem(harness.context, DT)
    }
  }
  return distances
}

/**
 * Shrinks on every snapshot while the residual is still reportable, then
 * plateaus below the threshold: once `correctionDistance` drops inside
 * `CLIENT_CORRECTION_THRESHOLD`, `requiresPositionCorrection` is false, the
 * error is zeroed and the decay window is closed. That plateau is the
 * converged state, not a stall — which is exactly the difference between this
 * and the production log, where the residual sat at 2.2 forever.
 */
function expectConvergence(distances: number[]): void {
  const threshold = PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD
  expect(distances[0]).toBeCloseTo(SEPARATION, 6)
  for (let index = 1; index < distances.length; index += 1) {
    if (distances[index - 1] >= threshold) {
      expect(distances[index]).toBeLessThan(distances[index - 1])
    } else {
      expect(distances[index]).toBeCloseTo(distances[index - 1], 9)
    }
  }
}

function perfWarnings(warnSpy: ReturnType<typeof vi.spyOn>): any[][] {
  return warnSpy.mock.calls.filter(
    ([message]) => message === '[PERF_WARNING] Physics Desync Detected',
  )
}

describe('visual correction converges the armed position error', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    // The real code logs ~10 lines per snapshot; the warning below is the one
    // line worth keeping in the run output.
    vi.spyOn(console, 'log').mockImplementation(() => {})
    warnSpy = vi.spyOn(console, 'warn')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('arms the error exactly as the warning reports it', () => {
    const harness = createHarness()
    expect(harness.correctionDistance()).toBeCloseTo(SEPARATION, 6)

    harness.context.applyAuthoritativeSnapshot(makeSnapshot(harness, 1, 1))

    const runtime = harness.context.movementState.get(PLAYER_ID)
    // The residual is `authoritative - client`, horizontal only, with a live
    // 100 ms decay window. y is deliberately zeroed by the arming code.
    expect(runtime.positionError.x).toBeCloseTo(SEPARATION, 6)
    expect(runtime.positionError.y).toBe(0)
    expect(runtime.positionError.z).toBe(0)
    expect(runtime.positionErrorDecayRemaining).toBe(
      PHYSICS_CONSTANTS.CLIENT_POSITION_ERROR_DECAY_MS,
    )
    // The entity is preserved, not snapped — `preservePosition: true`.
    expect(harness.correctionDistance()).toBeCloseTo(SEPARATION, 6)
    // And this is the state the warning is about.
    expect(runtime.sustainedHighDriftFrames).toBeGreaterThanOrEqual(1)
    expect(runtime.lastCorrectionDistance).toBeCloseTo(SEPARATION, 6)
  })

  it('collapses a 3 m residual below the correction threshold', () => {
    const harness = createHarness()
    const distances = runCycles(harness, SNAPSHOT_COUNT)

    expectConvergence(distances)
    expect(harness.correctionDistance()).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )

    // Converged means the warning condition is over: the drift streak resets
    // as soon as a snapshot lands inside 0.35 m.
    const runtime = harness.context.movementState.get(PLAYER_ID)
    expect(runtime.sustainedHighDriftFrames).toBe(0)
    expect(runtime.positionErrorDecayRemaining).toBe(0)

    // …and it really did warn on the way down, then stop. The full lifecycle,
    // not just the half the production log showed.
    expect(perfWarnings(warnSpy).length).toBe(1)
    expect(warnSpy).toHaveBeenCalledWith(
      '[PERF_WARNING] Physics Desync Detected',
      expect.objectContaining({ threshold: PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD }),
    )
  })

  it('does not converge when visual correction is off — reproduces the reported symptom', () => {
    const harness = createHarness({ visualCorrectionEnabled: false })
    const distances = runCycles(harness, SNAPSHOT_COUNT)

    // Reconciliation still ARMED the error (it cannot know the gate is shut),
    // so the warning still fires — the residual simply never moves. Reported
    // symptom end to end: a constant `correctionDistance`, a repeating
    // `[PERF_WARNING] Physics Desync Detected`, and an entity that never gets
    // within a metre of where the server says it is.
    const runtime = harness.context.movementState.get(PLAYER_ID)
    expect(runtime.positionErrorDecayRemaining).toBe(
      PHYSICS_CONSTANTS.CLIENT_POSITION_ERROR_DECAY_MS,
    )
    expect(runtime.sustainedHighDriftFrames).toBe(SNAPSHOT_COUNT)
    expect(distances[0]).toBeCloseTo(SEPARATION, 6)
    expect(harness.correctionDistance()).toBeCloseTo(SEPARATION, 6)
    expect(warnSpy).toHaveBeenCalledWith(
      '[PERF_WARNING] Physics Desync Detected',
      expect.objectContaining({
        correctionDistance: SEPARATION,
        threshold: PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
        sustainedFrames: 8,
      }),
    )
    expect(perfWarnings(warnSpy).length).toBe(Math.floor(SNAPSHOT_COUNT / 8))
  })

  it('converges even when the input queue is never acked and replayed every snapshot', () => {
    const harness = createHarness()
    const distances = runCycles(harness, SNAPSHOT_COUNT, {
      ack: false,
      queueIdleInputs: true,
    })

    // The replay really ran — `pruneAcknowledgedInputs` found nothing to drop.
    expect(harness.context.pendingInputs.get(PLAYER_ID).length).toBe(TOTAL_FRAMES)

    expectConvergence(distances)
    expect(harness.correctionDistance()).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )
  })

  it('converges through a wall — the real collision resolver never reverts a correction', () => {
    // `freeplay_test` ships a north wall spanning z 13.5–14.5 on a floor whose
    // top is y 0 (see `CollisionAuthoritySystem.test.ts`). A standing capsule
    // rests at CENTRE y 1.0 (floor top + `PLAYER_STANDING_HALF_HEIGHT` — the
    // same stance server, camera and avatar use; this scenario stood at 0.8,
    // the old prediction-only half-height). Stand the client at z 13.0 and put
    // the server at z 16.0, so the correction has to walk the body through
    // 1 m of solid masonry.
    const collision = new CollisionAuthoritySystem()
    const STANDING_CAPSULE_HEIGHT = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT * 2
    const client = { x: 2, y: 1, z: 13 }
    const server = { x: 2, y: 1, z: 16 }

    // The wall really is between them, and the client really is clear of it.
    expect(collision.isPositionValid(client, 0.4, { height: STANDING_CAPSULE_HEIGHT })).toBe(true)
    expect(collision.isPositionValid({ ...client, z: 14 }, 0.4, { height: STANDING_CAPSULE_HEIGHT })).toBe(false)
    // The resolver REFUSES the step rather than sliding past or pushing the
    // body back out: `resolveMovement` has no path that moves a body against
    // the direction it was asked to go.
    expect(
      collision.resolveMovement(client, { x: 0, y: 0, z: 0.6 }, 0.4, { height: STANDING_CAPSULE_HEIGHT }).z,
    ).toBe(0)

    const harness = createHarness({
      spawns: { client, server },
      collisionRadius: 0.4,
      collisionResolver: (movement) => collision.resolveMovement(
        movement.currentPosition,
        movement.desiredMovement,
        movement.radius,
        { height: movement.height },
      ),
    })

    const distances = runCycles(harness, SNAPSHOT_COUNT)

    // Prediction was genuinely blocked by the wall — the resolver refused the
    // step rather than sliding or depenetrating, which is all it can do.
    // The correction does not care: `applyPositionErrorDecay` never consults
    // collision, so it walks the body through and closes the gap anyway.
    expectConvergence(distances)

    // It got THROUGH: past the far face of the wall (z 14.5), which is only
    // reachable because the decay writes the entity without asking collision.
    // It stops at the threshold rather than at the exact target — 3.8 cm short
    // — which is the converged plateau, not a stall.
    expect(harness.entity.getPosition().z).toBeGreaterThan(14.5)
    expect(harness.entity.getPosition().z).toBeCloseTo(server.z, 1)
    expect(harness.correctionDistance()).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )
  })
})
