import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  DAY_NIGHT_CYCLE_SECONDS,
  C_MOONRISE_HORIZON,
  FOG_DENSITY_DAY,
  FOG_DENSITY_NIGHT,
  MOONRISE_BAND_DEG,
  applyDayNightToScene,
  computeSunMoonDirections,
  computeTimeOfDay,
  sampleDayNight,
  sampleNightHorizonColors,
  visibilityToFogDensity,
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
    // 0x01020a: NEAR-BLACK, not the old blue-violet 0x0a1230. The blue survived
    // every fog darkening and read as a blue band above the horizon; it is the
    // "blue distance haze" one layer up.
    expect(s.skyTop).toBe(0x01020a)
    // 0x04060c: the horizon is near-black AND is now the SAME colour as the fog
    // and half the ambient. The night used to be three blues (horizon 0x151b30,
    // ambient 0x2b3550, fog of its own) and the far hills faded into a colour no
    // sky ever painted.
    expect(s.skyHorizon).toBe(0x04060c)
    expect(s.fogColor).toBe(s.skyHorizon)
  })

  it('goes DARKER at night, on every axis that used to keep it bright', () => {
    const night = sampleDayNight(0)
    const day = sampleDayNight(0.5)
    // Fog is DENSER at night: far hills leave the frame instead of hanging in a
    // haze. It used to be 0.011 — thinner than the 0.006 day end, which is
    // backwards for a night that is supposed to close in.
    expect(night.fogDensity).toBeGreaterThan(day.fogDensity)
    // Ambient is far lower. 0.34 of blue-grey fill reads as an overcast evening.
    expect(night.ambientIntensity).toBeLessThan(day.ambientIntensity * 0.3)
    expect(night.ambientIntensity).toBeLessThan(0.15)
  })

  it('derives the night ambient FROM the horizon, not from a third blue', () => {
    const night = sampleDayNight(0)
    const horizon = new THREE.Color(night.skyHorizon)
    const ambient = new THREE.Color(night.ambientColor)
    // At full night the fill IS the horizon colour (dayFactor is 0, so every lerp
    // lands on its night end). The point is not that they differ — it is that the
    // ambient no longer carries a blue of its own: it used to be 0x2b3550 while the
    // horizon was 0x151b30, so the fill and the fog disagreed in hue.
    expect(ambient.getHex()).toBe(horizon.getHex())
    // Mid-cycle the two stay in the same hue FAMILY: whichever way the horizon
    // leans (cool at dusk, warm at noon), the ambient leans the same way. That is
    // the whole point — the fill used to be an independent blue while the horizon
    // was near-black, and a fill with no relation to the sky is exactly the haze.
    for (const t of [0.05, 0.2, 0.33, 0.5, 0.7, 0.95]) {
      const s = sampleDayNight(t)
      const horizonColour = new THREE.Color(s.skyHorizon)
      const ambientColour = new THREE.Color(s.ambientColor)
      const horizonLean = horizonColour.r - horizonColour.b
      const ambientLean = ambientColour.r - ambientColour.b
      expect(Math.sign(ambientLean), `ambient/horizon disagree in hue at t=${t}`)
        .toBe(Math.sign(horizonLean))
    }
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

describe('DayNightCycle.computeSunMoonDirections', () => {
  it('puts the sun up at noon and down at midnight, and the moon the other way round', () => {
    const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() }
    computeSunMoonDirections(0.5, dirs)
    expect(dirs.sunDirection.y).toBeGreaterThan(0.9)
    expect(dirs.moonDirection.y).toBeLessThan(-0.9)

    computeSunMoonDirections(0, dirs)
    expect(dirs.sunDirection.y).toBeLessThan(-0.9)
    expect(dirs.moonDirection.y).toBeGreaterThan(0.9)
  })

  it('returns UNIT directions (an unnormalised one becomes an implicit scale)', () => {
    const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() }
    for (const t of [0, 0.13, 0.25, 0.4, 0.5, 0.62, 0.75, 0.88, 0.99]) {
      computeSunMoonDirections(t, dirs)
      expect(dirs.sunDirection.length()).toBeCloseTo(1, 6)
      expect(dirs.moonDirection.length()).toBeCloseTo(1, 6)
    }
  })

  it('keeps the two bodies on one model: they are anti-parallel on the XZ plane', () => {
    const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() }
    for (const t of [0.05, 0.31, 0.58, 0.9]) {
      computeSunMoonDirections(t, dirs)
      expect(dirs.sunDirection.x).toBeCloseTo(-dirs.moonDirection.x, 6)
      expect(dirs.sunDirection.z).toBeCloseTo(-dirs.moonDirection.z, 6)
    }
  })
})

describe('DayNightCycle.sampleNightHorizonColors', () => {
  const out = { skyTop: 0, horizon: 0 }

  it('is near-black at night, with no blue band of its own', () => {
    sampleNightHorizonColors(1, 40, false, out)
    expect(out.horizon).toBe(0x04060c)
    // The zenith lifts a shade above pure black so a terrain silhouette still
    // reads against it — but it is still near-black on every channel.
    expect(out.skyTop).toBe(0x020308)
    const top = new THREE.Color(out.skyTop)
    expect(Math.max(top.r, top.g, top.b)).toBeLessThan(0.06)
  })

  it('warms the horizon ONLY while the moon is rising and near the horizon', () => {
    sampleNightHorizonColors(1, 2, true, out)
    const warm = out.horizon
    expect(warm).toBeGreaterThan(0x04060c)
    // Warm is the band colour itself at peak, and it must be warmer than the
    // near-black base on the red channel specifically (a "warm" colour whose red
    // is not the leading channel is not warm).
    const colour = new THREE.Color(warm)
    expect(colour.r).toBeGreaterThan(colour.b)
    expect(colour.r).toBeGreaterThan(new THREE.Color(C_MOONRISE_HORIZON).r * 0.85)

    // Same moon, no longer rising: back to near-black. A moon that has already
    // set has no light left travelling through the air to warm anything.
    sampleNightHorizonColors(1, 2, false, out)
    expect(out.horizon).toBe(0x04060c)

    // High in the sky, rising: still near-black. WarmTH from overhead is a colour
    // with no source.
    sampleNightHorizonColors(1, 45, true, out)
    expect(out.horizon).toBe(0x04060c)

    // Outside the band it is exactly the base again.
    sampleNightHorizonColors(1, 2 + MOONRISE_BAND_DEG, true, out)
    expect(out.horizon).toBe(0x04060c)
  })

  it('fades the whole band out during the day (nightFactor 0 means no night sky)', () => {
    sampleNightHorizonColors(0, 2, true, out)
    expect(out.horizon).toBe(0x04060c)
    expect(out.skyTop).toBe(0x01020a)
  })})

describe('DayNightCycle.visibilityToFogDensity', () => {
  it('produces the transmittance it claims at exactly the requested distance', () => {
    for (const v of [50, 140, 220, 330, 600]) {
      const density = visibilityToFogDensity(v)
      expect(Math.exp(-Math.pow(v * density, 2))).toBeCloseTo(0.02, 6)
    }
  })

  it('puts 2% transmittance inside the night fog range and outside the day one', () => {
    // The night fog is supposed to close in: at 160 m it must be past 2%, and the
    // day fog must still be leaving half the world on screen.
    const nightAt160 = Math.exp(-Math.pow(160 * FOG_DENSITY_NIGHT, 2))
    const dayAt160 = Math.exp(-Math.pow(160 * FOG_DENSITY_DAY, 2))
    expect(nightAt160).toBeLessThan(0.02)
    expect(dayAt160).toBeGreaterThan(0.1)
  })

  it('is monotonic, so the slider means what it says', () => {
    expect(visibilityToFogDensity(600)).toBeLessThan(visibilityToFogDensity(300))
    expect(visibilityToFogDensity(300)).toBeLessThan(visibilityToFogDensity(120))
  })
})

describe('DayNightCycle.applyDayNightToScene (celestial handover)', () => {
  const buildScene = () => {
    const scene = new THREE.Scene()
    const sun = new THREE.DirectionalLight(0xffffff, 1)
    sun.castShadow = true
    scene.add(sun)
    scene.add(sun.target)
    const ambient = new THREE.AmbientLight(0x000000, 0.1)
    scene.add(ambient)
    const fill = new THREE.DirectionalLight(0xffffff, 0.4)
    scene.add(fill)
    scene.add(fill.target)
    const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.5)
    scene.add(hemi)
    scene.background = new THREE.Color(0x111111)
    scene.fog = new THREE.FogExp2(0x222222, 0.02)
    return { scene, sun, fill, hemi }
  }

  it('at night aims the world sun at the MOON and hands the light over to it', () => {
    const { scene, sun } = buildScene()
    const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() }
    computeSunMoonDirections(0, dirs)
    const anchor = new THREE.Vector3(10, 0, 0)
    applyDayNightToScene(scene, sampleDayNight(0), anchor, 60, {
      moonDirection: dirs.moonDirection,
      moonColorHex: 0x8fa0c8,
      moonIntensity: 0.45,
    })
    // The ONE world directional now shines ALONG the moon direction: position -
    // target must be parallel to the shared moon vector, not to the sample's sun.
    const travelled = sun.position.clone().sub(anchor)
    expect(travelled.length()).toBeGreaterThan(1)
    expect(travelled.normalize().dot(dirs.moonDirection)).toBeCloseTo(1, 4)
    expect(sun.intensity).toBeGreaterThan(0)
    expect(sun.intensity).toBeLessThan(1)
  })

  it('never creates a second light: the adopted one is the only directional driven', () => {
    const { scene, sun } = buildScene()
    const before = scene.children.filter((child) => (child as THREE.Light).isLight === true).length
    applyDayNightToScene(scene, sampleDayNight(0.75), new THREE.Vector3(0, 0, 0), 60, {
      moonDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(),
      moonColorHex: 0x8fa0c8,
      moonIntensity: 0.45,
    })
    const after = scene.children.filter((child) => (child as THREE.Light).isLight === true).length
    expect(after).toBe(before)
    // The adopted light is the scene's own dominant directional, by identity.
    expect((scene.children.find((c) => c === sun) ?? null)).not.toBeNull()
  })

  it('hands the secondary fill over to the SAME direction so it cannot stay a second sun', () => {
    const { scene, fill } = buildScene()
    const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() }
    computeSunMoonDirections(0, dirs)
    const anchor = new THREE.Vector3(0, 0, 0)
    applyDayNightToScene(scene, sampleDayNight(0), anchor, 60, {
      moonDirection: dirs.moonDirection,
      moonColorHex: 0x8fa0c8,
      moonIntensity: 0.45,
      secondaryDirections: [fill],
    })
    const fillTravelled = fill.position.clone().sub(anchor).normalize()
    expect(fillTravelled.dot(dirs.moonDirection)).toBeCloseTo(1, 4)
    // Fainter than the world sun: it is a fill, not a peer.
    const sun = scene.children.find((c) => (c as THREE.DirectionalLight).isDirectionalLight === true && c !== fill) as THREE.DirectionalLight
    expect(fill.intensity).toBeLessThan(sun.intensity)
    expect(fill.intensity).toBeGreaterThan(0)
  })

  it('dims the hemisphere fill at night and leaves it alone by day', () => {
    const scene = new THREE.Scene()
    const sun = new THREE.DirectionalLight(0xffffff, 1)
    scene.add(sun)
    const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.55)
    scene.add(hemi)
    const day = applyDayNightToScene(scene, sampleDayNight(0.5))
    expect(day.hemisphere).toBe(hemi)
    expect(hemi.intensity).toBeCloseTo(0.55, 5)
    const night = applyDayNightToScene(scene, sampleDayNight(0))
    expect(night.hemisphere).toBe(hemi)
    expect(hemi.intensity).toBeLessThan(0.2)
    // And it takes the sky colour, not a lamp colour of its own.
    expect(hemi.color.getHex()).toBe(sampleDayNight(0).skyTop)
  })

  it('writes the fog and the background from the SAME horizon colour', () => {
    const { scene } = buildScene()
    const sample = sampleDayNight(0)
    applyDayNightToScene(scene, sample)
    const fog = scene.fog as THREE.FogExp2
    expect((scene.background as THREE.Color).getHex()).toBe(sample.skyHorizon)
    expect(fog.color.getHex()).toBe(sample.fogColor)
    expect(sample.fogColor).toBe(sample.skyHorizon)
  })

  it('drives a linear Fog on a scene that has one instead of FogExp2', () => {
    const scene = new THREE.Scene()
    const sun = new THREE.DirectionalLight(0xffffff, 1)
    scene.add(sun)
    scene.fog = new THREE.Fog(0x888888, 60, 120)
    applyDayNightToScene(scene, sampleDayNight(0))
    const fog = scene.fog as THREE.Fog
    const sample = sampleDayNight(0)
    expect(fog.color.getHex()).toBe(sample.fogColor)
    // The band is pulled in (the night is denser), not stretched out.
    expect(fog.far).toBeLessThan(120)
  })
})
