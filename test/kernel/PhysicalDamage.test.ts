import { describe, expect, it } from 'vitest'
import {
  emptyPhysicalArmor,
  physicalTotal,
  resolvePhysicalDamage,
  scalePhysicalSplit,
  type PhysicalArmorProfile,
  type PhysicalDamageSplit,
} from '@engine/1-kernel/gameplay/PhysicalDamage'
import { DamageCalculator } from '@engine/1-kernel/gameplay/DamageCalculator'

function armor(
  flat: Partial<Record<'blunt' | 'pierce' | 'slash', number>>,
  percent: Partial<Record<'blunt' | 'pierce' | 'slash', number>>,
): PhysicalArmorProfile {
  return {
    flat: { blunt: 0, pierce: 0, slash: 0, ...flat },
    percent: { blunt: 0, pierce: 0, slash: 0, ...percent },
  }
}

function split(blunt: number, pierce: number, slash: number): PhysicalDamageSplit {
  return { blunt, pierce, slash }
}

describe('PhysicalDamage', () => {
  it('applies flat absorption first, per class', () => {
    const result = resolvePhysicalDamage(split(10, 10, 10), armor({ blunt: 4, pierce: 0, slash: 0 }, {}))

    expect(result.perType.blunt.final).toBe(6)
    expect(result.perType.blunt.flatAbsorbed).toBe(4)
    expect(result.perType.pierce.final).toBe(10)
    expect(result.perType.slash.final).toBe(10)
    expect(result.final).toBe(26)
  })

  it('applies percent absorption AFTER flat, not before', () => {
    // 10 blunt, 4 flat, 50%: flat first -> 6, then half -> 3.
    // The reverse order would give (10 * 0.5) - 4 = 1, which is a different
    // answer and the reason the order is stated in the docblock.
    const result = resolvePhysicalDamage(split(10, 0, 0), armor({ blunt: 4 }, { blunt: 0.5 }))

    expect(result.perType.blunt.flatAbsorbed).toBe(4)
    expect(result.perType.blunt.percentAbsorbed).toBe(3)
    expect(result.perType.blunt.final).toBe(3)
  })

  it('never lets flat absorption turn a hit into healing', () => {
    const result = resolvePhysicalDamage(split(3, 0, 0), armor({ blunt: 10 }, {}))

    expect(result.perType.blunt.final).toBe(0)
    expect(result.perType.blunt.flatAbsorbed).toBe(3)
    expect(result.final).toBe(0)
  })

  it('clamps a percent above 1 and a negative input to zero', () => {
    const result = resolvePhysicalDamage(split(-5, 0, 0), armor({}, { blunt: 12 }))

    expect(result.perType.blunt.raw).toBe(0)
    expect(result.perType.blunt.final).toBe(0)
    expect(result.raw).toBe(0)
  })

  it('is the identity with an empty profile', () => {
    const packet = split(4, 5, 6)
    const result = resolvePhysicalDamage(packet, emptyPhysicalArmor())

    expect(result.final).toBe(15)
    expect(result.absorbed).toBe(0)
    expect(physicalTotal(packet)).toBe(15)
  })

  it('scales every class before the profile sees it', () => {
    const result = resolvePhysicalDamage(scalePhysicalSplit(split(10, 0, 0), 0.5), armor({ blunt: 4 }, {}))

    expect(result.perType.blunt.raw).toBe(5)
    expect(result.perType.blunt.final).toBe(1)
  })
})

describe('DamageCalculator physical path', () => {
  it('applies the per-class profile and ignores the scalar armor field', () => {
    const calc = new DamageCalculator()
    const result = calc.calculate({
      baseDamage: 0, // the split is the packet
      damageMultiplier: 0,
      armor: 1, // would absorb everything on the legacy path
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
      elementalType: 'none',
      elementalDamage: 0,
      isCrit: false,
      physical: split(10, 0, 0),
      physicalArmor: armor({ blunt: 4 }, {}),
    })

    expect(result.finalDamage).toBe(6)
    expect(result.physical?.perType.blunt.final).toBe(6)
    expect(result.baseDamage).toBe(10)
  })

  it('amplifies each class BEFORE the profile, so a crit is a crit', () => {
    const calc = new DamageCalculator()
    const result = calc.calculate({
      baseDamage: 0,
      damageMultiplier: 0,
      armor: 0,
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
      elementalType: 'none',
      elementalDamage: 0,
      isCrit: true,
      critMultiplier: 2,
      physical: split(10, 0, 0),
      physicalArmor: emptyPhysicalArmor(),
    })

    expect(result.finalDamage).toBe(20)
    expect(result.rawDamage).toBe(20)
  })
})