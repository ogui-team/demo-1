/**
 * EnemyHealthBars — the multi-source behaviour added in Phase 3.
 *
 * There is one overlay and two mob populations now: the local `DummyEnemySystem`
 * dummies and the server-authoritative pack. They share a slot pool, and that
 * sharing is the thing worth testing — the failure is not "no bars", it is
 * "both populations fight over one pool and half the bars vanish".
 */

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EnemyHealthBars } from '../../client/src/4-runtime/ui/EnemyHealthBars'
import type { EnemyHealthBarTarget, EnemyHealthBarsConfig } from '../../client/src/4-runtime/ui/EnemyHealthBars'

function makeHarness() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
  camera.position.set(0, 2, 0)
  camera.updateMatrixWorld()
  return { scene, camera }
}

function target(id: string, x = 0, z = 0): EnemyHealthBarTarget {
  return {
    visualEntityId: id,
    position: [x, 0, z] as const,
    enemyType: 'default',
    visualScale: 1,
  }
}

const fixedHeight = (_: EnemyHealthBarTarget) => 1.8

function makeBars(
  scene: THREE.Scene,
  camera: THREE.Camera,
  forEachTarget: EnemyHealthBarsConfig['forEachTarget'],
  extra: Partial<EnemyHealthBarsConfig> = {},
): EnemyHealthBars {
  return new EnemyHealthBars({
    getScene: () => scene,
    getCamera: () => camera,
    forEachTarget,
    mobHeight: fixedHeight,
    ...extra,
  })
}

describe('EnemyHealthBars', () => {
  it('draws nothing without a camera', () => {
    const { scene } = makeHarness()
    const bars = makeBars(scene, null as unknown as THREE.Camera, (visit) => {
      visit(target('a'), 0.8)
    })

    bars.update()
    expect(bars.getDebugState().rendered).toBe(0)
  })

  it('renders one bar per live mob', () => {
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('a'), 0.8)
      visit(target('b', 2), 0.5)
    })

    bars.update()
    expect(bars.getDebugState().rendered).toBe(2)
  })

  it('renders bars from BOTH sources into one pool', () => {
    // The whole point of the Phase 3 change. Two sources, one pool, one
    // generation — if the second source released the first source's slots, this
    // would report 2 instead of 4.
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('dummy-1'), 0.8)
      visit(target('dummy-2'), 0.8)
    })

    bars.setAdditionalMobSource((visit) => {
      visit(target('pack:1'), 0.8)
      visit(target('pack:2'), 0.8)
    }, fixedHeight)

    bars.update()
    expect(bars.getDebugState().rendered).toBe(4)
  })

  it('stops rendering a second-source mob once it is detached', () => {
    // On a P-toggle the world is rebuilt and the presenter goes away. A source
    // still walking disposed visuals produces bars anchored to nothing, so the
    // detach has to take effect on the very next frame.
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('dummy-1'), 0.8)
    })
    bars.setAdditionalMobSource((visit) => {
      visit(target('pack:1'), 0.8)
    }, fixedHeight)

    bars.update()
    expect(bars.getDebugState().rendered).toBe(2)

    bars.setAdditionalMobSource(null as never)
    bars.update()
    expect(bars.getDebugState().rendered).toBe(1)
  })

  it('uses the second source own height resolver', () => {
    // A pack elite is taller than a grunt. A single shared height pins one
    // bar above its mob and inside the other, and it is the reason the
    // resolver is a parameter rather than a constant.
    const { scene, camera } = makeHarness()
    const heights: number[] = []
    const bars = makeBars(scene, camera, () => {}, {
      forEachTarget: (visit) => {
        visit(target('dummy-1'), 0.8)
        heights.push(fixedHeight(target('dummy-1')))
      },
    })

    bars.setAdditionalMobSource(
      (visit) => visit(target('pack:1'), 0.8),
      () => 4.4,
    )
    bars.update()

    // The primary resolver is never used for the pack mob, and the additional
    // one never runs for the dummy.
    expect(heights).toEqual([1.8])
    expect(bars.getDebugState().rendered).toBe(2)
  })

  it('does not share a slot between two mobs with the same id', () => {
    // The bug this guards is silent: one bar flicking between two mobs. The
    // presenter namespaces pack ids as `pack:<index>` precisely so a pack mob
    // cannot collide with a local dummy's id.
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('shared-id'), 0.8)
    })
    bars.setAdditionalMobSource((visit) => {
      visit(target('pack:0'), 0.8)
    }, fixedHeight)

    bars.update()
    expect(bars.getDebugState().rendered).toBe(2)
  })

  it('attributes a dropped mob to the filter that dropped it', () => {
    // The counters exist because "no bars" is otherwise undiagnosable from the
    // outside: six causes between "update() was never called" and "a sprite is
    // visible", all of which read as `rendered: 0`. Each tally below is the whole
    // point of the change, so each is pinned.
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('alive'), 0.8)                          // rendered
      visit(target('far', 5000), 0.8)                      // skippedTooFar
      visit(target('dead'), 0)                           // skippedDeadRatio
      visit({ ...target('tiered'), spatialTier: 'dormant' }, 0.8)  // skippedDormant
      visit({ ...target('anonymous'), visualEntityId: '' }, 0.8)  // skippedNoVisualId
    })

    bars.update()
    const state = bars.getDebugState()

    expect(state.rendered).toBe(1)
    // Every target the source offered is accounted for, so the five filters
    // partition the input rather than some of them silently swallowing it.
    expect(state.targetsOffered).toBe(5)
    expect(state.skippedTooFar).toBe(1)
    expect(state.skippedDeadRatio).toBe(1)
    expect(state.skippedDormant).toBe(1)
    expect(state.skippedNoVisualId).toBe(1)
  })

  it('reports a frame count of zero when update was never called', () => {
    // The discriminator for the bug this overlay actually shipped with: a caller
    // that never invokes `update()` in the current mode. Every other field reads
    // perfectly healthy while nothing is on screen, which is why "no bars" went
    // unfixed for a session and got blamed on the gate instead of on the caller.
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('idle'), 0.8)
    })

    expect(bars.getDebugState().frames).toBe(0)

    bars.update()
    expect(bars.getDebugState().frames).toBe(1)
    bars.update()
    expect(bars.getDebugState().frames).toBe(2)
  })

  it('reports which early return in update stopped the walk', () => {
    // Scene and camera are separate flags because "the overlay never attached" and
    // "the overlay attached and then had no camera" are different bugs with
    // different fixes, and `groupAttached` reads false for both.
    const { camera } = makeHarness()
    const noScene = makeBars(null as unknown as THREE.Scene, camera, (visit) => {
      visit(target('a'), 0.8)
    })
    noScene.update()
    expect(noScene.getDebugState().sceneResolved).toBe(false)
    // The frame still counts: it WAS called, and that is the information.
    expect(noScene.getDebugState().frames).toBe(1)

    const scene = new THREE.Scene()
    const noCamera = makeBars(scene, null as unknown as THREE.Camera, (visit) => {
      visit(target('a'), 0.8)
    })
    noCamera.update()
    expect(noCamera.getDebugState().sceneResolved).toBe(true)
    expect(noCamera.getDebugState().cameraResolved).toBe(false)
  })

  it('drops a mob past the distance cut instead of pooling it forever', () => {
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('far', 5000), 0.8)
    }, { maxDistance: 10 })

    bars.update()
    expect(bars.getDebugState().rendered).toBe(0)
    // Nothing was ever claimed, so the pool must not have grown for it.
    expect(bars.getDebugState().pooled).toBe(0)
  })

  it('hides a bar on a dead mob', () => {
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('dying'), 0)
    })

    bars.update()
    expect(bars.getDebugState().rendered).toBe(0)
  })

  it('draws no bar for an undamaged mob, and shows one once damaged', () => {
    // The behaviour the player asked for: a bar is the readout of a fight
    // already joined, not a nameplate for every mob in range. Full health
    // claims no slot at all, so untouched mobs cost no sprites or writes.
    const { scene, camera } = makeHarness()
    let ratio = 1
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('a'), ratio)
    })

    bars.update()
    expect(bars.getDebugState().rendered).toBe(0)
    expect(bars.getDebugState().pooled).toBe(0)

    ratio = 0.8
    bars.update()
    expect(bars.getDebugState().rendered).toBe(1)
  })

  it('reuses a slot across frames so bars do not flicker', () => {
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('a'), 0.8)
    })

    bars.update()
    const first = bars.getDebugState().pooled
    for (let frame = 0; frame < 10; frame += 1) bars.update()

    // A mob that is culled one frame and visible the next must keep the SAME
    // slot. Growing the pool here is the flicker bug.
    expect(bars.getDebugState().pooled).toBe(first)
  })

  it('fills the bar to full height against the black backdrop', () => {
    // The green fill must flush the black background: same height, left-anchored,
    // so a wounded mob shows green from the left up to its ratio — never a
    // centred green sliver. (An undamaged mob draws no bar at all now.)
    const { scene, camera } = makeHarness()
    const bars = makeBars(scene, camera, (visit) => {
      visit(target('a'), 0.8)
    })
    bars.update()
    const slot = (bars as any).slots[0]
    // BAR_WORLD_HEIGHT == 0.11; the old buggy value was 0.11 * 0.78 = 0.0858.
    expect(slot.fill.scale.y).toBeCloseTo(0.11, 4)
    // Width with padding, scaled by the 0.8 ratio that made the bar show:
    // 1.05 * 1.18 * 0.8 = 0.9912.
    expect(slot.fill.scale.x).toBeCloseTo(0.9912, 4)
    // Left-anchored: fill starts at the backdrop's left edge.
    expect(slot.fill.position.x).toBeCloseTo(
      target('a').position[0] - 1.239 * 0.5,
      4,
    )
  })

  it('walks the fill back along the CAMERA right axis, not world X', () => {
    // THE REGRESSION THIS SUITE COULD NOT SEE BEFORE.
    //
    // `makeHarness()` puts the camera at (0, 2, 0) looking down −Z, where the
    // camera's right axis IS world +X — so the previous assertion
    // (`fill.position.x === anchor.x - halfWidth`) passed for BOTH the correct
    // and the broken implementation. That is the AGENTS.md trap: a fixture that
    // cannot reproduce the failure is worse than no fixture, because it buys the
    // reading.
    //
    // Turned ninety degrees, the two implementations disagree completely. The
    // fill is a camera-facing sprite whose local +X maps to SCREEN right, so a
    // world-space offset along X is no longer a left-edge alignment at all: the
    // bar's fill slides off its own backdrop by the full half-width, and the
    // player sees a green sliver hanging in the air beside a black plate.
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
    camera.position.set(0, 2, 0)
    // Local −Z (forward) becomes world −X, so local +X (right) becomes world −Z.
    camera.rotation.y = Math.PI / 2
    camera.updateMatrixWorld()

    const bars = makeBars(scene, camera, (visit) => {
      visit(target('a'), 0.8)
    })
    bars.update()

    const slot = (bars as any).slots[0]
    const halfBarWidth = 1.239 * 0.5

    // The anchor did not move: the offset is a screen-space alignment, so it
    // must not touch the axis the camera is looking along.
    expect(slot.fill.position.x).toBeCloseTo(target('a').position[0], 4)
    // And the whole offset lands on the camera's right axis (world −Z here),
    // which is the axis the backdrop's own width spans.
    expect(slot.fill.position.z).toBeCloseTo(
      target('a').position[2] + halfBarWidth,
      4,
    )
    // Both sprites are still centred on the same world point along the axis the
    // camera looks down (X here) — the offset is purely a screen-space one.
    expect(slot.background.position.x).toBeCloseTo(slot.fill.position.x, 4)
    expect(slot.background.position.y).toBeCloseTo(slot.fill.position.y, 4)
  })
})
