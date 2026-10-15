import { describe, expect, it, vi, afterEach } from 'vitest'
import * as THREE from 'three'
import {
  buildAtmosphericSkyUniforms,
  computeSunMoonDirections,
  ATMOSPHERIC_WEATHER_PRESETS,
} from '@engine/render/sky/AtmosphericSkyContract'
import { AtmosphericSkyCoordinator } from '@engine/render/sky/AtmosphericSkyCoordinator'
import { readAtmosphericSkyOptions } from '@engine/4-runtime/runtime/coordinators/AtmosphericSkyRuntime'

const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() }

describe('AtmosphericSkyContract.buildAtmosphericSkyUniforms', () => {
  it('declares every uniform the shader reads, at construction', () => {
    const u = buildAtmosphericSkyUniforms()
    for (const key of [
      'uTimeSeconds', 'uResolution', 'uCameraLocalPos', 'uSunDirection', 'uMoonDirection',
      'uMoonPhase', 'uEclipseAmount', 'uCoverage', 'uDensity', 'uCloudScale', 'uCirrus',
      'uWindOffset', 'uPrecipitation', 'uStarVisibility', 'uMoonVisibility', 'uNightAmbient',
      'uSkyTop', 'uSkyHorizon', 'uMoonColor', 'uFogColor',
    ]) {
      expect(u[key], `missing uniform ${key}`).toBeDefined()
      expect(u[key].value).toBeDefined()
    }
  })
})

describe('AtmosphericSkyContract.computeSunMoonDirections', () => {
  it('puts the sun at the zenith at noon and below the horizon at midnight', () => {
    computeSunMoonDirections(0.5, dirs)
    expect(dirs.sunDirection.y).toBeGreaterThan(0.9)
    computeSunMoonDirections(0.0, dirs)
    expect(dirs.sunDirection.y).toBeLessThan(-0.9)
  })

  it('puts the moon up at night (anti-solar)', () => {
    computeSunMoonDirections(0.0, dirs) // midnight
    expect(dirs.sunDirection.y).toBeLessThan(0)
    expect(dirs.moonDirection.y).toBeGreaterThan(0.5)
  })

  it('returns unit-length directions and is deterministic', () => {
    computeSunMoonDirections(0.37, dirs)
    const s = dirs.sunDirection.clone()
    const m = dirs.moonDirection.clone()
    expect(s.length()).toBeCloseTo(1, 6)
    expect(m.length()).toBeCloseTo(1, 6)
    computeSunMoonDirections(0.37, dirs)
    expect(dirs.sunDirection.x).toBeCloseTo(s.x, 10)
    expect(dirs.moonDirection.y).toBeCloseTo(m.y, 10)
  })
})

describe('AtmosphericSkyContract.weather presets', () => {
  it('returns fresh mutable instances (no shared state between callers)', () => {
    const a = ATMOSPHERIC_WEATHER_PRESETS.clear_night()
    const b = ATMOSPHERIC_WEATHER_PRESETS.clear_night()
    expect(a).not.toBe(b)
    a.cloudCoverage = 0.9
    expect(b.cloudCoverage).toBeLessThan(0.9)
  })
})

describe('readAtmosphericSkyOptions', () => {
  it('is OFF unless ?sky=1 (no scene/test changes by default)', () => {
    expect(readAtmosphericSkyOptions('').enabled).toBe(false)
    expect(readAtmosphericSkyOptions('?sky=0').enabled).toBe(false)
  })

  it('parses weather + time + moon when enabled', () => {
    expect(readAtmosphericSkyOptions('?sky=1')).toEqual({
      enabled: true, weather: 'clear_night', timeOfDay: undefined, moonPhase: undefined,
    })
    expect(readAtmosphericSkyOptions('?sky=1&sky_weather=storm_front&sky_time=0.8&sky_moon=0.3')).toEqual({
      enabled: true, weather: 'storm_front', timeOfDay: 0.8, moonPhase: 0.3,
    })
  })
})

describe('AtmosphericSkyCoordinator', () => {
  afterEach(() => vi.restoreAllMocks())

  const makeDeps = () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 100)
    camera.position.set(12, 4, -7)
    return { scene, camera }
  }

  it('anchors the dome to the camera every frame (floating-origin safe) and dispatches uniforms', () => {
    const { scene, camera } = makeDeps()
    let frameCb: ((dt: number) => void) | null = null
    const onUpdate = (cb: (dt: number) => void) => { frameCb = cb; return () => { frameCb = null } }

    const coord = new AtmosphericSkyCoordinator({ getScene: () => scene, getCamera: () => camera }, { radius: 100 })
    expect(coord.isAttached()).toBe(false)
    coord.attach(onUpdate)

    // Dome is in the scene, not frustum-culled, in the background queue.
    expect(scene.children.length).toBe(1)
    const mesh = scene.children[0] as THREE.Mesh
    expect(mesh.frustumCulled).toBe(false)
    expect(mesh.renderOrder).toBe(-1000)

    // Move the camera (simulating a walk plus any origin rebase), tick a frame.
    camera.position.set(5000, 40, -8200)
    frameCb!(0.016)
    expect(mesh.position.x).toBe(5000)
    expect(mesh.position.y).toBe(40)
    expect(mesh.position.z).toBe(-8200)

    // Time-of-day drives the sun direction uniform.
    coord.setTimeOfDay(0.5) // noon
    const uniforms = (mesh.material as THREE.ShaderMaterial).uniforms
    expect(uniforms.uSunDirection.value instanceof THREE.Vector3).toBe(true)
    expect((uniforms.uSunDirection.value as THREE.Vector3).y).toBeGreaterThan(0.9)
    expect(uniforms.uTimeSeconds.value).toBeGreaterThan(0)

    coord.dispose()
  })

  it('fades the stars and the moon out as the sun rises, and back in as it sets', () => {
    const { scene, camera } = makeDeps();
    const coord = new AtmosphericSkyCoordinator({ getScene: () => scene, getCamera: () => camera });
    coord.attach(() => () => {});
    const mesh = scene.children[0] as THREE.Mesh;
    const uniforms = (mesh.material as THREE.ShaderMaterial).uniforms;

    // Noon: the sun is at the zenith, so the field must be gone. It used to be
    // drawn at full visibility all day, because the uniform was nothing but the
    // weather preset's own number — a "night sky" that stayed on after sunrise.
    coord.setTimeOfDay(0.5);
    coord.update(1);
    expect(uniforms.uStarVisibility.value as number).toBeCloseTo(0, 6);
    expect(uniforms.uMoonVisibility.value as number).toBeCloseTo(0, 6);

    // Midnight: the sun is down, so the preset's visibility is used verbatim.
    coord.setTimeOfDay(0);
    coord.update(2);
    expect(uniforms.uStarVisibility.value as number).toBeGreaterThan(0.8);

    // In between the fade is monotonic, so a half-lit sky never blinks.
    let previous = 1;
    for (let t = 0.22; t <= 0.36; t += 0.01) {
      coord.setTimeOfDay(t);
      coord.update(3);
      const value = uniforms.uStarVisibility.value as number;
      expect(value).toBeLessThanOrEqual(previous + 1e-9);
      previous = value;
    }

    coord.dispose();
  });

  it('dispose() is idempotent, removes the mesh, and releases geometry + material', () => {
    const geometryDispose = vi.spyOn(THREE.SphereGeometry.prototype, 'dispose')
    const materialDispose = vi.spyOn(THREE.ShaderMaterial.prototype, 'dispose')
    const { scene, camera } = makeDeps()
    const onUpdate = () => () => {}

    const coord = new AtmosphericSkyCoordinator({ getScene: () => scene, getCamera: () => camera })
    coord.attach(onUpdate)
    expect(scene.children.length).toBe(1)

    coord.dispose()
    expect(scene.children.length).toBe(0)
    expect(coord.isAttached()).toBe(false)
    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)

    // Second dispose must not double-free or throw.
    coord.dispose()
    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
  })

  it('unregisters the frame loop on dispose (no orphan driver left running)', () => {
    const { scene, camera } = makeDeps()
    let frameCb: ((dt: number) => void) | null = () => {}
    const onUpdate = (cb: (dt: number) => void) => { frameCb = cb; return () => { frameCb = null } }
    const coord = new AtmosphericSkyCoordinator({ getScene: () => scene, getCamera: () => camera })
    coord.attach(onUpdate)
    expect(typeof frameCb).toBe('function')
    coord.dispose()
    expect(frameCb).toBeNull()
  })
})
