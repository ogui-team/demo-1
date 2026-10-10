import { describe, expect, it, vi } from 'vitest'
import {
  applyInput,
  createMovementRuntimeState,
  type ApplyInputParams,
} from '../../client/src/3-network/network/NetworkMovementPrediction'
import { CollisionAuthoritySystem } from '../../client/src/3-network/network/CollisionAuthoritySystem'
import { PHYSICS_CONSTANTS } from '../../client/src/PhysicsConstants'
import { getAureliaWalkableSurfaceHeightAt } from '../../packages/shared-contracts/src/spatial/aurelia-terrain'
import type { Entity } from '../../client/src/1-kernel/core/Entity'

/**
 * THE STANDING CAPSULE PARITY — client prediction vs server authority.
 *
 * The server clamps the authoritative player position to
 * `surface + PLAYER_STANDING_HALF_HEIGHT` every tick on the frontier
 * (`GameSession.sampleGroundHeight` → `MovementRuntime.ts:255`), the avatar
 * mesh hangs `AVATAR_ROOT_OFFSET_Y = PLAYER_STANDING_HALF_HEIGHT` below the
 * entity, the camera subtracts the same constant, and the spawn
 * ground-correction adds it. Prediction used to pass a literal total height
 * of `1.6` (half 0.8) instead — so standing still, the entity settled 0.2 m
 * BELOW the authoritative Y: the avatar rendered sunken into the ground, each
 * reconciliation correction snapped it back up, gravity sank it again. The
 * reported symptom was "the character sinks into the ground every couple of
 * seconds", cadence = correction cadence.
 *
 * The mismatch hid because `PLAYER_COLLISION_RADIUS` (0.8) equals `1.6 / 2`
 * to the digit: the client was internally consistent and only wrong against
 * the server. These tests pin both halves of the contract — what the
 * prediction PASSES DOWN and where it SETTLES.
 */
describe('standing capsule parity (prediction ↔ server)', () => {
  const DT = 1 / 60

  function createHarness(options: {
    position: { x: number; y: number; z: number }
    crouch?: boolean
    collisionResolver: ApplyInputParams['collisionResolver']
  }) {
    let position = { ...options.position }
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
      input: options.crouch ? { crouch: true } : {},
      dt: DT,
      currentTick: 0,
      movementState: new Map([['local', runtime]]),
      collisionResolver: options.collisionResolver,
      movementFeelDebugConfigs: new Map(),
      resolvedMovementTuningScratch: {} as ApplyInputParams['resolvedMovementTuningScratch'],
      pendingMovementIntent: new Map(),
      resolveStatusMovementModifier: () => ({ speedMultiplier: 1, blockMovement: false, impulseOverride: null }),
      localPlayerId: 'local',
      spatialPartition: { updateEntry: vi.fn() },
    }

    return { params, getPosition: () => ({ ...position }) }
  }

  it('hands the SHARED capsule totals to the collision authority — standing and crouch', () => {
    const standingHeights: number[] = []
    const standing = createHarness({
      position: { x: 0, y: 1, z: 0 },
      collisionResolver: (ctx) => {
        standingHeights.push(ctx.height)
        return ctx.desiredMovement
      },
    })
    applyInput(standing.params)

    // Every call — support probe and step alike — carries the same body.
    expect(standingHeights.length).toBeGreaterThan(0)
    expect(new Set(standingHeights)).toEqual(
      new Set([PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT * 2]),
    )
    // The old literal total, for the record: half 0.8 vs the server's 1.0.
    expect(standingHeights).not.toContain(1.6)

    const crouchHeights: number[] = []
    const crouch = createHarness({
      position: { x: 0, y: 1, z: 0 },
      crouch: true,
      collisionResolver: (ctx) => {
        crouchHeights.push(ctx.height)
        return ctx.desiredMovement
      },
    })
    applyInput(crouch.params)

    // Crouch was worse still: the literal 0.9 was used as a TOTAL (half 0.45)
    // while the server resolves the crouch capsule at half 0.9.
    expect(crouchHeights.length).toBeGreaterThan(0)
    expect(new Set(crouchHeights)).toEqual(
      new Set([PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT * 2]),
    )
  })

  it('settles standing still at the SERVER stance: surface + PLAYER_STANDING_HALF_HEIGHT', () => {
    // The real shared terrain function — the same one both sides delegate to
    // (`GameSession.sampleGroundHeight` on the server,
    // `getAureliaTerrainHeight` on the client). Coordinates: the spawn meadow.
    const surface = getAureliaWalkableSurfaceHeightAt(178, 128)

    const collision = new CollisionAuthoritySystem()
    collision.clearStaticLayout()
    collision.setTerrainHeightSampler({
      sample: (x, z) => getAureliaWalkableSurfaceHeightAt(x, z),
      isWalkable: () => true,
    })

    // Drop in from 1 m above: the capsule must LAND on the server's stance,
    // not merely stay where it started.
    const harness = createHarness({
      position: { x: 178, y: surface + 1, z: 128 },
      collisionResolver: (ctx) => collision.resolveMovement(
        ctx.currentPosition,
        ctx.desiredMovement,
        ctx.radius,
        { height: ctx.height },
      ),
    })

    for (let i = 0; i < 240; i += 1) applyInput(harness.params)

    // The authoritative stance, byte for byte: this is the exact formula the
    // server writes into `player.groundHeight + half` each tick.
    const serverStance = surface + PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT
    expect(harness.getPosition().y).toBeCloseTo(serverStance, 5)

    // The old prediction-only stance must be gone — that 0.2 m gap WAS the
    // sink-into-the-ground cycle (avatar feet render at entity.y − 1.0, so at
    // surface + 0.8 they stood 0.2 m INSIDE the terrain).
    expect(harness.getPosition().y).not.toBeCloseTo(surface + 0.8, 2)
  })

  it('keeps the stance through a standing-still hold (no slow drift below the server line)', () => {
    const surface = getAureliaWalkableSurfaceHeightAt(178, 128)

    const collision = new CollisionAuthoritySystem()
    collision.clearStaticLayout()
    collision.setTerrainHeightSampler({
      sample: (x, z) => getAureliaWalkableSurfaceHeightAt(x, z),
      isWalkable: () => true,
    })

    const harness = createHarness({
      position: { x: 178, y: surface + PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT, z: 128 },
      collisionResolver: (ctx) => collision.resolveMovement(
        ctx.currentPosition,
        ctx.desiredMovement,
        ctx.radius,
        { height: ctx.height },
      ),
    })

    // A full second at rest — exactly the "user stands on the meadow" scenario
    // from the bug report.
    for (let i = 0; i < 60; i += 1) applyInput(harness.params)

    expect(harness.getPosition().y).toBeCloseTo(
      surface + PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT,
      6,
    )
  })
})
