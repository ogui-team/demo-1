import { describe, expect, it } from 'vitest'
import {
  FRONTIER_ARCHETYPES,
  FRONTIER_ARCHETYPE_IDS,
  FRONTIER_PHYSICAL_ARMOR,
  getFrontierPhysicalArmor,
} from '@shared/contracts'

/**
 * The per-class physical armour table (AP-1/AP-6).
 *
 * The table is the PRODUCER the whole physical-damage chain was missing: a
 * split with no profile behind it resolves to its own total, so every hit was
 * a no-op for mitigation. These tests pin the data contract, not the formula
 * (that is `test/kernel/PhysicalDamage.test.ts`).
 */
describe('frontier physical armour table', () => {
  it('has a profile for every archetype', () => {
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      expect(FRONTIER_PHYSICAL_ARMOR[id], id).toBeDefined()
      expect(getFrontierPhysicalArmor(id), id).toBe(FRONTIER_PHYSICAL_ARMOR[id])
    }
  })

  it('keeps the average close to the scalar armor, so the split redistributes rather than rebalances', () => {
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      const profile = FRONTIER_PHYSICAL_ARMOR[id]
      const average = (profile.percent.blunt + profile.percent.pierce + profile.percent.slash) / 3
      const scalar = FRONTIER_ARCHETYPES[id].vitals.armor
      expect(Math.abs(average - scalar), `${id} average ${average} vs scalar ${scalar}`).toBeLessThan(0.06)
    }
  })

  it('uses valid numbers', () => {
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      const profile = FRONTIER_PHYSICAL_ARMOR[id]
      for (const type of ['blunt', 'pierce', 'slash'] as const) {
        expect(profile.flat[type]).toBeGreaterThanOrEqual(0)
        expect(profile.percent[type]).toBeGreaterThanOrEqual(0)
        expect(profile.percent[type]).toBeLessThanOrEqual(1)
      }
    }
  })

  it('returns no armour for an unknown archetype', () => {
    const profile = getFrontierPhysicalArmor('does-not-exist')
    expect(profile).toEqual({
      flat: { blunt: 0, pierce: 0, slash: 0 },
      percent: { blunt: 0, pierce: 0, slash: 0 },
    })
    expect(getFrontierPhysicalArmor(null)).toEqual(profile)
    expect(getFrontierPhysicalArmor(undefined)).toEqual(profile)
  })
})