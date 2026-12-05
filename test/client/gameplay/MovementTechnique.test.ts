import { describe, expect, it } from 'vitest'

import {
  applyAirReset,
  canAirPush,
  canAirReset,
  canJump,
  consumeAirPush,
  consumeJump,
  deregisterEntity,
  getMovementState,
  registerMovementTechniques,
  setGrounded,
  activateSpiritWalk,
  isSpiritWalking,
} from '@engine/2-systems/gameplay/systems/movement'

describe('MovementTechniqueSystem', () => {
  afterEach(() => {
    // Clean up any registered entities between tests
    // (no public deregister-all, so we just deregister known ids)
  })

  it('registers techniques and allows jumping', () => {
    registerMovementTechniques('e1', [
      { id: 'double-jump', name: 'Double Jump', maxJumps: 2 },
    ])
    expect(canJump('e1')).toBe(true)
    expect(consumeJump('e1')).toBe(true)
    expect(canJump('e1')).toBe(true) // still 1 left
    expect(consumeJump('e1')).toBe(true)
    expect(canJump('e1')).toBe(false) // exhausted
  })

  it('reset jumps when grounded', () => {
    registerMovementTechniques('e2', [{ id: 'double-jump', name: 'Double Jump', maxJumps: 2 }])
    consumeJump('e2')
    consumeJump('e2')
    expect(canJump('e2')).toBe(false)
    setGrounded('e2', 1000)
    expect(canJump('e2')).toBe(true)
  })

  it('air push available after jumping, consumed once', () => {
    registerMovementTechniques('e3', [{ id: 'double-jump', name: 'Double Jump', maxJumps: 2 }])
    setGrounded('e3', 1000)
    consumeJump('e3') // now in air, 1 jump left
    expect(canAirPush('e3')).toBe(true)
    expect(consumeAirPush('e3')).toBe(true)
    expect(canAirPush('e3')).toBe(false)
  })

  it('air reset restores jumps', () => {
    registerMovementTechniques('e4', [{ id: 'double-jump', name: 'Double Jump', maxJumps: 2 }])
    setGrounded('e4', 1000)
    consumeJump('e4')
    consumeJump('e4')
    expect(canJump('e4')).toBe(false)
    expect(applyAirReset('e4')).toBe(true)
    expect(canJump('e4')).toBe(true)
    expect(consumeJump('e4')).toBe(true)
  })

  it('spirit walk activates and expires', () => {
    registerMovementTechniques('e5', [])
    activateSpiritWalk('e5', 5000, 1000)
    expect(isSpiritWalking('e5', 2000)).toBe(true)
    expect(isSpiritWalking('e5', 6000)).toBe(false)
  })

  it('getMovementState returns current state', () => {
    registerMovementTechniques('e6', [{ id: 'double-jump', name: 'Double Jump', maxJumps: 3 }])
    setGrounded('e6', 100)
    const state = getMovementState('e6')
    expect(state).not.toBeNull()
    expect(state!.jumpsRemaining).toBe(3)
    expect(state!.airDashAvailable).toBe(true)
  })

  it('deregisterEntity removes state', () => {
    registerMovementTechniques('e7', [])
    expect(getMovementState('e7')).not.toBeNull()
    deregisterEntity('e7')
    expect(getMovementState('e7')).toBeNull()
    expect(canJump('e7')).toBe(false)
  })

  it('unknown entity returns false for all queries', () => {
    expect(canJump('unknown')).toBe(false)
    expect(consumeJump('unknown')).toBe(false)
    expect(canAirPush('unknown')).toBe(false)
    expect(applyAirReset('unknown')).toBe(false)
    expect(getMovementState('unknown')).toBeNull()
  })
})
