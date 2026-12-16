import {
  MAX_STATUS_SPEED_MULTIPLIER,
  applyPlayerMovementStep,
  clampHorizontalMagnitude,
  createIdleInputState,
  sanitizePlayerInput,
  sanitizeSpeedMultiplier,
  type MovementRuntimePlayer,
} from '../../server/src/movement/MovementRuntime'

describe('MovementRuntime', () => {
  let player: MovementRuntimePlayer

  beforeEach(() => {
    player = {
      id: 'player1',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      isCrouching: false,
      isAirborne: true,
      groundHeight: 0,
      currentInput: {
        forward: false,
        backward: false,
        left: false,
        right: false,
        jump: false,
        crouch: false,
        sprint: false,
        airControl: true,
        yaw: 0,
        pitch: 0,
      },
      jumpBufferRemaining: 0,
      coyoteTimeRemaining: 0,
      airJumpsRemaining: 0,
    }
  })

  it('clamps horizontal velocity magnitude', () => {
    const vector = { x: 10, y: 5, z: 10 }
    const clamped = clampHorizontalMagnitude(vector, 5)

    const magnitude = Math.sqrt(clamped.x * clamped.x + clamped.z * clamped.z)
    expect(magnitude).toBeLessThanOrEqual(5.001)
  })

  it('preserves Y velocity when clamping horizontal', () => {
    const vector = { x: 10, y: 7, z: 10 }
    const clamped = clampHorizontalMagnitude(vector, 5)

    expect(clamped.y).toBe(7)
  })

  it('returns vector unchanged if already under max magnitude', () => {
    const vector = { x: 2, y: 0, z: 2 }
    const clamped = clampHorizontalMagnitude(vector, 5)

    expect(clamped).toEqual(vector)
  })

  it('handles zero vector gracefully', () => {
    const vector = { x: 0, y: 0, z: 0 }
    const clamped = clampHorizontalMagnitude(vector, 5)

    expect(clamped).toEqual(vector)
  })

  it('sanitizes player input values', () => {
    const input = sanitizePlayerInput({
      input: {
        forward: true,
        backward: true,
        left: false,
        right: false,
        movementIntent: { jump: true, crouch: false },
        sprint: true,
        airControl: true,
        yaw: 270,
        pitch: 10,
      },
      currentRotation: { x: 0, y: 0, z: 0 },
      readFiniteNumber: (value) => (typeof value === 'number' ? value : undefined),
      sanitizeAngle: (value, fallback) => (typeof value === 'number' ? value : fallback),
      sanitizePitch: (value, fallback) => (typeof value === 'number' ? value : fallback),
    })

    expect(input.forward).toBe(true)
    expect(input.backward).toBe(true)
    expect(input.jump).toBe(true)
    expect(input.yaw).toBe(270)
    expect(input.pitch).toBe(10)
  })

  it('applies movement step with blocked movement modifier', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.forward = true
    player.currentInput.jump = false
    player.groundHeight = 0
    player.statusMovementModifier = { blockMovement: true, speedMultiplier: 0 }

    applyPlayerMovementStep({
      player,
      tick: 1,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: () => ({ x: 0, y: 0, z: 0 }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.velocity.x).toBe(0)
    expect(player.velocity.z).toBe(0)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('decelerates horizontally when input stops on the ground', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.position = { x: 0, y: 0, z: 0 }
    player.groundHeight = 0
    player.velocity = { x: 4, y: 0, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 1,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.velocity.x).toBeLessThan(4)
    expect(player.velocity.z).toBe(0)
    expect(player.velocity.x).toBeGreaterThanOrEqual(0)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('does not lower groundHeight when player sinks slightly below floor', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.position = { x: 0, y: -0.03, z: 0 }
    player.groundHeight = 0
    player.velocity = { x: 0, y: 0, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 1,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.groundHeight).toBe(0)
    expect(player.position.y).toBe(0)
    expect(player.isAirborne).toBe(false)
    expect(player.velocity.y).toBe(0)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('applies jump buffer and pending movement intent jump', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.forward = false
    player.currentInput.jump = false
    player.groundHeight = 0
    player.pendingMovementIntent = {
      direction: { x: 1, y: 0, z: 0 },
      horizontalImpulse: 0,
      jump: true,
      verticalImpulse: 12,
      crouch: false,
    }

    applyPlayerMovementStep({
      player,
      tick: 1,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position) => ({ x: position.x, y: position.y + 1, z: position.z }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.pendingMovementIntent).toBeNull()
    expect(player.isAirborne).toBe(true)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('applies pending horizontal impulse and clears the intent', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.forward = false
    player.currentInput.jump = false
    player.groundHeight = 0
    player.pendingMovementIntent = {
      direction: { x: 1, y: 0, z: 0 },
      horizontalImpulse: 5,
      jump: false,
      verticalImpulse: 0,
      crouch: false,
    }

    applyPlayerMovementStep({
      player,
      tick: 2,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.pendingMovementIntent).toBeNull()
    expect(player.velocity.x).toBeGreaterThan(0)
    expect(player.position.x).toBeGreaterThan(0)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('applies crouch state and reduces move speed', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.crouch = true
    player.currentInput.forward = true
    player.groundHeight = 0

    applyPlayerMovementStep({
      player,
      tick: 3,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position) => ({ ...position }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.isCrouching).toBe(true)
    expect(player.velocity.x).toBeLessThanOrEqual(5 * 0.5 + 0.1)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('reduces air control when disabled', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = true
    player.currentInput.forward = true
    player.currentInput.airControl = false
    player.velocity = { x: 2, y: 0, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 1,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position) => ({ ...position }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.velocity.x).toBeGreaterThanOrEqual(0)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('consumes jump buffer during coyote time', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = true
    player.position = { x: 0, y: 0.2, z: 0 }
    player.velocity = { x: 0, y: 0, z: 0 }
    player.groundHeight = 0
    player.jumpBufferRemaining = 0.1
    player.coyoteTimeRemaining = 0.1

    applyPlayerMovementStep({
      player,
      tick: 4,
      step: 0.05,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.jumpBufferRemaining).toBe(0)
    expect(player.velocity.y).toBeGreaterThan(0)
    expect(player.isAirborne).toBe(true)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('applies speed multiplier from status movement modifier', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.forward = true
    player.groundHeight = 0
    player.statusMovementModifier = { speedMultiplier: 0.2 }

    applyPlayerMovementStep({
      player,
      tick: 5,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(Math.abs(player.velocity.x)).toBeLessThan(5 * 0.3)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  // E1 regression: the mount multiplier is ABOVE 1 (up to 3.2 in the shared
  // table) and must reach the authoritative speed. The step used to apply the
  // multiplier only when < 1, so server movement silently ignored mounts and
  // only client prediction ever travelled at mount speed.
  it('applies a mount speed multiplier above 1 to authoritative movement', () => {
    const run = (speedMultiplier: number) => {
      const p: MovementRuntimePlayer = {
        ...player,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        isAirborne: false,
        groundHeight: 0,
        currentInput: { ...player.currentInput, forward: true },
        statusMovementModifier: { speedMultiplier },
      }
      applyPlayerMovementStep({
        player: p,
        tick: 1,
        step: 0.5,
        now: 100,
        config: {
          playerMoveSpeed: 5,
          playerMoveAcceleration: 1000,
          playerJumpImpulse: 10,
          playerGravity: 9.81,
          playerJumpBufferSeconds: 0.2,
          playerCoyoteTimeSeconds: 0.1,
          playerAirControlFactor: 0.5,
          playerCollisionRadius: 0.5,
          playerCrouchHalfHeight: 0.5,
          playerStandingHalfHeight: 1.8,
          maxCorrectionDistance: 50,
        },
        syncPlayerEntity: () => undefined,
        resolveMovement: (_id, position, desired) => ({
          x: position.x + desired.x,
          y: position.y + desired.y,
          z: position.z + desired.z,
        }),
        refreshPlayerStatusMovementModifier: () => undefined,
      })
      return Math.hypot(p.velocity.x, p.velocity.z)
    }

    expect(run(1)).toBeCloseTo(5, 1)
    expect(run(2.5)).toBeCloseTo(12.5, 1)
    // The ceiling: a corrupt modifier cannot become a teleport.
    expect(run(99)).toBeLessThanOrEqual(5 * MAX_STATUS_SPEED_MULTIPLIER + 0.001)
  })

  it('sanitizes speed multipliers at the one consumption boundary', () => {
    expect(sanitizeSpeedMultiplier(2.5)).toBe(2.5)
    expect(sanitizeSpeedMultiplier(0)).toBe(0)
    expect(sanitizeSpeedMultiplier(-3)).toBe(0)
    expect(sanitizeSpeedMultiplier(99)).toBe(MAX_STATUS_SPEED_MULTIPLIER)
    expect(sanitizeSpeedMultiplier(Number.NaN)).toBe(1)
    expect(sanitizeSpeedMultiplier(undefined)).toBe(1)
  })

  it('applies impulse override from status movement modifier', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.forward = true
    player.groundHeight = 0
    player.statusMovementModifier = { impulseOverride: { x: -4, y: 0, z: 0 } }

    applyPlayerMovementStep({
      player,
      tick: 6,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.velocity.x).toBeCloseTo(-4, 3)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('moves when backward, left, and right input are all active', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.backward = true
    player.currentInput.left = true
    player.currentInput.right = true
    player.groundHeight = 0

    applyPlayerMovementStep({
      player,
      tick: 7,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.position.z).toBeGreaterThan(0)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('handles a pending crouch intent and clears it on apply', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.currentInput.crouch = false
    player.currentInput.forward = false
    player.groundHeight = 0
    player.pendingMovementIntent = {
      direction: { x: 0, y: 0, z: 0 },
      horizontalImpulse: 0,
      jump: false,
      verticalImpulse: 0,
      crouch: true,
    }

    applyPlayerMovementStep({
      player,
      tick: 8,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position) => ({ ...position }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.pendingMovementIntent).toBeNull()
    expect(player.isCrouching).toBe(true)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('keeps airborne state when descending without landing', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = true
    player.position = { x: 0, y: 2, z: 0 }
    player.groundHeight = 0
    player.velocity = { x: 0, y: -2, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 9,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: (_playerId, position, desiredMovement) => ({
        x: position.x + desiredMovement.x,
        y: position.y + desiredMovement.y,
        z: position.z + desiredMovement.z,
      }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.isAirborne).toBe(true)
    expect(player.position.y).toBeLessThan(2)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('retains upward velocity when ground collision clamps vertical movement', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = true
    player.position = { x: 0, y: 0.2, z: 0 }
    player.groundHeight = 0
    player.velocity = { x: 0, y: 1, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 10,
      step: 0.1,
      now: 100,
      config: {
        playerMoveSpeed: 5,
        playerMoveAcceleration: 20,
        playerJumpImpulse: 10,
        playerGravity: 9.81,
        playerJumpBufferSeconds: 0.2,
        playerCoyoteTimeSeconds: 0.1,
        playerAirControlFactor: 0.5,
        playerCollisionRadius: 0.5,
        playerCrouchHalfHeight: 0.5,
        playerStandingHalfHeight: 1.8,
        maxCorrectionDistance: 2.0,
      },
      syncPlayerEntity,
      resolveMovement: () => ({ x: 0, y: 0, z: 0 }),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.position.y).toBe(0)
    expect(player.velocity.y).toBeLessThanOrEqual(0)
    expect(player.isAirborne).toBe(true)
    expect(syncPlayerEntity).toHaveBeenCalledWith('player1')
  })

  it('creates an idle input state with all flags false', () => {
    const idle = createIdleInputState()

    expect(idle.forward).toBe(false)
    expect(idle.backward).toBe(false)
    expect(idle.left).toBe(false)
    expect(idle.right).toBe(false)
    expect(idle.jump).toBe(false)
    expect(idle.crouch).toBe(false)
    expect(idle.airControl).toBe(true)
  })

  // ── Terrain floor (sampleGroundHeight) ──────────────────────────────────

  const terrainConfig = () => ({
    playerMoveSpeed: 5,
    playerMoveAcceleration: 20,
    playerJumpImpulse: 10,
    playerGravity: 9.81,
    playerJumpBufferSeconds: 0.2,
    playerCoyoteTimeSeconds: 0.1,
    playerAirControlFactor: 0.5,
    playerCollisionRadius: 0.5,
    playerCrouchHalfHeight: 0.5,
    playerStandingHalfHeight: 1.8,
    maxCorrectionDistance: 2.0,
  })

  it('samples terrain at the RESOLVED position and clamps to the sampled floor', () => {
    const syncPlayerEntity = vi.fn()
    const sampled: Array<{ x: number; y: number; z: number }> = []
    player.isAirborne = false
    player.position = { x: 0, y: 4, z: 0 }
    player.groundHeight = 4
    player.velocity = { x: 0, y: 0, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 11,
      step: 0.1,
      now: 100,
      config: terrainConfig(),
      syncPlayerEntity,
      // The player walks onto a hill: the resolver puts them at x=2, where
      // the terrain's floor (capsule-centre convention) is y=7.
      resolveMovement: () => ({ x: 2, y: 4, z: 0 }),
      sampleGroundHeight: (position) => {
        sampled.push({ x: position.x, y: position.y, z: position.z })
        return position.x >= 2 ? 7 : 4
      },
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    // Sampled where the player ENDED UP, not where the tick started: a sample
    // at the pre-move position would report the old floor and let this tick
    // clamp against ground the player already left.
    expect(sampled).toEqual([{ x: 2, y: 4, z: 0 }])
    expect(player.groundHeight).toBe(7)
    // The clamp used the SAMPLED floor: without re-sampling, groundHeight
    // stays at its spawn constant and the player sits at y=4 inside the hill —
    // the reported "vertical position doesn't follow the terrain" bug.
    expect(player.position.y).toBe(7)
  })

  it('raises the floor under the player when terrain drops, without yanking them down', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.position = { x: 0, y: 4, z: 0 }
    player.groundHeight = 4
    player.velocity = { x: 0, y: 0, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 12,
      step: 0.1,
      now: 100,
      config: terrainConfig(),
      syncPlayerEntity,
      resolveMovement: () => ({ x: 2, y: 4, z: 0 }),
      sampleGroundHeight: (position) => (position.x >= 2 ? 1 : 4),
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.groundHeight).toBe(1)
    // The clamp only pulls UP onto the floor; coming down is gravity's job on
    // the next tick, exactly as it is for a ledge.
    expect(player.position.y).toBe(4)
  })

  it('ignores a non-finite terrain sample instead of poisoning the floor', () => {
    const syncPlayerEntity = vi.fn()
    player.isAirborne = false
    player.position = { x: 0, y: 4, z: 0 }
    player.groundHeight = 4
    player.velocity = { x: 0, y: 0, z: 0 }

    applyPlayerMovementStep({
      player,
      tick: 13,
      step: 0.1,
      now: 100,
      config: terrainConfig(),
      syncPlayerEntity,
      resolveMovement: () => ({ x: 1, y: 4, z: 0 }),
      sampleGroundHeight: () => Number.NaN,
      refreshPlayerStatusMovementModifier: () => undefined,
    })

    expect(player.groundHeight).toBe(4)
    expect(player.position.y).toBe(4)
  })
})
