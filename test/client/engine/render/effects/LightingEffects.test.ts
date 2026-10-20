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
import { initLights } from '@engine/render/Lights'
import { LightingEffects } from '@engine/render/effects/LightingEffects'

describe('LightingEffects', () => {
  beforeEach(() => {
    clearScene()
    document.body.innerHTML = ''
  })

  it('creates lighting effects and updates scene objects', () => {
    const scene = initScene()
    initLights()

    const effect = new LightingEffects(scene, {
      ambientFlickerSpeed: 1,
      ambientFlickerIntensity: 0.02,
      enableMovingLight: true,
      movingLightSpeed: 0.2,
      movingLightIntensity: 0.5,
      movingLightRadius: 5,
    })

    expect(effect.isEnabled()).toBe(true)
    effect.update(0.016)

    effect.setEnabled(false)
    expect(effect.isEnabled()).toBe(false)
    effect.destroy()

    const ambientLight = scene.children.find((child) => child.type === 'AmbientLight')
    expect(ambientLight).toBeTruthy()
  })
})
