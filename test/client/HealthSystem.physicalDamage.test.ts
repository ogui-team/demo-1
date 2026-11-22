import { describe, expect, it } from 'vitest'
import { HealthSystem } from '@engine/2-systems/gameplay/systems/HealthSystem'

/**
 * The live chokepoint. `CombatExecutionEngine` is not on the gameplay damage
 * path (`WeaponSystem` -> `HealthSystem.applyDamage`), so the split has to work
 * THERE or the feature exists only in a kernel pipeline nothing calls.
 */

describe('HealthSystem physical damage split', () => {
  it('uses the per-class profile instead of the scalar armour fraction', () => {
    const health = new HealthSystem()
    health.register('target_1', {
      maxHp: 100,
      armor: 1, // would absorb everything on the scalar path
      physicalArmor: {
        flat: { blunt: 4, pierce: 0, slash: 0 },
        percent: { blunt: 0, pierce: 0, slash: 0 },
      },
    })

    const dealt = health.applyDamage('target_1', {
      amount: 0, // ignored: the split is the packet
      type: 'melee',
      physical: { blunt: 10, pierce: 0, slash: 0 },
    })

    expect(dealt).toBe(6)
    expect(health.get('target_1')?.hp).toBe(94)
  })

  it('keeps the scalar armour path for hits without a split', () => {
    const health = new HealthSystem()
    health.register('target_1', { maxHp: 100, armor: 0.5 })

    const dealt = health.applyDamage('target_1', { amount: 20, type: 'bullet' })

    expect(dealt).toBe(10)
    expect(health.get('target_1')?.hp).toBe(90)
  })

  it('reports the split total as the event amount, not the ignored scalar', () => {
    const health = new HealthSystem()
    health.register('target_1', { maxHp: 100 })
    let seen = -1
    health.onDamage((event) => { seen = event.amount })

    health.applyDamage('target_1', {
      amount: 999,
      type: 'melee',
      physical: { blunt: 2, pierce: 3, slash: 4 },
    })

    expect(seen).toBe(9)
  })

  it('can change armour after spawn', () => {
    const health = new HealthSystem()
    health.register('target_1', { maxHp: 100 })

    health.setPhysicalArmor('target_1', {
      flat: { blunt: 0, pierce: 0, slash: 5 },
      percent: { blunt: 0, pierce: 0, slash: 0 },
    })

    const dealt = health.applyDamage('target_1', {
      amount: 0,
      physical: { blunt: 0, pierce: 0, slash: 8 },
    })

    expect(dealt).toBe(3)
  })

  it('reports the zone on the damage event', () => {
    const health = new HealthSystem()
    health.register('target_1', { maxHp: 100 })
    let seen: string | undefined
    health.onDamage((event) => { seen = event.hitLocation })

    health.applyDamage('target_1', { amount: 5, hitLocation: 'head' })

    expect(seen).toBe('head')
  })

  // AP-6: the zone is a DAMAGE fact, not feedback. Before this, `hitLocation`
  // was recorded on the event and never multiplied, so the 1.75x head / 0.65x
  // limb table was dead on the living path.
  it('applies the head zone multiplier', () => {
    const health = new HealthSystem()
    health.register('target_1', { maxHp: 100 })

    const dealt = health.applyDamage('target_1', { amount: 20, hitLocation: 'head' })

    expect(dealt).toBe(35)
    expect(health.get('target_1')?.hp).toBe(65)
  })

  it('applies the limb zone multiplier', () => {
    const health = new HealthSystem()
    health.register('target_1', { maxHp: 100 })

    const dealt = health.applyDamage('target_1', { amount: 20, hitLocation: 'limb' })

    expect(dealt).toBe(13)
    expect(health.get('target_1')?.hp).toBe(87)
  })

  it('scales the physical split by the zone multiplier', () => {
    const health = new HealthSystem()
    health.register('target_1', { maxHp: 100 })

    const dealt = health.applyDamage('target_1', {
      amount: 0,
      physical: { blunt: 10, pierce: 0, slash: 0 },
      hitLocation: 'head',
    })

    expect(dealt).toBeCloseTo(17.5)
    expect(health.get('target_1')?.hp).toBeCloseTo(82.5)
  })

  it('returns false when the entity is not registered', () => {
    const health = new HealthSystem()
    expect(health.setPhysicalArmor('nobody', {
      flat: { blunt: 0, pierce: 0, slash: 0 },
      percent: { blunt: 0, pierce: 0, slash: 0 },
    })).toBe(false)
  })
})