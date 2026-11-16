import { describe, expect, it } from 'vitest'
import { classifyHitLocation, resolveHitLocationEffect } from '@engine/1-kernel/combat/HitLocationEffects'

describe('HitLocationEffects', () => {
  it('multiplies damage and stagger for a head hit', () => {
    const head = resolveHitLocationEffect('head')

    expect(head.kind).toBe('headshot')
    expect(head.damageMultiplier).toBeGreaterThan(1)
    expect(head.staggerMultiplier).toBeGreaterThan(1)
    expect(head.status).toBeNull()
  })

  it('leaves a torso hit untouched', () => {
    const torso = resolveHitLocationEffect('torso')

    expect(torso.damageMultiplier).toBe(1)
    expect(torso.staggerMultiplier).toBe(1)
    expect(torso.status).toBeNull()
  })

  it('trades limb damage for a slow', () => {
    const limb = resolveHitLocationEffect('limb')

    expect(limb.kind).toBe('limb_cripple')
    expect(limb.damageMultiplier).toBeLessThan(1)
    expect(limb.status).not.toBeNull()
    expect(limb.status?.category).toBe('slow')
    // A slow is a MULTIPLIER: 0.75 keeps three quarters of the movement speed.
    expect(limb.status?.magnitude).toBeGreaterThan(0)
    expect(limb.status?.magnitude).toBeLessThan(1)
    expect(limb.status?.durationSec).toBeGreaterThan(0)
  })

  it('returns the torso row for an unknown location rather than undefined', () => {
    // A caller that has to null-check a zone will eventually skip the multiplier
    // entirely; a total function cannot.
    const unknown = resolveHitLocationEffect('tail')

    expect(unknown.location).toBe('torso')
    expect(unknown.damageMultiplier).toBe(1)
  })

  it('classifies by the 25/75 height bands', () => {
    // A 2 m body standing on y=0.
    expect(classifyHitLocation(1.8, 0, 2)).toBe('head')
    expect(classifyHitLocation(1.0, 0, 2)).toBe('torso')
    expect(classifyHitLocation(0.2, 0, 2)).toBe('limb')
    // The band edges are strict: exactly on the line is the row below.
    expect(classifyHitLocation(1.5, 0, 2)).toBe('torso')
    expect(classifyHitLocation(0.5, 0, 2)).toBe('torso')
  })

  it('degrades a degenerate box to the torso instead of inventing a head', () => {
    expect(classifyHitLocation(1, 1, 1)).toBe('torso')
    expect(classifyHitLocation(1, Number.NaN, 2)).toBe('torso')
  })
})