import { PHYSICS_CONSTANTS, validatePhysicsConstants } from '../../client/src/PhysicsConstants'

describe('Client PhysicsConstants', () => {
  it('exports the client physics constants object and keeps values reasonable', () => {
    expect(PHYSICS_CONSTANTS.PLAYER_JUMP_IMPULSE).toBeGreaterThan(0)
    expect(PHYSICS_CONSTANTS.PLAYER_GRAVITY).toBeGreaterThan(0)
    expect(PHYSICS_CONSTANTS.PLAYER_MOVE_SPEED).toBeGreaterThan(0)
    expect(PHYSICS_CONSTANTS.PLAYER_AIR_CONTROL_FACTOR).toBeGreaterThanOrEqual(0)
    expect(PHYSICS_CONSTANTS.PLAYER_AIR_CONTROL_FACTOR).toBeLessThanOrEqual(1)
  })

  it('validates constants successfully when the client values are good', () => {
    expect(() => validatePhysicsConstants()).not.toThrow()
  })

  it('rejects invalid jump impulse values', () => {
    const original = PHYSICS_CONSTANTS.PLAYER_JUMP_IMPULSE
    const constants = PHYSICS_CONSTANTS as unknown as Record<string, number>
    try {
      constants.PLAYER_JUMP_IMPULSE = 0
      expect(() => validatePhysicsConstants()).toThrow(/Invalid PLAYER_JUMP_IMPULSE/)
    } finally {
      constants.PLAYER_JUMP_IMPULSE = original
    }
  })

  it('rejects invalid gravity values', () => {
    const original = PHYSICS_CONSTANTS.PLAYER_GRAVITY
    const constants = PHYSICS_CONSTANTS as unknown as Record<string, number>
    try {
      constants.PLAYER_GRAVITY = 0
      expect(() => validatePhysicsConstants()).toThrow(/Invalid PLAYER_GRAVITY/)
    } finally {
      constants.PLAYER_GRAVITY = original
    }
  })

  it('rejects invalid move speed values', () => {
    const original = PHYSICS_CONSTANTS.PLAYER_MOVE_SPEED
    const constants = PHYSICS_CONSTANTS as unknown as Record<string, number>
    try {
      constants.PLAYER_MOVE_SPEED = 0
      expect(() => validatePhysicsConstants()).toThrow(/Invalid PLAYER_MOVE_SPEED/)
    } finally {
      constants.PLAYER_MOVE_SPEED = original
    }
  })

  it('rejects invalid air control factor values', () => {
    const original = PHYSICS_CONSTANTS.PLAYER_AIR_CONTROL_FACTOR
    const constants = PHYSICS_CONSTANTS as unknown as Record<string, number>
    try {
      constants.PLAYER_AIR_CONTROL_FACTOR = -1
      expect(() => validatePhysicsConstants()).toThrow(/Invalid PLAYER_AIR_CONTROL_FACTOR/)
    } finally {
      constants.PLAYER_AIR_CONTROL_FACTOR = original
    }
  })
})
