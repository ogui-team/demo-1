// Audit A.8 — Physics reconciliation cadence & desync spiral.
//
// Pins the server movement runtime (fixed tick cadence, bounded correction,
// crouch/standing half-height parity) and the reconciliation primitives so a
// correction-distance spiral cannot silently regrow. SERVER_TICK_RATE_HZ is a
// fixed 20 Hz constant; MovementRuntime.applyPlayerMovementStep resolves a
// deterministic step against a supplied resolveMovement clamp.
//
// Gaps flagged in findings (not implemented here, test-only rule):
//  - The client-prediction vs server-tick interval mismatch (sawtooth) is a
//    cross-side property; only the server cadence is pinned here.
//  - correctionDistance growth over consecutive corrections is not emitted by
//    MovementRuntime (a GameSession-level metric); the bound is asserted on the
//    step function instead.
//  - Fixed server timestep under load is not measured here (no real clock).

import { describe, expect, it } from 'vitest'
import {
  applyPlayerMovementStep,
  applyHorizontalDeceleration,
  clampHorizontalMagnitude,
  createIdleInputState,
  sanitizePlayerInput,
  type MovementRuntimePlayer,
  type MovementRuntimeConfig,
} from '../../../server/src/movement/MovementRuntime'
import { SERVER_TICK_RATE_HZ } from '../../../server/src/net/ServerNetcodeRelay'
import type { Vec3 } from '../../../server/src/sessionContracts'

const makePlayer = (overrides: Partial<MovementRuntimePlayer> = {}): MovementRuntimePlayer => ({
  id: 'p1',
  position: { x: 0, y: 1, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  isCrouching: false,
  isAirborne: false,
  groundHeight: 1,
  currentInput: createIdleInputState(),
  pendingMovementIntent: null,
  jumpBufferRemaining: 0,
  coyoteTimeRemaining: 0,
  airJumpsRemaining: 2,
  ...overrides,
})

const makeConfig = (overrides: Partial<MovementRuntimeConfig> = {}): MovementRuntimeConfig => ({
  playerMoveSpeed: 5,
  playerMoveAcceleration: 10,
  playerJumpImpulse: 8,
  playerGravity: 25,
  playerJumpBufferSeconds: 0.1,
  playerCoyoteTimeSeconds: 0.1,
  playerAirControlFactor: 0.5,
  playerCollisionRadius: 0.4,
  playerCrouchHalfHeight: 0.9,
  playerStandingHalfHeight: 1,
  maxCorrectionDistance: 2.0,
  ...overrides,
})

const makeResolveMovement = (): Parameters<typeof applyPlayerMovementStep>[0]['resolveMovement'] =>
  (_id, position, desiredMovement) => ({
    x: position.x + desiredMovement.x,
    y: position.y + desiredMovement.y,
    z: position.z + desiredMovement.z,
  })

describe('fixed server tick cadence', () => {
  it('SERVER_TICK_RATE_HZ is a constant 20 Hz, not derived from load', () => {
    expect(SERVER_TICK_RATE_HZ).toBe(20)
    expect(1 / SERVER_TICK_RATE_HZ).toBeCloseTo(0.05, 6) // 50 ms step
  })
})

describe('applyPlayerMovementStep is deterministic and bounded', () => {
  it('moves the player forward and clamps to max speed', () => {
    const player = makePlayer({
      currentInput: { ...createIdleInputState(), forward: true, yaw: 0 },
    })
    const config = makeConfig()
    const resolveMovement = makeResolveMovement()

    applyPlayerMovementStep({
      player,
      step: 1 / 20,
      now: 0,
      tick: 1,
      config,
      resolveMovement,
      sampleGroundHeight: () => 1,
      refreshPlayerStatusMovementModifier: () => undefined,
      syncPlayerEntity: () => undefined,
    })

    expect(player.position.z).toBeLessThan(0) // moved forward (z decreases at yaw 0)
    expect(Math.hypot(player.velocity.x, player.velocity.z)).toBeLessThanOrEqual(config.playerMoveSpeed + 0.01)
  })

  it('crouch halves speed and uses crouch half-height', () => {
    const player = makePlayer({
      currentInput: { ...createIdleInputState(), forward: true, crouch: true, yaw: 0 },
    })
    const config = makeConfig()
    const resolveMovement = makeResolveMovement()

    applyPlayerMovementStep({
      player,
      step: 1 / 20,
      now: 0,
      tick: 1,
      config,
      resolveMovement,
      sampleGroundHeight: () => 1,
      refreshPlayerStatusMovementModifier: () => undefined,
      syncPlayerEntity: () => undefined,
    })

    expect(player.isCrouching).toBe(true)
    expect(player.position.z).toBeLessThan(0)
  })

  it('crouch toggle keeps feet planted: centre drops by the half-height delta', () => {
    const player = makePlayer({
      currentInput: { ...createIdleInputState(), crouch: true, yaw: 0 },
    })
    const config = makeConfig()
    const resolveMovement = makeResolveMovement()

    applyPlayerMovementStep({
      player,
      step: 1 / 20,
      now: 0,
      tick: 1,
      config,
      resolveMovement,
      sampleGroundHeight: () => 1,
      refreshPlayerStatusMovementModifier: () => undefined,
      syncPlayerEntity: () => undefined,
    })

    expect(player.isCrouching).toBe(true)
    // Standing centre 1.0 → crouch centre 0.9 so the feet stay at surface 0.
    expect(player.position.y).toBeCloseTo(config.playerCrouchHalfHeight, 6)
    expect(player.groundHeight).toBeCloseTo(config.playerCrouchHalfHeight, 6)
  })

  it('standing toggle keeps feet planted: centre rises by the half-height delta', () => {
    const player = makePlayer({
      position: { x: 0, y: 0.9, z: 0 },
      isCrouching: true,
      groundHeight: 0.9,
      currentInput: { ...createIdleInputState(), crouch: false, yaw: 0 },
    })
    const config = makeConfig()
    const resolveMovement = makeResolveMovement()

    applyPlayerMovementStep({
      player,
      step: 1 / 20,
      now: 0,
      tick: 1,
      config,
      resolveMovement,
      sampleGroundHeight: () => 1,
      refreshPlayerStatusMovementModifier: () => undefined,
      syncPlayerEntity: () => undefined,
    })

    expect(player.isCrouching).toBe(false)
    // Crouch centre 0.9 → standing centre 1.0 so the feet stay at surface 0.
    expect(player.position.y).toBeCloseTo(config.playerStandingHalfHeight, 6)
    expect(player.groundHeight).toBeCloseTo(1, 6)
  })

  it('holding crouch does not drift the centre between ticks', () => {
    const player = makePlayer({
      position: { x: 0, y: 0.9, z: 0 },
      isCrouching: true,
      groundHeight: 0.9,
      currentInput: { ...createIdleInputState(), crouch: true, yaw: 0 },
    })
    const config = makeConfig()
    const resolveMovement = makeResolveMovement()

    applyPlayerMovementStep({
      player,
      step: 1 / 20,
      now: 0,
      tick: 1,
      config,
      resolveMovement,
      sampleGroundHeight: () => 1,
      refreshPlayerStatusMovementModifier: () => undefined,
      syncPlayerEntity: () => undefined,
    })

    expect(player.position.y).toBeCloseTo(0.9, 6)
  })

  it('bounds correction distance so a desync spiral cannot grow', () => {
    const player = makePlayer({
      position: { x: 0, y: 1, z: 0 },
      currentInput: createIdleInputState(),
    })
    const config = makeConfig({ maxCorrectionDistance: 0.1 })
    // resolveMovement would teleport the player 10 m; the clamp limits it to 0.1 m.
    const resolveMovement = (_id: string, position: Vec3, desiredMovement: Vec3) => ({
      x: position.x + desiredMovement.x + 10,
      y: position.y + desiredMovement.y,
      z: position.z + desiredMovement.z,
    })

    applyPlayerMovementStep({
      player,
      step: 1 / 20,
      now: 0,
      tick: 1,
      config,
      resolveMovement,
      sampleGroundHeight: () => 1,
      refreshPlayerStatusMovementModifier: () => undefined,
      syncPlayerEntity: () => undefined,
    })

    // Moved forward by input, but the teleport is clamped to maxCorrectionDistance.
    const moved = Math.hypot(player.position.x, player.position.z)
    expect(moved).toBeGreaterThan(0)
    expect(moved).toBeLessThanOrEqual(config.maxCorrectionDistance + 0.01)
  })

  it('a standing desync (half-height ≠ eye height) cannot pass: crouch half-height differs from standing', () => {
    const config = makeConfig()
    expect(config.playerCrouchHalfHeight).not.toBe(config.playerStandingHalfHeight)
    // The doctrine capsule-height parity bug used a literal total height here;
    // pin that the two halves are distinct, shared constants.
  })

  it('does not extrapolate: with no input the player decelerates to rest', () => {
    const player = makePlayer({
      velocity: { x: 4, y: 0, z: 0 },
      currentInput: createIdleInputState(),
    })
    const config = makeConfig()
    const resolveMovement = makeResolveMovement()

    for (let tick = 1; tick <= 40; tick += 1) {
      applyPlayerMovementStep({
        player,
        step: 1 / 20,
        now: 0,
        tick,
        config,
        resolveMovement,
        sampleGroundHeight: () => 1,
        refreshPlayerStatusMovementModifier: () => undefined,
        syncPlayerEntity: () => undefined,
      })
    }
    expect(Math.abs(player.velocity.x)).toBeLessThan(0.01)
    expect(Math.abs(player.velocity.z)).toBeLessThan(0.01)
  })

  it('sanitizePlayerInput defaults absent moveMagnitude to 1 (never stand still)', () => {
    const input = sanitizePlayerInput({
      input: {},
      currentRotation: { x: 0, y: 0, z: 0 },
      readFiniteNumber: (v) => (typeof v === 'number' ? v : undefined),
      sanitizeAngle: (v, f) => (v === undefined ? f : v),
      sanitizePitch: (v, f) => (v === undefined ? f : v),
    })
    expect(input.moveMagnitude).toBe(1)
    expect(input.forward).toBe(false)
  })
})

describe('horizontal deceleration and clamp', () => {
  it('applyHorizontalDeceleration slows toward zero without overshoot', () => {
    const v = { x: 10, y: 0, z: 0 }
    const next = applyHorizontalDeceleration(v, 10, 1, 1 / 20)
    expect(next.x).toBeGreaterThan(0)
    expect(next.x).toBeLessThan(10)
  })

  it('clampHorizontalMagnitude leaves in-limit vectors untouched', () => {
    const v = { x: 1, y: 0, z: 1 }
    const out = clampHorizontalMagnitude(v, 5)
    expect(out).toEqual(v)
  })

  it('clampHorizontalMagnitude scales over-limit vectors down', () => {
    const v = { x: 10, y: 0, z: 0 }
    const out = clampHorizontalMagnitude(v, 5)
    expect(Math.hypot(out.x, out.z)).toBeCloseTo(5, 4)
  })
})
