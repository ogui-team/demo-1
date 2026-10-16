import { CollisionAuthoritySystem } from '../../client/src/3-network/network/CollisionAuthoritySystem'

/**
 * CCD regression (audit gap #24).
 *
 * A body moving faster than the thinnest blocker crosses it in a
 * single frame. The old resolver tested the full destination in one
 * shot: `isPositionValid` at the far side of a thin wall returns
 * true, so the wall was silently tunneled. The fix walks the movement
 * in sub-steps (`PHYSICS_CONSTANTS.CCD_MAX_SUB_STEP = 0.35`) and
 * re-resolves from the accepted position each time.
 *
 * Starts at x = 2, clear of the freeplay_test light_pole at the
 * origin, matching the grounded-movement regression test.
 */
describe('CollisionAuthoritySystem CCD', () => {
  /**
   * A wall 0.1 m thick at x = 8, spanning the full Y range the
   * capsule can occupy. A body at x = 2 moving 8 m in one frame
   * (80 m/s at a 0.1 s frame) would land at x = 10 — past the
   * wall's far face at 8.05 — so the full-step test passes and
   * the body tunnels. With sub-steps the walk stops at the wall's
   * near face (x ≈ 7.9) instead.
   */
  it('stops a fast body in front of a wall thinner than one frame of travel', () => {
    const system = new CollisionAuthoritySystem()
    // Thin wall: center x=8, halfX=0.05 → spans 7.95 … 8.05.
    system.batchRegisterStaticColliders([
      {
        id: 'thin-wall',
        position: { x: 8, y: 0, z: 0 },
        halfExtents: { x: 0.05, y: 3, z: 3 },
      },
    ])

    const start = { x: 2, y: 0.8, z: 0 }
    // 8 m in one frame — 23 sub-steps at CCD_MAX_SUB_STEP 0.35.
    const movement = { x: 8, y: 0, z: 0 }
    const radius = 0.4

    const result = system.resolveMovement(start, movement, radius, { height: 1.6 })

    // The body must NOT reach the far side of the wall.
    expect(result.x).toBeLessThan(7.95)
    // And it must have advanced most of the way — it stopped at the
    // wall, not at the origin.
    expect(result.x).toBeGreaterThan(5)
  })

  it('still permits a slow body to move freely', () => {
    const system = new CollisionAuthoritySystem()
    system.batchRegisterStaticColliders([
      {
        id: 'thin-wall',
        position: { x: 8, y: 0, z: 0 },
        halfExtents: { x: 0.05, y: 3, z: 3 },
      },
    ])

    const start = { x: 2, y: 0.8, z: 0 }
    // 0.2 m — under one sub-step, so the loop runs exactly once.
    const movement = { x: 0.2, y: 0, z: 0 }
    const radius = 0.4

    const result = system.resolveMovement(start, movement, radius, { height: 1.6 })
    expect(result.x).toBeCloseTo(0.2, 5)
  })

  it('subdivides a diagonal move so neither axis tunnels', () => {
    const system = new CollisionAuthoritySystem()
    // Wall on the Z axis, wide enough in X that the diagonal path
    // cannot slip around its edge. Spans x -10…10, z 7.95…8.05.
    system.batchRegisterStaticColliders([
      {
        id: 'thin-wall-z',
        position: { x: 0, y: 0, z: 8 },
        halfExtents: { x: 10, y: 3, z: 0.05 },
      },
    ])

    const start = { x: 2, y: 0.8, z: 2 }
    const movement = { x: 4, y: 0, z: 8 }
    const radius = 0.4

    const result = system.resolveMovement(start, movement, radius, { height: 1.6 })
    // Z must not cross the wall's near face at 7.95.
    expect(result.z).toBeLessThan(7.95)
    expect(result.z).toBeGreaterThan(5)
  })
})