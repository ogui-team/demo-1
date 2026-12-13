/**
 * EnemyHealthBars — CM-1 bounds: 25 m default range, 10 Hz placement walk.
 *
 * The pooled-sprite design (no DOM) predates CM-1; these pin the two numbers
 * the sprint actually specified, plus the throttle's contract that a caller
 * supplying no dt (every existing test, every one-shot refresh) still walks.
 */

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EnemyHealthBars } from '../../client/src/4-runtime/ui/EnemyHealthBars'
import type { EnemyHealthBarTarget, EnemyHealthBarsConfig } from '../../client/src/4-runtime/ui/EnemyHealthBars'

function makeBars(
  forEachTarget: EnemyHealthBarsConfig['forEachTarget'],
  extra: Partial<EnemyHealthBarsConfig> = {},
): EnemyHealthBars {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
  camera.position.set(0, 2, 0)
  camera.updateMatrixWorld()
  return new EnemyHealthBars({
    getScene: () => scene,
    getCamera: () => camera,
    forEachTarget,
    mobHeight: () => 1.8,
    ...extra,
  })
}

function target(id: string, x = 0, z = 0): EnemyHealthBarTarget {
  return {
    visualEntityId: id,
    position: [x, 0, z] as const,
    enemyType: 'default',
    visualScale: 1,
  }
}

describe('EnemyHealthBars CM-1', () => {
  it('draws no bar past the 25 m default range, and does within it', () => {
    const bars = makeBars((visit) => {
      visit(target('near', 20), 0.8)
      visit(target('far', 30), 0.8)
    })

    bars.update()
    const state = bars.getDebugState()
    expect(state.rendered).toBe(1)
    expect(state.skippedTooFar).toBe(1)
  })

  it('throttles dt-supplied walks to the configured interval, holding the last placement between walks', () => {
    let alive = true
    const bars = makeBars(
      (visit) => {
        if (alive) visit(target('a'), 0.8)
      },
      { updateIntervalSeconds: 0.1 },
    )

    // First call always walks (accumulator starts primed).
    bars.update(0)
    expect(bars.getDebugState().rendered).toBe(1)
    expect(bars.getDebugState().throttledFrames).toBe(0)

    // The mob dies, but 50 ms later the walk is throttled: the stale bar is
    // HELD, not released early — that is the documented 100 ms lag.
    alive = false
    bars.update(0.05)
    expect(bars.getDebugState().throttledFrames).toBe(1)
    expect(bars.getDebugState().rendered).toBe(1)
    // The call still counted as a call.
    expect(bars.getDebugState().frames).toBe(2)

    // Crossing the interval walks again and releases the dead mob's bar.
    bars.update(0.06)
    expect(bars.getDebugState().rendered).toBe(0)
    expect(bars.getDebugState().throttledFrames).toBe(1)
  })

  it('never throttles a caller that supplies no dt', () => {
    const bars = makeBars((visit) => visit(target('a'), 0.8), { updateIntervalSeconds: 0.1 })

    bars.update()
    bars.update()
    bars.update()
    const state = bars.getDebugState()
    expect(state.frames).toBe(3)
    expect(state.throttledFrames).toBe(0)
    expect(state.rendered).toBe(1)
  })
})
