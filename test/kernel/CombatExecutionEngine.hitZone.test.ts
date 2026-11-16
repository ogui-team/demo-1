import { describe, expect, it } from 'vitest'
import { CombatExecutionEngine, type AttackInput } from '@engine/1-kernel/combat/CombatExecutionEngine'
import { DamageCalculator } from '@engine/1-kernel/gameplay/DamageCalculator'
import { GameplayTagSystem } from '@engine/1-kernel/gameplay/GameplayTagSystem'

/**
 * The zone the engine computed was already correct; what was missing is that it
 * changed nothing. These cases drive the REAL pipeline (hurt-box overlap ->
 * `computeHitLocation` -> `resolveHitLocationEffect` -> `DamageCalculator`) and
 * assert the number that reaches the target, not the label on it.
 */

const HURT_MIN = { x: -0.5, y: 0, z: -0.5 }
const HURT_MAX = { x: 0.5, y: 2, z: 0.5 }

function makeEngine(): CombatExecutionEngine {
  const engine = new CombatExecutionEngine({
    damageCalculator: new DamageCalculator(),
    tagSystem: new GameplayTagSystem(),
  })
  engine.registerHurtBox({ id: 'target_1_hurt', entityId: 'target_1', min: HURT_MIN, max: HURT_MAX })
  return engine
}

function attackAt(yMin: number, yMax: number): AttackInput {
  return {
    attackerId: 'player_1',
    targetId: 'target_1',
    hitBox: {
      id: 'hit_1',
      attackerId: 'player_1',
      min: { x: -0.2, y: yMin, z: -0.2 },
      max: { x: 0.2, y: yMax, z: 0.2 },
    },
    hurtBoxes: [],
    baseDamage: 10,
    damageMultiplier: 0,
    armor: 0,
    resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
    elementalType: 'none',
    elementalDamage: 0,
    isCrit: false,
    critMultiplier: 2,
    knockbackForce: 0,
    staggerDurationMs: 1000,
  }
}

describe('CombatExecutionEngine hit zones', () => {
  it('multiplies damage by the head row and scales stagger', () => {
    const result = makeEngine().resolveAttack(attackAt(1.6, 1.8), 0)

    expect(result.hit).toBe(true)
    expect(result.hitLocation).toBe('head')
    expect(result.hitZone?.kind).toBe('headshot')
    expect(result.hitResult?.finalDamage).toBeCloseTo(17.5, 6)
    expect(result.staggerDurationMs).toBeCloseTo(1500, 6)
  })

  it('keeps the torso row at parity with the flat damage input', () => {
    const result = makeEngine().resolveAttack(attackAt(0.9, 1.1), 0)

    expect(result.hitLocation).toBe('torso')
    expect(result.hitResult?.finalDamage).toBeCloseTo(10, 6)
    expect(result.staggerDurationMs).toBeCloseTo(1000, 6)
  })

  it('reduces a limb hit and hands the caller a slow to apply', () => {
    const result = makeEngine().resolveAttack(attackAt(0.1, 0.3), 0)

    expect(result.hitLocation).toBe('limb')
    expect(result.hitZone?.kind).toBe('limb_cripple')
    expect(result.hitResult?.finalDamage).toBeCloseTo(6.5, 6)
    expect(result.staggerDurationMs).toBeCloseTo(750, 6)
    expect(result.hitZone?.status?.id).toBe('hit_zone_limb_slow')
    expect(result.hitZone?.status?.category).toBe('slow')
  })

  it('reports no zone on a miss', () => {
    // The hurt-box is registered under `target_1_hurt`, but the hit-box is a
    // metre away, so the overlap test fails.
    const input = attackAt(0.1, 0.3)
    const result = makeEngine().resolveAttack(
      { ...input, hitBox: { ...input.hitBox, min: { x: 5, y: 5, z: 5 }, max: { x: 6, y: 6, z: 6 } } },
      0,
    )

    expect(result.hit).toBe(false)
    expect(result.hitZone).toBeNull()
    expect(result.hitLocation).toBeNull()
  })
})