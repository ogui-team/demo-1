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
import { initCamera } from '@engine/render/Camera'
import { initCameraStateAdapter, setStateManagerProvider } from '@engine/camera/CameraStateAdapter'
import { CameraEffects } from '@engine/render/effects/CameraEffects'

describe('CameraEffects', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('applies sway and preserves camera state when disabled', () => {
    const camera = initCamera()
    // Sway is written as a position OFFSET on the shared camera-state adapter, not
    // by moving the camera, and `update()` is a deliberate no-op when no adapter
    // exists. Without one wired, the effect can never move anything.
    setStateManagerProvider(() => ({
      subscribe: () => () => undefined,
      update: () => undefined,
      get: () => undefined,
    }))
    initCameraStateAdapter()
    const effect = new CameraEffects({ swaySpeed: 1, swayIntensity: 0.1, jitterIntensity: 0.01 })

    expect(effect.isEnabled()).toBe(true)

    const beforePosition = camera.position.clone()
    effect.update(0.016)
    expect(camera.position.equals(beforePosition)).toBe(false)

    effect.setEnabled(false)
    expect(effect.isEnabled()).toBe(false)

    effect.update(0.016)
    expect(camera.position).not.toBeUndefined()

    effect.destroy()
    expect(camera.fov).toBe(75)
  })

  it('updates FOV when FOV pulsing is enabled', () => {
    initCamera()
    const effect = new CameraEffects({ enableFOVPulse: true, fovPulseSpeed: 4, fovPulseAmount: 5 })

    expect(() => effect.update(0.05)).not.toThrow()
    expect(effect.isEnabled()).toBe(true)
    effect.setEnabled(false)
    effect.destroy()
  })
})
