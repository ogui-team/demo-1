import { describe, expect, it } from 'vitest'
import { HealthSystem } from '../../client/src/2-systems/gameplay/systems/HealthSystem'

/**
 * Why this file was rewritten on 2026-10-01
 * -----------------------------------------
 * It used to test `clampArmorFraction`, an exported helper from
 * `gameModeContextSetup.ts` that normalised a declared armour value with
 * `Math.max(0, Math.min(1, value))`.
 *
 * That helper was not a guard against the armour inversion — it WAS the
 * inversion. `HealthSystem.armor` is a damage-reduction FRACTION and clamps to
 * [0, 1] anyway, so a mode declaring a hit-point POOL (`armor: 15`, which
 * `AureliaFrontierMode` really did ship) was turned into 1.0: 100% damage
 * reduction, an invulnerable player. The old test asserted exactly that —
 *
 *     const dealt = health.applyDamage('player_1', { amount: 50 })
 *     expect(dealt).toBe(0)
 *     expect(health.get('player_1')!.hp).toBe(100)
 *
 * — under the title "cannot produce a fully invulnerable player from a pool
 * value". The test enshrined the bug it claimed to forbid.
 *
 * The helper is gone, and with it the duplicate write path in
 * `gameModeContextSetup.spawnPlayer`. These tests now assert the two properties
 * that actually matter, against `HealthSystem` itself — no wrapper in between,
 * so nothing can reintroduce the conversion while still passing.
 */

/** The three Frontier class fractions, which are the only armour values in use. */
const CLASS_FRACTIONS = [0.35, 0.18, 0.12] as const

describe('HealthSystem.armor unit contract', () => {
  it('applies a declared class fraction as damage reduction', () => {
    // 0.35 reduction on a 50 damage hit leaves 32.5 to deal.
    const health = new HealthSystem()
    health.register('player_1', { maxHp: 100, armor: 0.35 })

    const dealt = health.applyDamage('player_1', { amount: 50 })
    expect(dealt).toBeCloseTo(32.5, 5)
    expect(health.get('player_1')!.hp).toBeCloseTo(67.5, 5)
  })

  it('passes every class fraction through without changing it', () => {
    for (const armor of CLASS_FRACTIONS) {
      const health = new HealthSystem()
      health.register(`player_${armor}`, { maxHp: 100, armor })

      expect(health.get(`player_${armor}`)!.armor).toBe(armor)
      // A fraction must never make the player immune: some damage always lands.
      expect(health.applyDamage(`player_${armor}`, { amount: 50 })).toBeGreaterThan(0)
    }
  })

  it('pins the failure mode: a POOL in the fraction slot becomes total immunity', () => {
    // This is the shipped bug, stated plainly rather than blessed. `armor` is a
    // fraction, so a value above 1 is not "very good armour" — it saturates the
    // clamp at 1.0 and the player takes nothing at all. If this assertion ever
    // starts failing because HealthSystem stopped clamping, the pool/fraction
    // confusion has a second entry point and the real fix belongs there.
    const health = new HealthSystem()
    health.register('player_pool', { maxHp: 100, armor: 15 })

    expect(health.get('player_pool')!.armor).toBe(1)
    expect(health.applyDamage('player_pool', { amount: 50 })).toBe(0)
    expect(health.get('player_pool')!.hp).toBe(100)
  })

  it('absorbs through the shield POOL, which is a separate field with its own unit', () => {
    // The reason the two concepts must stay apart: `maxShield` is an absolute
    // pool in hit points, `armor` a fraction. Order is reduction first, then the
    // pool eats what is left: 50 * (1 - 0.35) = 32.5, of which the 30-point pool
    // absorbs 30, so only 2.5 reaches hp.
    const health = new HealthSystem()
    health.register('player_1', { maxHp: 100, shield: 30, maxShield: 30, armor: 0.35 })

    const dealt = health.applyDamage('player_1', { amount: 50 })
    expect(dealt).toBeCloseTo(32.5, 5) // damage after reduction, pool counted separately
    expect(health.get('player_1')!.shield).toBe(0)
    expect(health.get('player_1')!.hp).toBeCloseTo(97.5, 5)
  })

  it('stays finite across the whole damage path for every class fraction', () => {
    for (const armor of CLASS_FRACTIONS) {
      const health = new HealthSystem()
      health.register(`player_${armor}`, { maxHp: 100, armor })

      health.applyDamage(`player_${armor}`, { amount: 30 })
      expect(Number.isFinite(health.get(`player_${armor}`)!.hp)).toBe(true)
    }
  })
})