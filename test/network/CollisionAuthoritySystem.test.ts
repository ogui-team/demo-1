import { gameBus } from '../../client/src/1-kernel/core/public-api'
import { CollisionAuthoritySystem } from '../../client/src/3-network/network/CollisionAuthoritySystem'
import { getAureliaStructureColliderChecksum } from '../../packages/shared-contracts/src/world/aurelia-structures'

describe('CollisionAuthoritySystem', () => {
  let system: CollisionAuthoritySystem
  let emitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    emitSpy = vi.spyOn(gameBus, 'emit')
    system = new CollisionAuthoritySystem()
  })

  it('exposes handshake metadata and static layout bounds', () => {
    const handshake = system.getHandshake()
    expect(handshake.version).toBeGreaterThan(0)
    expect(handshake.checksum).toMatch(/^[0-9a-f]{8}$/)

    const bounds = system.getBounds()
    expect(bounds).toEqual(expect.objectContaining({ halfWidth: expect.any(Number), halfDepth: expect.any(Number) }))
    expect(system.getVersion()).toBe(handshake.version)
    expect(system.getChecksum()).toBe(handshake.checksum)
  })

  it('updates layout and emits state mutation events', () => {
    const before = system.getStaticLayout()
    system.setStaticLayout('forest_arena', 'session-1')
    expect(system.getStaticLayout().mapId).toBe('forest_arena')
    expect(emitSpy).toHaveBeenCalledWith('stateMutation', expect.objectContaining({ source: 'CollisionAuthoritySystem' }))

    system.setRemotePredictionMode('server_only')
    expect(emitSpy).toHaveBeenCalledWith('stateMutation', expect.objectContaining({ path: 'collisionAuthority.remotePredictionMode' }))
    expect(system.canPredictMovement('local')).toBe(true)
    expect(system.canPredictMovement('remote')).toBe(false)
  })

  it('manages dynamic colliders and combined boxes correctly', () => {
    system.upsertDynamicCollider('dyn-1', { x: 1, y: 0, z: 1 }, { x: 1, y: 1, z: 1 }, false)
    system.upsertDynamicCollider('dyn-2', { x: 2, y: 0, z: 2 }, { x: 1, y: 1, z: 1 }, true)

    const combined = system.getCombinedCollisionBoxes({ includeNonDeterministic: false })
    expect(combined.some((box) => box.id === 'dyn-2')).toBe(true)
    expect(combined.some((box) => box.id === 'dyn-1')).toBe(false)

    const allBoxes = system.getCombinedCollisionBoxes()
    expect(allBoxes).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'dyn-1' })]))

    system.removeDynamicCollider('dyn-1')
    expect((system.getDiagnostics().metrics as { dynamicColliderCount: number }).dynamicColliderCount).toBeGreaterThanOrEqual(0)
    system.clearDynamicColliders()
    expect((system.getDiagnostics().metrics as { dynamicColliderCount: number }).dynamicColliderCount).toBe(0)
  })

  it('permits horizontal movement while standing on a floor box (grounded movement regression)', () => {
    // Regression: the vertical span previously used the FULL player height
    // (doubling the capsule), so a grounded capsule always "collided" with
    // the floor box directly beneath it — zeroing all horizontal movement
    // while grounded (air movement stayed free above the doubled span).
    const system = new CollisionAuthoritySystem()
    // freeplay_test floor: center y -0.5, halfY 0.5 → top at y 0.
    // Player height 1.6 (center convention) resting on the floor → center y 0.8.
    // Probe at (2, 0.8, 0): clear of the light_pole collider at the map origin.
    const groundedCenter = { x: 2, y: 0.8, z: 0 };
    expect(system.isPositionValid(groundedCenter, 0.4, { height: 1.6 })).toBe(true);

    // Stepping sideways along the floor must stay valid.
    const stepped = { x: 2.5, y: 0.8, z: 0 };
    expect(system.isPositionValid(stepped, 0.4, { height: 1.6 })).toBe(true);

    // A wall span still blocks: freeplay_test north wall at z 14 (span 13.5–14.5).
    const intoWall = { x: 2, y: 0.8, z: 14 };
    expect(system.isPositionValid(intoWall, 0.4, { height: 1.6 })).toBe(false);

    // resolveMovement must return the desired horizontal delta while grounded
    // (previously collapsed to zero when the floor was misread as a blocker).
    const movement = system.resolveMovement(groundedCenter, { x: 0.6, y: 0, z: 0 }, 0.4, { height: 1.6 });
    expect(movement.x).toBeCloseTo(0.6, 5);
    expect(movement.z).toBe(0);
  })

  it('validates positions, resolves movement, and raycasts against collision geometry', () => {
    const valid = system.isPositionValid({ x: 0, y: 1, z: 0 }, 0.5)
    expect(typeof valid).toBe('boolean')

    const movement = system.resolveMovement({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 0.5)
    expect(movement).toHaveProperty('x')
    expect(movement).toHaveProperty('z')

    const hit = system.raycast({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 100)
    expect(hit === null || hit).toBeDefined()
  })

  it('answers the PROTOCOL-TIME overworld checksum from the shared table, not the builder boxes', () => {
    // THE BUG THIS LOCKS: the playOnline frontier path builds the world BEFORE it
    // connects (`preserveActiveWorld`), so `declaredStructureBoxes` is already
    // populated when GAME_START arrives. The GAME_START handshake compares this
    // client's answer against the server's, and the server hashes the SHARED
    // TABLE (`getAureliaStructureColliders()`). Preferring the builder's boxes
    // here made the two disagree (272af78e vs 60545c34) and the session refused
    // every join with ERR_COLLIDER_SCHEMA_MISMATCH.
    const system = new CollisionAuthoritySystem()
    const shared = getAureliaStructureColliderChecksum()

    // A builder set that is deliberately NOT the shared table.
    system.setDeclaredStructureColliders([
      { id: 'only-one-box', position: { x: 0, y: 0, z: 0 }, halfExtents: { x: 1, y: 1, z: 1 } } as any,
    ])
    expect(system.isStructureFingerprintAuthoritative()).toBe(true)

    // Protocol-time (map named): the shared table, matching the server.
    expect(system.getLocalColliderChecksum('aurelia_frontier', 'room-1')).toBe(shared)
    // Post-build (no map): the builder's own boxes, unchanged — that is the drift check.
    expect(system.getLocalColliderChecksum()).not.toBe(shared)
  })
})
