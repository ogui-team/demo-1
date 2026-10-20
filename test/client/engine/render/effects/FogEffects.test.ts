// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { initScene, clearScene } from '@engine/render/Scene'
import { initFog, getFog } from '@engine/render/Fog'
import { FogEffects } from '@engine/render/effects/FogEffects'

describe('FogEffects', () => {
  beforeEach(() => {
    clearScene()
    document.body.innerHTML = ''
  })

  it('initializes fog and updates scene background', () => {
    const scene = initScene()
    initFog({ color: 0x112233, density: 0.02 })

    const fog = getFog()
    expect(fog).toBeTruthy()
    expect(fog?.density).toBeCloseTo(0.02)

    const effect = new FogEffects(scene, { minDensity: 0.01, maxDensity: 0.02 })
    expect(effect.isEnabled()).toBe(true)

    effect.update(0.1)
    expect(scene.background).toBeInstanceOf(THREE.Color)

    effect.setEnabled(false)
    expect(effect.isEnabled()).toBe(false)
    effect.destroy()
  })

  it('rejects NaN base density via setBaseDensity', () => {
    const scene = initScene()
    initFog({ color: 0x112233, density: 0.02 })

    const effect = new FogEffects(scene, { minDensity: 0.01, maxDensity: 0.02 })
    effect.setBaseDensity(NaN)
    effect.setBaseDensity(-1)
    effect.setBaseDensity(Infinity)
    effect.update(0.1)

    const fog = getFog()
    expect(fog?.density).toBeCloseTo(0.015)

    effect.destroy()
  })
})
