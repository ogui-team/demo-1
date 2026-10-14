import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  DAY_NIGHT_CYCLE_SECONDS,
  applyDayNightToScene,
  computeTimeOfDay,
  sampleDayNight,
} from '@engine/render/DayNightCycle'

describe('DayNightCycle.sampleDayNight', () => {
  it('puts the sun at its peak and the world at full day at noon (t=0.5)', () => {
    const s = sampleDayNight(0.5)
    expect(s.sunElevationDeg).toBeCloseTo(72, 5)
    expect(s.sunIntensity).toBeCloseTo(3.4, 5)
    expect(s.nightFactor).toBeCloseTo(0, 5)
    // Anchors hit exactly at the gradient ends.
    expect(s.skyTop).toBe(0x4f86c6)
  })

  it('drops the sun below the horizon and the world into full night at midnight (t=0)', () => {
    const s = sampleDayNight(0)
    expect(s.sunElevationDeg).toBeCloseTo(-72, 5)
    expect(s.sunIntensity).toBeCloseTo(0, 5)
    expect(s.nightFactor).toBeCloseTo(1, 5)
    expect(s.skyTop).toBe(0x0a1230)
  })

  it('is warm and at the horizon at sunrise (t=0.25)', () => {
    const s = sampleDayNight(0.25)
    expect(s.sunElevationDeg).toBeCloseTo(0, 5)
    // Horizon warm -> the warm horizon sun colour, exactly (the noon->horizon mix is at 0).
    expect(s.sunColor).toBe(0xff9340)
  })

  it('wraps continuously across midnight (0.999 ~ 0.001, no jump)', () => {
    const before = sampleDayNight(0.9999)
    const after = sampleDayNight(0.0001)
    // Both are deep night; elevation/colours must not jump the way a naive
    // `t*90` degrees model would (0deg vs 90deg) when the clock rolls over.
    expect(before.nightFactor).toBeGreaterThan(0.9)
    expect(after.nightFactor).toBeGreaterThan(0.9)
    expect(before.sunElevationDeg).toBeCloseTo(after.sunElevationDeg, 3)
  })

  it('is deterministic: the same time yields the same sample', () => {
    expect(sampleDayNight(0.37)).toEqual(sampleDayNight(0.37))
  })

  it('is continuous across a small step (no discontinuity mid-day)', () => {
    const a = sampleDayNight(0.4)
    const b = sampleDayNight(0.4 + 0.001)
    expect(Math.abs(a.sunElevationDeg - b.sunElevationDeg)).toBeLessThan(0.6)
    expect(Math.abs(a.sunIntensity - b.sunIntensity)).toBeLessThan(0.05)
  })
})

describe('DayNightCycle.computeTimeOfDay', () => {
  it('maps elapsed seconds onto the [0,1) cycle and wraps', () => {
    expect(computeTimeOfDay(0)).toBeCloseTo(0, 6)
    expect(computeTimeOfDay(DAY_NIGHT_CYCLE_SECONDS / 2)).toBeCloseTo(0.5, 6)
    // A full cycle wraps back to midnight, not 1.0.
    expect(computeTimeOfDay(DAY_NIGHT_CYCLE_SECONDS)).toBeCloseTo(0, 6)
    expect(computeTimeOfDay(DAY_NIGHT_CYCLE_SECONDS * 1.5)).toBeCloseTo(0.5, 6)
  })

  it('honours a start fraction', () => {
    // Start at sunrise (0.25) + a quarter of a cycle -> noon.
    expect(computeTimeOfDay(DAY_NIGHT_CYCLE_SECONDS * 0.25, DAY_NIGHT_CYCLE_SECONDS, 0.25)).toBeCloseTo(0.5, 6)
  })

  it('falls back to the start fraction if cycle length is non-positive', () => {
    expect(computeTimeOfDay(123, 0, 0.3)).toBeCloseTo(0.3, 6)
  })
})

describe('DayNightCycle.applyDayNightToScene', () => {
  it('drives the dominant directional light, the ambient, the fog and the background', () => {
    const scene = new THREE.Scene()
    const dim = new THREE.DirectionalLight(0xffffff, 0.5)
    const bright = new THREE.DirectionalLight(0xffffff, 5)
    const ambient = new THREE.AmbientLight(0x000000, 0.1)
    scene.add(dim, bright, ambient, new THREE.PointLight(0xffffff, 3)) // a point light must be ignored by the sun hunt
    scene.background = new THREE.Color(0x111111)
    scene.fog = new THREE.FogExp2(0x222222, 0.02)

    const sample = sampleDayNight(0.5) // noon
    const result = applyDayNightToScene(scene, sample, new THREE.Vector3(10, 0, 0), 60)

    // Highest-intensity directional is the sun; the point light and the dim sun are untouched.
    expect(result.sun).toBe(bright)
    expect(result.sun!.intensity).toBeCloseTo(3.4, 5)
    expect(dim.intensity).toBeCloseTo(0.5, 5)
    expect(result.ambient).toBe(ambient)
    expect(result.changedBackground).toBe(true)
    expect(result.changedFog).toBe(true)
    // Sun is repositioned ABOVE the anchor (noon elevation is positive).
    expect(result.sun!.position.y).toBeGreaterThan(0)
    expect((scene.fog as THREE.FogExp2).density).toBeCloseTo(sample.fogDensity, 6)
    expect((scene.background as THREE.Color).getHex()).toBe(sample.skyHorizon)
  })

  it('is a no-op on a scene with no lights and never throws', () => {
    const scene = new THREE.Scene()
    const result = applyDayNightToScene(scene, sampleDayNight(0.2))
    expect(result.sun).toBeNull()
    expect(result.ambient).toBeNull()
    expect(result.changedBackground).toBe(false)
    expect(result.changedFog).toBe(false)
  })
})
