import { describe, expect, it, vi } from 'vitest'
import {
  applyInput,
  createMovementRuntimeState,
  type ApplyInputParams,
} from '../../client/src/3-network/network/NetworkMovementPrediction'
import {
  applyPlayerMovementStep,
  sanitizePlayerInput,
  type MovementRuntimePlayer,
} from '../../server/src/movement/MovementRuntime'
import { PHYSICS_CONSTANTS } from '../../packages/shared-contracts/src/index'
import type { Entity } from '../../client/src/1-kernel/core/Entity'

/**
 * ANALOG MOVEMENT MAGNITUDE — the touch stick is a stick, not four buttons.
 *
 * The on-screen movement knob used to feed `forward/backward/left/right`
 * BOOLEANS: a stick deflected 30% was a stick deflected 100%, so walking was
 * impossible and every step was a full-speed step. The fix carries the stick's
 * deadzone-remapped magnitude as `moveMagnitude` (0..1) alongside the
 * booleans, and the movement solvers scale speed by it.
 *
 * THE RULE THESE TESTS EXIST TO HOLD
 * ----------------------------------
 * A predicted body must be two reads of one definition. The client predicts
 * with `applyInput` and the server authorises with `applyPlayerMovementStep`;
 * if only one of them scaled by `moveMagnitude`, a half-deflected stick would
 * be predicted at half speed and corrected back to full speed forever — the
 * same desync shape as the standing-capsule bug, one field over. So:
 *
 *   1. the client scales (and defaults absent → 1, not 0),
 *   2. the server sanitizes into the same clamped range,
 *   3. the server scales,
 *   4. and BOTH sides, driven by the SAME input, travel the same distance.
 */

const DT = 1 / 60

/** Client-side prediction harness, resolver-free (flat, supported ground). */
function createClientHarness(input: Record<string, unknown>) {
  let position = { x: 0, y: 0, z: 0 }
  const entity = {
    id: 'player', type: 'LocalPlayer', isActive: true, lastUsedTime: 0,
    getPosition: () => ({ ...position }),
    setPosition: (p: typeof position) => { position = p },
    getRotation: () => ({ x: 0, y: 0, z: 0 }),
    setRotation: vi.fn(),
  } as unknown as Entity

  const runtime = createMovementRuntimeState(0)
  runtime.groundHeight = position.y

  const params: ApplyInputParams = {
    binding: { playerId: 'local', entity },
    input,
    dt: DT,
    currentTick: 0,
    movementState: new Map([['local', runtime]]),
    collisionResolver: null,
    movementFeelDebugConfigs: new Map(),
    resolvedMovementTuningScratch: {} as ApplyInputParams['resolvedMovementTuningScratch'],
    pendingMovementIntent: new Map(),
    resolveStatusMovementModifier: () => ({ speedMultiplier: 1, blockMovement: false, impulseOverride: null }),
    localPlayerId: 'local',
    spatialPartition: { updateEntry: vi.fn() },
  }

  return { params, getPosition: () => ({ ...position }) }
}

/** Run `steps` fixed steps of the client predictor. */
function runClient(harness: ReturnType<typeof createClientHarness>, steps: number): void {
  for (let i = 0; i < steps; i += 1) applyInput(harness.params)
}

/** Server-side player, grounded on flat ground at the origin. */
function createServerPlayer(input: Record<string, unknown>): MovementRuntimePlayer {
  return {
    id: 'player1',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    isCrouching: false,
    isAirborne: false,
    groundHeight: 0,
    currentInput: sanitizePlayerInput({
      input,
      currentRotation: { x: 0, y: 0, z: 0 },
      readFiniteNumber: (value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined),
      sanitizeAngle: (value, fallback) => (typeof value === 'number' ? value : fallback),
      sanitizePitch: (value, fallback) => (typeof value === 'number' ? value : fallback),
    }),
    jumpBufferRemaining: 0,
    coyoteTimeRemaining: 0,
    airJumpsRemaining: 0,
  }
}

/**
 * A server player whose `currentInput` was built WITHOUT the sanitizer —
 * which is how the runtime's own unit tests build players, and therefore the
 * path the step-level default has to cover on its own. The wire default in
 * `sanitizePlayerInput` cannot stand in for this one: a player state that
 * never round-trips through the wire (a bot, a spawn-time seeding, a test
 * fixture) would stand still if the STEP defaulted to 0.
 */
function createRawServerPlayer(currentInput: MovementRuntimePlayer['currentInput']): MovementRuntimePlayer {
  return {
    ...createServerPlayer({}),
    currentInput,
  }
}

/**
 * The server config, from the SAME shared constants the client's
 * `DEFAULT_MOVEMENT_TUNING_CONFIG` reads. Using local literals here would
 * make the parity assertion below a comparison of two different games.
 */
const SERVER_CONFIG = {
  playerMoveSpeed: PHYSICS_CONSTANTS.PLAYER_MOVE_SPEED,
  playerMoveAcceleration: PHYSICS_CONSTANTS.PLAYER_MOVE_ACCELERATION,
  playerJumpImpulse: PHYSICS_CONSTANTS.PLAYER_JUMP_IMPULSE,
  playerGravity: PHYSICS_CONSTANTS.PLAYER_GRAVITY,
  playerJumpBufferSeconds: 0.2,
  playerCoyoteTimeSeconds: 0.1,
  playerAirControlFactor: PHYSICS_CONSTANTS.PLAYER_AIR_CONTROL_FACTOR,
  playerCollisionRadius: PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS,
  playerCrouchHalfHeight: PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT,
  playerStandingHalfHeight: PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT,
  maxCorrectionDistance: PHYSICS_CONSTANTS.PLAYER_MAX_CORRECTION_DISTANCE,
}

function runServer(player: MovementRuntimePlayer, steps: number): void {
  for (let i = 0; i < steps; i += 1) {
    applyPlayerMovementStep({
      player,
      tick: i,
      step: DT,
      now: i * DT * 1000,
      config: SERVER_CONFIG,
      syncPlayerEntity: vi.fn(),
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })
  }
}

const FORWARD = { forward: true, yaw: 0, pitch: 0 }

describe('analog movement magnitude (touch stick)', () => {
  it('client prediction walks at the stick magnitude', () => {
    const STEPS = 120 // two seconds — long enough to reach the speed cap
    const full = createClientHarness(FORWARD)
    const half = createClientHarness({ ...FORWARD, moveMagnitude: 0.5 })

    runClient(full, STEPS)
    runClient(half, STEPS)

    const fullDistance = Math.abs(full.getPosition().z)
    const halfDistance = Math.abs(half.getPosition().z)
    expect(fullDistance).toBeGreaterThan(1)
    // The half-deflected stick covers roughly half the ground. The ratio is
    // below 0.5 because both runs spend the same acceleration ramp, which is
    // itself scaled — so the bound is "about half", pinned wide enough to be
    // a magnitude assertion and not a float-precision trap.
    expect(halfDistance).toBeGreaterThan(fullDistance * 0.4)
    expect(halfDistance).toBeLessThan(fullDistance * 0.6)
  })

  it('client prediction treats an ABSENT magnitude as full speed, not zero', () => {
    // The default matters more than the feature: a keyboard input, an older
    // emitter, or a replay has no `moveMagnitude`, and defaulting it to 0
    // would freeze every one of those players.
    const withField = createClientHarness({ ...FORWARD, moveMagnitude: 1 })
    const withoutField = createClientHarness(FORWARD)

    runClient(withField, 120)
    runClient(withoutField, 120)

    expect(Math.abs(withoutField.getPosition().z)).toBeCloseTo(
      Math.abs(withField.getPosition().z),
      5,
    )
    expect(Math.abs(withoutField.getPosition().z)).toBeGreaterThan(1)
  })

  it('server sanitizer clamps the magnitude into 0..1 and defaults to 1', () => {
    const sanitize = (input: Record<string, unknown>) => sanitizePlayerInput({
      input,
      currentRotation: { x: 0, y: 0, z: 0 },
      readFiniteNumber: (value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined),
      sanitizeAngle: (value, fallback) => (typeof value === 'number' ? value : fallback),
      sanitizePitch: (value, fallback) => (typeof value === 'number' ? value : fallback),
    })

    expect(sanitize({ ...FORWARD, moveMagnitude: 0.5 }).moveMagnitude).toBe(0.5)
    expect(sanitize({ ...FORWARD, moveMagnitude: 0 }).moveMagnitude).toBe(0)
    // Out-of-range and non-numeric inputs are clamped/ignored, never trusted:
    // the value arrives off the wire.
    expect(sanitize({ ...FORWARD, moveMagnitude: 1.7 }).moveMagnitude).toBe(1)
    expect(sanitize({ ...FORWARD, moveMagnitude: -3 }).moveMagnitude).toBe(0)
    expect(sanitize({ ...FORWARD, moveMagnitude: Number.NaN }).moveMagnitude).toBe(1)
    expect(sanitize({ ...FORWARD, moveMagnitude: 'fast' }).moveMagnitude).toBe(1)
    expect(sanitize(FORWARD).moveMagnitude).toBe(1)
  })

  it('server authority walks at the stick magnitude', () => {
    const full = createServerPlayer(FORWARD)
    const half = createServerPlayer({ ...FORWARD, moveMagnitude: 0.5 })

    runServer(full, 60)
    runServer(half, 60)

    const fullDistance = Math.abs(full.position.z)
    const halfDistance = Math.abs(half.position.z)
    expect(fullDistance).toBeGreaterThan(1)
    expect(halfDistance).toBeGreaterThan(fullDistance * 0.4)
    expect(halfDistance).toBeLessThan(fullDistance * 0.6)
  })

  it('server step defaults an UNSANITIZED input to full speed, not zero', () => {
    // The second of the two defaults. `sanitizePlayerInput` fills the field
    // at the wire boundary, but a player state that never crossed the wire —
    // a bot, a spawn-time seeding, a unit fixture — reaches
    // `applyPlayerMovementStep` with the field simply absent. If the STEP
    // defaulted to 0, those players would stand still with no error.
    const raw = createRawServerPlayer({
      forward: true,
      backward: false,
      left: false,
      right: false,
      jump: false,
      crouch: false,
      sprint: false,
      airControl: true,
      yaw: 0,
      pitch: 0,
    })
    const explicit = createRawServerPlayer({
      forward: true,
      backward: false,
      left: false,
      right: false,
      jump: false,
      crouch: false,
      sprint: false,
      airControl: true,
      yaw: 0,
      pitch: 0,
      moveMagnitude: 1,
    })

    runServer(raw, 60)
    runServer(explicit, 60)

    expect(Math.abs(raw.position.z)).toBeGreaterThan(1)
    expect(Math.abs(raw.position.z)).toBeCloseTo(Math.abs(explicit.position.z), 6)
  })

  it('parity: the same half-deflected input travels the same distance on both sides', () => {
    // THE invariant. If only one side scaled, the client would predict half
    // speed while the server corrected back to full — drift, then a
    // reconciliation yank, then drift again. Same input, same steps, same
    // start: the two must agree.
    const STEPS = 90
    const client = createClientHarness({ ...FORWARD, moveMagnitude: 0.5 })
    const server = createServerPlayer({ ...FORWARD, moveMagnitude: 0.5 })

    runClient(client, STEPS)
    runServer(server, STEPS)

    const clientDistance = Math.abs(client.getPosition().z)
    const serverDistance = Math.abs(server.position.z)
    expect(clientDistance).toBeGreaterThan(1)
    expect(serverDistance).toBeGreaterThan(1)
    // Both solvers use the same acceleration model, so they agree to within
    // a fraction of a centimetre over 1.5 s of travel.
    expect(Math.abs(clientDistance - serverDistance)).toBeLessThan(0.05)

    // And the FULL-speed case agrees too — the parity is about the magnitude
    // being read identically, not about the half case being lucky.
    const clientFull = createClientHarness(FORWARD)
    const serverFull = createServerPlayer(FORWARD)
    runClient(clientFull, STEPS)
    runServer(serverFull, STEPS)
    expect(Math.abs(Math.abs(clientFull.getPosition().z) - Math.abs(serverFull.position.z)))
      .toBeLessThan(0.05)
  })
})
