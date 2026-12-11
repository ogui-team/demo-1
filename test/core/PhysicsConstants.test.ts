import { PHYSICS_CONSTANTS as clientConstants, validatePhysicsConstants as validateClientPhysicsConstants } from '../../client/src/PhysicsConstants'
import { PHYSICS_CONSTANTS as serverConstants, validatePhysicsConstants as validateServerPhysicsConstants } from '../../server/src/PhysicsConstants'

describe('PhysicsConstants', () => {
  it('exposes the expected client physics keys', () => {
    expect(clientConstants.PLAYER_MOVE_SPEED).toBe(6)
    expect(clientConstants.PLAYER_GRAVITY).toBe(9.8)
    // 0.20 is the live value in all three copies (client, server,
    // shared-contracts). The deleted root `shared/` duplicate pinned 0.05.
    expect(clientConstants.CLIENT_CORRECTION_THRESHOLD).toBe(0.2)
    expect(serverConstants.CLIENT_CORRECTION_THRESHOLD).toBe(clientConstants.CLIENT_CORRECTION_THRESHOLD)
  })

  it('validates successfully for the current client constants', () => {
    expect(() => validateClientPhysicsConstants()).not.toThrow()
  })

  it('validates client and server copies and keeps keys in sync', () => {
    expect(Object.keys(clientConstants).sort()).toEqual(Object.keys(serverConstants).sort())
    expect(() => validateClientPhysicsConstants()).not.toThrow()
    expect(() => validateServerPhysicsConstants()).not.toThrow()
  })
})

