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

import { describe, expect, it } from 'vitest'
import { initCamera, getCamera, updateCameraAspect } from '@engine/render/Camera'

describe('Camera module', () => {
  it('initializes camera and updates properties', () => {
    const camera = initCamera()
    expect(camera).toBeDefined()
    expect(getCamera()).toBe(camera)

    updateCameraAspect(2, 1)
    expect(camera.aspect).toBeCloseTo(2)
  })
})
