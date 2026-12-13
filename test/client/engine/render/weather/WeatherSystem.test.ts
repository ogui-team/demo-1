/**
 * WeatherSystem — Regionslogik und Lebenszyklus.
 *
 * Pinned behaviour:
 * - auto-Modus: Gel‰nde ¸ber snowThreshold schneit, darunter regnet
 * - manueller Modus (rain/snow) ¸berschreibt die Region
 * - off deaktiviert beide Emitter
 * - dispose entfernt beide Meshes aus der Szene und stoppt den Tick
 */

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { WeatherSystem } from '@engine/render/weather/WeatherSystem'
import { qualityTierController } from '@engine/2-systems/render/QualityTier'

function makeSceneCamera() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(0, 5, 0)
  return { scene, camera }
}

function weatherSystem(
  scene: THREE.Scene,
  camera: THREE.Camera,
  getPlayerPosition: () => { x: number; y: number; z: number } | null,
  getTerrainHeight: (x: number, z: number) => number,
  opts: { snowThreshold?: number } = {},
) {
  const sys = new WeatherSystem({
    scene,
    camera,
    getPlayerPosition,
    getTerrainHeight,
    snowThreshold: opts.snowThreshold,
  })
  sys.setMode('auto')
  sys.setIntensity(1)
  return sys
}

describe('WeatherSystem', () => {
  it('auto-Modus: hohes Gel‰nde schneit', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: 10 }),
      () => 40, // Berg
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    for (let i = 0; i < 10; i++) sys.update(1 / 60)
    expect(sys.getState().region).toBe('snow')
    expect(sys.getState().snowParticles).toBeGreaterThan(0)
    expect(sys.getState().rainParticles).toBe(0)
    sys.dispose()
  })

  it('auto-Modus: tiefes Gel‰nde regnet', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: -10 }),
      () => 5, // Tiefl‚nd
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    for (let i = 0; i < 10; i++) sys.update(1 / 60)
    expect(sys.getState().region).toBe('rain')
    expect(sys.getState().rainParticles).toBeGreaterThan(0)
    expect(sys.getState().snowParticles).toBe(0)
    sys.dispose()
  })

  it('manueller Modus regnet unabh‰ngig von der Hˆhe', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: 0 }),
      () => 50, // Berg, w¸rde auto = schnee
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    sys.setMode('rain')
    for (let i = 0; i < 10; i++) sys.update(1 / 60)
    expect(sys.getState().region).toBe('snow') // Gel‰nde sagt Schnee…
    expect(sys.getState().rainParticles).toBeGreaterThan(0) // …aber Modus erzwingt Regen
    expect(sys.getState().snowParticles).toBe(0)
    sys.dispose()
  })

  it('dispose entfernt beide Wetter-Meshes aus der Szene', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: 0 }),
      () => 10,
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    sys.setMode('rain')
    for (let i = 0; i < 10; i++) sys.update(1 / 60)
    expect(scene.children.some((c) => (c as { name?: string }).name === 'weather_rain')).toBe(true)
    sys.dispose()
    expect(scene.children.some((c) => (c as { name?: string }).name === 'weather_rain')).toBe(false)
    expect(scene.children.some((c) => (c as { name?: string }).name === 'weather_snow')).toBe(false)
  })

  it('off deaktiviert beide Emitter, la‰uft aber weiter (active bleibt true)', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: 0 }),
      () => 50, // Berg
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    sys.setMode('off')
    for (let i = 0; i < 10; i++) sys.update(1 / 60)
    expect(sys.getState().rainParticles).toBe(0)
    expect(sys.getState().snowParticles).toBe(0)
    expect(sys.getState().active).toBe(true)
    sys.dispose()
  })

  it('attach liefert einen Disposer, der den Tick stoppt', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: 0 }),
      () => 5,
      { snowThreshold: 30 },
    )
    const stopped: number[] = []
    const unsub = sys.attach((cb) => {
      stopped.push(1)
      cb(1 / 60)
      return () => {}
    })
    sys.setMode('rain')
    unsub()
    expect(stopped).toEqual([1])
    sys.dispose()
  })

  it('setWeatherPreset mapped storm_front auf Regen, clear_night auf aus', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: 0 }),
      () => 50, // Berg w¸rde auto = schnee
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    sys.setWeatherPreset('storm_front')
    expect(sys.getState().mode).toBe('rain')
    sys.setWeatherPreset('clear_night')
    expect(sys.getState().mode).toBe('off')
    sys.dispose()
  })

  it('getState liefert mode, intensity, region', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => ({ x: 0, y: 5, z: 0 }),
      () => 10,
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    sys.setIntensity(0.5)
    const state = sys.getState()
    expect(state.intensity).toBe(0.5)
    expect(state.region).toBe('rain')
    expect(typeof state.mode).toBe('string')
    sys.dispose()
  })

  it('skaliert die Preset-Intensität mit dem Quality-Tier-Partikelmultiplikator', () => {
    // setWeatherPreset liest particleCapacityMultiplier zur Apply-Zeit:
    // storm_front ist Basis-Intensität 1, also 0.4 auf Low und 1.0 auf High.
    // Entfernt man den Multiplikator, schlägt der Low-Fall fehl (1 statt 0.4).
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(scene, camera, () => null, () => 0)
    try {
      qualityTierController.setTier('low')
      sys.setWeatherPreset('storm_front')
      expect(sys.getState().intensity).toBeCloseTo(0.4, 6)

      qualityTierController.setTier('high')
      sys.setWeatherPreset('storm_front')
      expect(sys.getState().intensity).toBeCloseTo(1, 6)

      // setIntensity bleibt absolut (direkte Aufrufer/Tests umgehen das Tier).
      sys.setIntensity(0.5)
      expect(sys.getState().intensity).toBe(0.5)
    } finally {
      qualityTierController.setTier('low')
      sys.dispose()
    }
  })

  it('ohne Spielerposition ist die Region null und es zeichnet nichts', () => {
    const { scene, camera } = makeSceneCamera()
    const sys = weatherSystem(
      scene,
      camera,
      () => null,
      () => 50,
      { snowThreshold: 30 },
    )
    sys.attach(() => () => {})
    sys.setIntensity(1)
    sys.setMode('auto')
    for (let i = 0; i < 10; i++) sys.update(1 / 60)
    expect(sys.getState().region).toBeNull()
    expect(sys.getState().rainParticles).toBe(0)
    expect(sys.getState().snowParticles).toBe(0)
    sys.dispose()
  })
})
