// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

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
  applyInput,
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

    // M1: server clock offset (set by applyAuthoritativeSnapshot)
    serverClockOffsetMs: 0,
    updateServerClockOffset: (serverTimestamp: number) => {
      context.serverClockOffsetMs = serverTimestamp - Date.now();
    },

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
 *
 * `velocity` is a parameter because a WALKING player's snapshot carries their
 * velocity, and the reconciliation copies it into the movement runtime before
 * replaying: a snapshot that says "at rest" replays the pending inputs from a
 * standstill, which is the "server holds the player still" case and not the
 * healthy one.
 */
function makeSnapshot(
  harness: Harness,
  tick: number,
  ack?: number,
  velocity: V3 = { x: 0, y: 0, z: 0 },
): NetworkSnapshot {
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
        velocity,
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
    ([message]: unknown[]) => message === '[PERF_WARNING] Physics Desync Detected',
  )
}

describe('the correction is applied by re-simulating from the server position', () => {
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

  it('closes a 3 m disagreement on the first snapshot', () => {
    const harness = createHarness()
    expect(harness.correctionDistance()).toBeCloseTo(SEPARATION, 6)

    harness.context.applyAuthoritativeSnapshot(makeSnapshot(harness, 1, 1))

    const runtime = harness.context.movementState.get(PLAYER_ID)
    // On the server's position, immediately — the replay base is the server's
    // transform, so the entity is already standing on the truth.
    expect(harness.correctionDistance()).toBeCloseTo(0, 6)
    // Nothing is armed and no decay window is open: the correction has been
    // applied, not scheduled.
    expect(runtime.positionError.x).toBe(0)
    expect(runtime.positionError.z).toBe(0)
    expect(runtime.positionErrorDecayRemaining).toBe(0)
    // The residual the snapshot reported is the distance the body actually
    // moved, which is what the warning now logs.
    expect(runtime.lastCorrectionDistance).toBeCloseTo(SEPARATION, 6)
    // One snapshot of drift, and that is the whole story: the next snapshot
    // finds the body on the truth and the streak resets to zero. The warning
    // needs a STREAK of eight (`LOCAL_DESYNC_WARNING_STREAK`), so a single
    // corrected divergence warns about nothing — which is the point. The old
    // mechanism warned forever because its residual never reached zero.
    expect(runtime.sustainedHighDriftFrames).toBe(1)
    expect(perfWarnings(warnSpy).length).toBe(0)
  })

  it('stays closed across further snapshots', () => {
    const harness = createHarness()
    const distances = runCycles(harness, SNAPSHOT_COUNT)

    // The body is placed on the truth at the first snapshot and held there by
    // the ones after it: the plateau is the converged state, reached at once.
    for (const distance of distances) {
      expect(distance).toBeLessThan(PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD)
    }
    expect(harness.correctionDistance()).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )

    // …and after the first snapshot's single streak the warning condition is
    // over: a corrected divergence warns about nothing.
    const runtime = harness.context.movementState.get(PLAYER_ID)
    expect(runtime.sustainedHighDriftFrames).toBe(0)
    expect(runtime.positionErrorDecayRemaining).toBe(0)
    expect(perfWarnings(warnSpy).length).toBe(0)
  })

  it('converges with visual correction OFF — the re-simulation no longer depends on the decay', () => {
    // The old suite's counterpart to this case was the reported symptom itself:
    // with `visualCorrectionEnabled: false` the error was armed and nothing
    // applied it, so the residual sat at 2.2 m forever. The decay is no longer
    // what applies the correction, so the gate cannot strand it any more.
    const harness = createHarness({ visualCorrectionEnabled: false })

    harness.context.applyAuthoritativeSnapshot(makeSnapshot(harness, 1, 1))
    expect(harness.correctionDistance()).toBeCloseTo(0, 6)

    const distances = runCycles(harness, SNAPSHOT_COUNT)
    for (const distance of distances) {
      expect(distance).toBeLessThan(PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD)
    }
    const runtime = harness.context.movementState.get(PLAYER_ID)
    expect(runtime.lastCorrectionDistance).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )
  })

  it('converges even when the input queue is never acked and replayed every snapshot', () => {
    const harness = createHarness()
    const distances = runCycles(harness, SNAPSHOT_COUNT, {
      ack: false,
      queueIdleInputs: true,
    })

    // The replay really ran — `pruneAcknowledgedInputs` found nothing to drop.
    expect(harness.context.pendingInputs.get(PLAYER_ID).length).toBe(TOTAL_FRAMES)

    // Idle inputs move nothing, so the replayed queue is a no-op and the body is
    // still placed on the truth every snapshot.
    for (const distance of distances) {
      expect(distance).toBeLessThan(PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD)
    }
  })

  it("correction through a wall lands the body on the server's side", () => {
    // `freeplay_test` ships a north wall spanning z 13.5–14.5 on a floor whose
    // top is y 0 (see `CollisionAuthoritySystem.test.ts`). A standing capsule
    // rests at CENTRE y 1.0 (floor top + `PLAYER_STANDING_HALF_HEIGHT` — the
    // same stance server, camera and avatar use; this scenario stood at 0.8,
    // the old prediction-only half-height). Stand the client at z 13.0 and put
    // the server at z 16.0, so the correction has to cross 1 m of solid masonry.

    const client = { x: 0, y: 1, z: 13 }
    const server = { x: 0, y: 1, z: 16 }
    // The standing capsule, total height — the capsule the collision system
    // is asked about, not the half height the entity stands at.
    const STANDING_CAPSULE_HEIGHT = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT * 2
    const collision = new CollisionAuthoritySystem()

    // The wall really is between them, and the client really is clear of it.
    expect(collision.isPositionValid(client, 0.4, { height: STANDING_CAPSULE_HEIGHT })).toBe(true)
    expect(collision.isPositionValid({ ...client, z: 14 }, 0.4, { height: STANDING_CAPSULE_HEIGHT })).toBe(false)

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

    // The body is placed on the server's position — past the far face of the
    // wall (z 14.5) — because the replay base is the server's transform and
    // nothing between it and the entity asks collision whether the move was
    // allowed. Same outcome the decay produced, one snapshot sooner.
    for (const distance of distances) {
      expect(distance).toBeLessThan(PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD)
    }
    expect(harness.entity.getPosition().z).toBeGreaterThan(14.5)
    expect(harness.entity.getPosition().z).toBeCloseTo(server.z, 6)
  })
})

/**
 * THE IN-FLIGHT BACKLOG IS NOT DRIFT.
 *
 * Live on the deployed box, a real client joining the shared frontier and
 * walking:
 *
 *   [PERF_WARNING] Physics Desync Detected {correctionDistance: 0.463088949265323,
 *     threshold: 0.05, ackInputSeq: 7810, sustainedFrames: 920}
 *   [KernelMovementIntegration] reconciliation lock released
 *     {replayedInputCount: 2, tick: 155611}
 *
 * …and the player's own words: "everywhere i move i get nudged back a few
 * inches .. so when i take three steps forwards, it nudges me back one".
 *
 * Two un-acked inputs at 6 m/s is 0.46 m — the reported `correctionDistance`
 * exactly. It is ordinary round-trip lag: the client has predicted two inputs
 * the server has not simulated yet, which is the definition of prediction
 * working. The correction was nonetheless measured against the server's
 * position, armed as `positionError`, and decayed back — against the same two
 * inputs being replayed in the same frame.
 *
 * The replay must start from the SERVER's position so that the backlog
 * cancels out instead of being corrected, and the residual must be measured as
 * the move to the re-simulated position. These tests pin that.
 */
describe('the in-flight backlog is not corrected', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    warnSpy = vi.spyOn(console, 'warn')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** Forward input, yaw 0 — the same shape `MultiplayerRuntimeCoordinator` sends. */
  const forwardInput = { forward: true, yaw: 0, pitch: 0 }

  /**
   * A client holding `inputCount` un-acked forward inputs, standing exactly
   * where that prediction puts it: the server's position plus the movement
   * those inputs have already produced locally.
   *
   * The warm-up matters: `applyInput` accelerates from rest at 40 m/s², so the
   * first inputs move a fraction of a centimetre and a "backlog" built from
   * them is not one. Ten inputs reach the 6 m/s walking speed; the client is
   * then put back on the server's position and only the `inputCount` pending
   * inputs are applied, so its standing offset IS the backlog.
   */
  function createBacklogHarness(inputCount: number) {
    const harness = createHarness({ spawns: { client: SERVER_SPAWN, server: SERVER_SPAWN } })
    for (let index = 0; index < 10; index += 1) {
      applyInputForTest(harness, forwardInput)
    }
    harness.entity.setPosition({ x: SERVER_SPAWN.x, y: SERVER_SPAWN.y, z: SERVER_SPAWN.z })
    for (let index = 0; index < inputCount; index += 1) {
      applyInputForTest(harness, forwardInput)
    }
    return harness
  }

  /**
   * Applies one input the way the fixed-step prediction loop does. Not a public
   * helper in the harness because only this suite needs it.
   */
  function applyInputForTest(harness: { context: any }, input: Record<string, unknown>) {
    const binding = harness.context.bindings.get(PLAYER_ID)
    applyInput({
      binding,
      input,
      dt: DT,
      currentTick: 0,
      movementState: harness.context.movementState,
      collisionResolver: null,
      movementFeelDebugConfigs: harness.context.movementFeelDebugConfigs,
      resolvedMovementTuningScratch: harness.context.resolvedMovementTuningScratch,
      pendingMovementIntent: harness.context.pendingMovementIntent,
      resolveStatusMovementModifier: (playerId: string) => resolveStatusMovementModifier(
        playerId,
        harness.context.statusMovementModifiers,
        harness.context.derivedStatusMovementModifiers,
        harness.context.debugStatusMovementModifiers,
      ),
      localPlayerId: PLAYER_ID,
      spatialPartition: harness.context.spatialPartition,
    })
  }

  /** Queues `count` un-acked inputs so `pruneAcknowledgedInputs` keeps them all. */
  function queuePending(harness: { context: any }, count: number, firstSeq = 1) {
    const queue = []
    for (let index = 0; index < count; index += 1) {
      queue.push({
        playerId: PLAYER_ID,
        seq: firstSeq + index,
        tick: 0,
        timestamp: 0,
        input: forwardInput,
      })
    }
    harness.context.pendingInputs.set(PLAYER_ID, queue)
  }

  it('re-simulates from the server position, so a healthy backlog leaves no residual', () => {
    const harness = createBacklogHarness(2)
    // The client has genuinely moved — the prediction is alive.
    const predicted = { ...harness.entity.getPosition() }
    const predictedOffset = Math.hypot(predicted.x - SERVER_SPAWN.x, predicted.z - SERVER_SPAWN.z)
    expect(predictedOffset).toBeGreaterThan(0.1)

    // `firstSeq` starts above the snapshot's ack so BOTH inputs survive
    // `pruneAcknowledgedInputs` — an input the server has acknowledged is not
    // in flight, and the backlog under test is the unacknowledged pair.
    queuePending(harness, 2, 2)
    // The player is walking, so the server says so — and in the axis they are
    // actually walking: `forward` at yaw 0 runs along Z, not X, and a velocity
    // handed to the replay in the wrong axis is a velocity it replays from
    // standing still.
    const standing = harness.entity.getPosition()
    const velocity: V3 = {
      x: (standing.x - SERVER_SPAWN.x) / (2 * DT),
      y: 0,
      z: (standing.z - SERVER_SPAWN.z) / (2 * DT),
    }
    harness.context.applyAuthoritativeSnapshot(makeSnapshot(harness, 1, 1, velocity))

    const runtime = harness.context.movementState.get(PLAYER_ID)
    // The replay ran from the server's position, so the client is placed back
    // where it was with only the real divergence left — which is nothing.
    expect(runtime.positionError.x).toBeCloseTo(0, 6)
    expect(runtime.positionError.z).toBeCloseTo(0, 6)
    // No warning streak: nothing exceeded the desync distance.
    expect(runtime.sustainedHighDriftFrames).toBe(0)
    expect(runtime.lastCorrectionDistance).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )
    // And the entity still stands on its prediction — not dragged back to the
    // server's older position.
    const settled = harness.entity.getPosition()
    expect(Math.hypot(settled.x - predicted.x, settled.z - predicted.z)).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )
    expect(perfWarnings(warnSpy).length).toBe(0)
  })

  it('corrects a genuine divergence through the backlog, on the first snapshot', () => {
    // The same snapshot, but the client is 3 m from where its prediction says
    // it should be — a wrong origin, the shape the join spawn bug had. The
    // correction must still happen, and now it happens by the re-simulation
    // placing the body there rather than by a decay window that never had the
    // chance to run (20 snapshots/s at 100 ms of decay does not converge).
    const harness = createBacklogHarness(2)
    harness.entity.setPosition({ x: SERVER_SPAWN.x - 3, y: SERVER_SPAWN.y, z: SERVER_SPAWN.z })
    queuePending(harness, 2, 2)

    harness.context.applyAuthoritativeSnapshot(makeSnapshot(harness, 1, 1))

    const runtime = harness.context.movementState.get(PLAYER_ID)
    // Nothing is armed — the correction was applied, not scheduled.
    expect(Math.hypot(runtime.positionError.x, runtime.positionError.z)).toBe(0)
    // The residual the snapshot REPORTED is the move the body actually made:
    // the 3 m to the server plus the two in-flight inputs it replayed.
    expect(runtime.lastCorrectionDistance).toBeGreaterThan(3)
    // And the body is standing where that re-simulation put it — not 3 m short
    // of it and not dragged back to where it had been.
    const settled = harness.entity.getPosition()
    const offsetFromServer = Math.hypot(
      settled.x - SERVER_SPAWN.x,
      settled.z - SERVER_SPAWN.z,
    )
    // One input's worth of movement is the honest remainder: the server has not
    // simulated one of the two inputs yet.
    expect(offsetFromServer).toBeGreaterThan(0)
    expect(offsetFromServer).toBeLessThan(0.4)
    expect(runtime.sustainedHighDriftFrames).toBe(1)

    // The next snapshot, with the client now standing on its prediction, finds
    // nothing to do.
    harness.context.applyAuthoritativeSnapshot(makeSnapshot(harness, 2, 2))
    const after = harness.context.movementState.get(PLAYER_ID)
    expect(after.lastCorrectionDistance).toBeLessThan(
      PHYSICS_CONSTANTS.CLIENT_CORRECTION_THRESHOLD,
    )
    expect(after.sustainedHighDriftFrames).toBe(0)
  })
})

