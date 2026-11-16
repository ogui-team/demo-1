import { describe, expect, it } from 'vitest'
import {
  isNeutralBiomeClimate,
  resolveBiomeWeights,
} from '@engine/1-kernel/procedural/BiomeInterpolation'
import { WorldSeedGenerator } from '@engine/1-kernel/procedural/WorldSeedGenerator'

/**
 * Daggerfall's two-field climate blend.
 *
 * The terrain used to pick grass/dirt/rock/snow from height and slope alone, so
 * climate never entered the picture. These cases pin the part that matters: the
 * two fields MOVE the blend, and the neutral point is exactly the old behaviour.
 */

function sum(w: { grass: number; dirt: number; rock: number; snow: number }): number {
  return w.grass + w.dirt + w.rock + w.snow
}

describe('resolveBiomeWeights', () => {
  it('is the old height/slope-only behaviour at the neutral point', () => {
    const w = resolveBiomeWeights({ temperature: 0.5, moisture: 0.5 })

    expect(w.snow).toBe(0)
    expect(w.rock).toBe(0)
    expect(w.grass).toBeCloseTo(0.25, 6)
    expect(w.dirt).toBeCloseTo(0.75, 6)
    expect(isNeutralBiomeClimate({ temperature: 0.5, moisture: 0.5 })).toBe(true)
  })

  it('creeps snow down as the climate gets colder', () => {
    const mild = resolveBiomeWeights({ temperature: 0.8, moisture: 0.5 })
    const cold = resolveBiomeWeights({ temperature: 0.1, moisture: 0.5 })

    expect(cold.snow).toBeGreaterThan(mild.snow)
    expect(cold.snow).toBeGreaterThan(0.5)
  })

  it('gives dry climates rock and warm wet climates grass', () => {
    const desert = resolveBiomeWeights({ temperature: 0.9, moisture: 0.05 })
    const jungle = resolveBiomeWeights({ temperature: 0.9, moisture: 0.95 })

    expect(desert.rock).toBeGreaterThan(desert.grass)
    expect(jungle.grass).toBeGreaterThan(desert.grass)
  })

  it('always normalises to 1, including clamped inputs', () => {
    for (const temperature of [-1, 0, 0.5, 1, 2]) {
      for (const moisture of [-1, 0, 0.5, 1, 2]) {
        const w = resolveBiomeWeights({ temperature, moisture, slope: 1 })
        expect(sum(w)).toBeCloseTo(1, 6)
        expect(w.grass).toBeGreaterThanOrEqual(0)
        expect(w.dirt).toBeGreaterThanOrEqual(0)
        expect(w.snow).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('degrades a NaN climate to the neutral row rather than NaN weights', () => {
    const w = resolveBiomeWeights({ temperature: Number.NaN, moisture: Number.NaN })

    expect(Number.isFinite(sum(w))).toBe(true)
    expect(sum(w)).toBeCloseTo(1, 6)
  })
})

describe('WorldSeedGenerator chunk climate', () => {
  it('carries the blend on every chunk layout, deterministically', () => {
    const generator = new WorldSeedGenerator(12345)

    const a = generator.getChunkLayout(3, -2)
    const b = generator.getChunkLayout(3, -2)

    expect(a.biomeWeights).toEqual(b.biomeWeights)
    expect(sum(a.biomeWeights)).toBeCloseTo(1, 6)
    expect(a.biomeWeights).toEqual(
      resolveBiomeWeights({ temperature: a.temperature, moisture: a.moisture }),
    )
  })
})