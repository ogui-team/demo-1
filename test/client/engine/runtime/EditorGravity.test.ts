import { it, expect, vi } from 'vitest'
import { applyInput, createMovementRuntimeState, type ApplyInputParams } from '@engine/3-network/network/NetworkMovementPrediction'
import { CollisionAuthoritySystem } from '@engine/3-network/network/CollisionAuthoritySystem'
import { PHYSICS_CONSTANTS } from '@engine/PhysicsConstants'
import type { Entity } from '@engine/1-kernel/core/Entity'

it('falls from a possessed spawn, lands on geometry, and falls again off a ledge', () => {
  let position = { x: 0, y: 8, z: 0 }
  const collision = new CollisionAuthoritySystem()
  collision.clearStaticLayout()
  // World geometry is registered STATIC — `batchRegisterStaticColliders` is what
  // the world builder and the mapColliders layout use — and `resolveMovement`'s
  // floor scan only reads `staticBoxes`. Registering the floor through
  // `upsertDynamicCollider` instead makes the body fall straight through it,
  // which is a different (and unresolved) defect; this test is about gravity.
  collision.batchRegisterStaticColliders([
    { id: 'floor', position: { x: 0, y: -0.5, z: 0 }, halfExtents: { x: 2, y: 0.5, z: 2 } },
  ])
  const entity = {
    id: 'player', type: 'LocalPlayer', isActive: true, lastUsedTime: 0,
    getPosition: () => ({ ...position }), setPosition: (p: typeof position) => { position = p },
    getRotation: () => ({ x: 0, y: 0, z: 0 }), setRotation: vi.fn(),
  } as unknown as Entity
  const runtime = createMovementRuntimeState(0)
  runtime.groundHeight = 8 // forceLocalState historically seeds this with spawn altitude
  const params: ApplyInputParams = {
    binding: { playerId: 'local', entity }, input: {}, dt: 1 / 60, currentTick: 0,
    movementState: new Map([['local', runtime]]),
    collisionResolver: ctx => collision.resolveMovement(ctx.currentPosition, ctx.desiredMovement, ctx.radius, { height: ctx.height }),
    movementFeelDebugConfigs: new Map(), resolvedMovementTuningScratch: {} as ApplyInputParams['resolvedMovementTuningScratch'],
    pendingMovementIntent: new Map(), resolveStatusMovementModifier: () => ({ speedMultiplier: 1, blockMovement: false, impulseOverride: null }),
    localPlayerId: 'local', spatialPartition: { updateEntry: vi.fn() },
  }
  applyInput(params)
  expect(position.y).toBeLessThan(8)
  for (let i = 0; i < 180; i++) applyInput(params)
  // Floor top y 0 + the SHARED standing half-height (1.0) = capsule centre 1.0.
  // This asserted 0.8 for years because the prediction passed a literal height
  // of 1.6 (half 0.8) while server/camera/avatar all stand at +1.0 — the test
  // froze the standing desync it was written next to. See
  // `NetworkMovementPrediction.CLIENT_CAPSULE_HALF_HEIGHT`.
  expect(position.y).toBeCloseTo(PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT, 5)
  expect(runtime.isAirborne).toBe(false)
  position.x = 5
  for (let i = 0; i < 30; i++) applyInput(params)
  expect(position.y).toBeLessThan(0.5)
  expect(runtime.isAirborne).toBe(true)
})
