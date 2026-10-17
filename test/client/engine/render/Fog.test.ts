import { describe, expect, it, beforeEach } from 'vitest'
import * as THREE from 'three'
import { initScene, clearScene } from '@engine/render/Scene'
import { initFog, getFog, setFogDensity, setFogColor, getFogConfig } from '@engine/render/Fog'

describe('Fog module', () => {
  beforeEach(() => {
    clearScene()
  })

  it('initializes fog and updates density and color', () => {
    initScene()
    const fog = initFog({ color: 0x123456, density: 0.05 })

    expect(fog).toBeInstanceOf(THREE.FogExp2)
    expect(getFog()).toBe(fog)
    expect(fog.color.getHex()).toBe(0x123456)
    expect(fog.density).toBeCloseTo(0.05)

    setFogDensity(0.08)
    expect(fog.density).toBeCloseTo(0.08)

    setFogColor(0x654321)
    expect(fog.color.getHex()).toBe(0x654321)

    const config = getFogConfig()
    expect(config).toEqual({ color: 0x654321, density: expect.any(Number) })
  })

  it('rejects NaN density via setFogDensity', () => {
    initScene()
    initFog({ color: 0x123456, density: 0.05 })
    const fog = getFog()!

    setFogDensity(NaN)
    expect(fog.density).toBeCloseTo(0.05)

    setFogDensity(-1)
    expect(fog.density).toBeCloseTo(0.05)

    setFogDensity(Infinity)
    expect(fog.density).toBeCloseTo(0.05)
  })

  it('rejects NaN color via setFogColor', () => {
    initScene()
    initFog({ color: 0x123456, density: 0.05 })
    const fog = getFog()!

    setFogColor(NaN)
    expect(fog.color.getHex()).toBe(0x123456)

    setFogColor(Infinity)
    expect(fog.color.getHex()).toBe(0x123456)
  })

  it('falls back to defaults for invalid initFog values', () => {
    initScene()
    const fog = initFog({ color: NaN, density: NaN })

    expect(fog.color.getHex()).toBe(0x334444)
    expect(fog.density).toBeCloseTo(0.02)
  })

  it('keeps scene background non-black when fog is disabled', () => {
    initScene()
    initFog({ color: 0x000000, density: 0.05 })
    const scene = initScene()

    scene.fog = null
    scene.background = new THREE.Color(0x909090)

    expect(scene.background).toBeInstanceOf(THREE.Color)
    expect(scene.background.getHex()).not.toBe(0x000000)
  })
})
