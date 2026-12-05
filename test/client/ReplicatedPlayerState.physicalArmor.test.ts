import { describe, expect, it } from 'vitest'
import { ReplicatedPlayerState, sanitizePhysicalArmor } from '@engine/2-systems/gameplay/game/ReplicatedPlayerState'

/**
 * The wire sanitizer for the per-class physical armour profile.
 *
 * The profile is a plain record so it can cross the network. A malformed one
 * must degrade to NO armour (null), never to NaN — `resolvePhysicalDamage` would
 * clamp a number, but a profile with a missing `flat` would throw before it got
 * there.
 */
describe('physical armour replication', () => {
  it('rejects absent or non-object input', () => {
    expect(sanitizePhysicalArmor(null)).toBeNull()
    expect(sanitizePhysicalArmor(undefined)).toBeNull()
    expect(sanitizePhysicalArmor(42)).toBeNull()
    expect(sanitizePhysicalArmor({})).toBeNull()
    expect(sanitizePhysicalArmor({ flat: { blunt: 1 } })).toBeNull()
  })

  it('fills missing classes with zero', () => {
    expect(sanitizePhysicalArmor({ flat: { blunt: 5 }, percent: { pierce: 0.5 } })).toEqual({
      flat: { blunt: 5, pierce: 0, slash: 0 },
      percent: { blunt: 0, pierce: 0.5, slash: 0 },
    })
  })

  it('clamps negatives and out-of-range percents', () => {
    expect(sanitizePhysicalArmor({ flat: { blunt: -1, pierce: 2 }, percent: { blunt: 2, slash: -1 } })).toEqual({
      flat: { blunt: 0, pierce: 2, slash: 0 },
      percent: { blunt: 1, pierce: 0, slash: 0 },
    })
  })

  it('stores a sanitized profile on the replicated state', () => {
    const state = new ReplicatedPlayerState() as unknown as {
      physicalArmor: {
        flat: { blunt: number; pierce: number; slash: number }
        percent: { blunt: number; pierce: number; slash: number }
      } | null
    }
    state.physicalArmor = {
      flat: { blunt: 3, pierce: 0, slash: 0 },
      percent: { blunt: 0.4, pierce: 0, slash: 0 },
    }

    expect(state.physicalArmor?.flat.blunt).toBe(3)
    expect(state.physicalArmor?.percent.blunt).toBeCloseTo(0.4)

    state.physicalArmor = null
    expect(state.physicalArmor).toBeNull()
  })
})