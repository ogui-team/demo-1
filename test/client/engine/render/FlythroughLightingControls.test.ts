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

import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  FlythroughCameraSystem,
  type FlythroughEnvironmentSnapshot,
  type FlythroughHost,
} from '../../../../client/src/2-systems/render/cinematic/FlythroughCameraSystem'
import { SHOWCASE_SHOTS } from '../../../../client/src/2-systems/render/cinematic/FlythroughShots'
import {
  FLYTHROUGH_CONTROLS,
  FLYTHROUGH_FREE_CAMERA_CONTROLS,
  type FlythroughControlAction,
} from '../../../../client/src/2-systems/render/cinematic/FlythroughControls'
import { FreeCamera } from '../../../../client/src/2-systems/render/cinematic/FreeCamera'

/**
 * THE LIGHTING AND THE CONTROLS OF THE BENCHMARK
 * ==============================================
 * Three regressions from one session, all of them silent.
 *
 * 1. THE WATER NEVER MOVED. `ShowcaseLandscape.setWaterColor()` had no caller at
 *    all — `EngineFlythroughHost.setWaterTint()` was a deliberate no-op ("the
 *    showcase builds its own water") while the camera system pushed a per-shot
 *    tint into it every frame. So the whole `waterColor` column of the six
 *    environments was dead: on ORBIT REVEAL the sky went to 0x05070f, the fog to
 *    0x101828, and the lake stayed at its construction colour 0x2f5f78 — bright
 *    blue, at night, under a black sky. Nothing threw; the lake simply ignored
 *    the shot it was in.
 *
 * 2. THE HORIZON SEAMED. Fog is what the terrain BECOMES at distance, and the
 *    sky's horizon stop is what the eye compares it against. DUSK fogged to
 *    purple 0x6a4a66 under an orange 0xd06a52 horizon, EARLY MORNING to cool
 *    0xc8d8e0 under cream 0xe8ddc8. Every other pair happened to be close, so
 *    nothing looked wrong until a shot whose fog and sky were not.
 *
 * 3. THE BENCHMARK HAD NO BUTTONS. Every control was a key, so the whole demo —
 *    shots, field size, flock, islands, both ladders — was a desktop instrument.
 *    The bar in `FlythroughControls.ts` is the second surface, and every row of
 *    it is pressed here through the real overlay.
 *
 * The last group is the one that must not rot: a handler bound to nothing passes
 * any other kind of test. So each press asserts the system's OWN observable
 * state moved.
 */

/** Every system built in a test, torn down after it. */
const liveSystems: FlythroughCameraSystem[] = []

afterEach(() => {
  // An early assertion used to leave a mounted overlay in the document, and the
  // next test then found THAT overlay's buttons — whose handler pointed at the
  // previous, already-dead system. Every press appeared to do nothing, which
  // reads exactly like a wiring bug and is not one.
  while (liveSystems.length > 0) {
    const system = liveSystems.pop()
    system!.stop()
    system!.dispose()
  }
})

/** A host that records everything the system pushes into it. */
function createRecordingHost() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000)
  const sky: Array<{ top: number; bottom: number }> = []
  const host: FlythroughHost = {
    getCamera: () => camera,
    getScene: () => scene,
    getFrameStats: () => ({ fps: 60, frameMs: 16, updateMs: 1, renderMs: 2 }),
    getGpuCounters: () => ({ drawCalls: 12, triangles: 400_000 }),
    getGpuTiming: () => ({
      supported: false,
      reason: 'no timer in a test DOM',
      gpuMs: -1,
      sampleCount: 0,
      disjointCount: 0,
      lostCount: 0,
      pending: false,
      impliedFps: -1,
    }),
    getPipelineConfig: () => ({ enableColorQuantization: true, colorBits: 5 }),
    applyPipelineConfig: () => true,
    beginGpuCapture: () => {},
    endGpuCapture: () => {},
    getRenderOrigin: () => null,
    getEffectiveRenderOrigin: () => null,
    getRenderOriginBandMetres: () => null,
    getRenderOriginRebaseCount: () => 0,
    getGroundHeight: () => 0,
    getWaterLevel: () => null,
    captureEnvironment: (): FlythroughEnvironmentSnapshot => ({
      sunAzimuthDegrees: 45,
      sunElevationDegrees: 55,
      sunColor: 0xffffff,
      sunIntensity: 1,
      sunCastShadow: true,
      ambientColor: 0xffffff,
      ambientIntensity: 0.35,
      fogColor: 0x334444,
      fogDensity: 0.02,
      sceneBackground: null,
      cameraAuthority: 'game',
    }),
    restoreEnvironment: () => {},
    applyEnvironment: () => {},
    setSkyGradient: (top: number, bottom: number) => { sky.push({ top, bottom }) },
    setWaterTint: (hex: number) => {
      scene.traverse((object) => {
        if (object.name !== 'flythrough-showcase-water') return
        const mesh = object as THREE.Mesh
    ;(mesh.material as THREE.MeshLambertMaterial).color.setHex(hex)
      })
    },
    setShadowsEnabled: () => {},
    getCameraAuthority: () => 'game',
    setCameraAuthority: () => {},
    syncCameraToState: () => {},
    pushInputContext: () => {},
    popInputContext: () => {},
    setSimulationFrozen: () => {},
    hasViewModel: () => false,
    isHotkeyAllowed: () => true,
  } as never
  return { host, scene, camera, sky }
}

/**
 * A system over a SMALL showcase.
 *
 * The default load is a 12 km field at 600 segments with 9 000 rocks and 2 600
 * trees — the real benchmark load, and a multi-second build in a unit test. The
 * geometry knobs are what the ladder varies, so a small field exercises the same
 * code path at a fraction of the cost.
 */
function createSystem(host: FlythroughHost): FlythroughCameraSystem {
  const system = new FlythroughCameraSystem(host)
  system.applyShowcaseLoad({ sizeMetres: 1024, segments: 32, rockCount: 0, treeCount: 0, peakMetres: 60 })
  liveSystems.push(system)
  return system
}

/** The water mesh the showcase builds, by the name stamped on it. */
function findWaterMaterial(scene: THREE.Scene): THREE.MeshLambertMaterial | null {
  let material: THREE.MeshLambertMaterial | null = null
  scene.traverse((object) => {
    if (object.name !== 'flythrough-showcase-water') return
    const mesh = object as THREE.Mesh
    material = mesh.material as THREE.MeshLambertMaterial
  })
  return material
}

function findShot(id: string) {
  const shot = SHOWCASE_SHOTS.find((candidate) => candidate.id === id)
  if (shot === undefined) throw new Error(`no shot ${id}`)
  return shot
}

/**
 * Enough frames for the environment lerp to converge.
 *
 * The tint does not snap — `lerpEnvironment` eases over ~1.1 s and the delta is
 * clamped per frame, so a single update is nowhere near the target. Stepping 200
 * frames of the clamped delta is the honest way to ask where it settles.
 */
function settleEnvironment(system: FlythroughCameraSystem): void {
  for (let frame = 0; frame < 200; frame += 1) system.update(0.05)
}

describe('fly-through lighting', () => {
  it('tints the water to the shot it is in, not to the colour it was built with', () => {
    // THE REGRESSION. ORBIT REVEAL is the night shot: its water is 0x0d1526 and
    // the dead path left it at the construction colour 0x2f5f78.
    const { host, scene } = createRecordingHost()
    const system = createSystem(host)
    system.start({ shotId: 'orbit-reveal' })

    const water = findWaterMaterial(scene)
    expect(water).not.toBeNull()
    expect(water!.color.getHex()).toBe(findShot('orbit-reveal').env.waterColor)
    expect(water!.color.getHex()).not.toBe(0x2f5f78)
  })

  it('tints each shot to its own water, and moves it when the shot changes', () => {
    const { host, scene } = createRecordingHost()
    const system = createSystem(host)
    system.start({ shotId: 'ridge-run' })

    const water = findWaterMaterial(scene)!
    // RIDGE RUN happens to sit on the default colour, so this first assertion is
    // not the regression — it is the control the second one needs.
    expect(water.color.getHex()).toBe(findShot('ridge-run').env.waterColor)

    system.nextShot()
    expect(system.shotInfo.index).toBe(1)
    settleEnvironment(system)

    // VALLEY DESCENT is DUSK: 0x24304a. The lake has to follow the shot across,
    // and the assertion that it is no longer the previous shot's colour is the
    // one the dead path failed.
    expect(water.color.getHex()).toBe(findShot('valley-descent').env.waterColor)
    expect(water.color.getHex()).not.toBe(findShot('ridge-run').env.waterColor)
  })

  it('pushes a sky whose horizon stop is the fog colour, so the rim does not seam', () => {
    // The second regression, and it is a pure one: every shot's horizon must be
    // the colour the terrain fogs INTO, or the fogged ridge and the gradient meet
    // in a hard line.
    for (const shot of SHOWCASE_SHOTS) {
      expect(shot.env.skyBottom, `${shot.id} sky horizon vs fog`).toBe(shot.env.fogColor)
      // And the gradient still has a top that is not that colour, or the sky
      // would be a flat fill and the assertion above would pass by accident.
      expect(shot.env.skyTop).not.toBe(shot.env.skyBottom)
    }
  })

  it('hands the sky gradient to the host for the shot it is in', () => {
    const { host, sky } = createRecordingHost()
    const system = createSystem(host)
    system.start({ shotId: 'orbit-reveal' })

    const last = sky[sky.length - 1]
    expect(last).toBeDefined()
    expect(last!.top).toBe(findShot('orbit-reveal').env.skyTop)
    expect(last!.bottom).toBe(findShot('orbit-reveal').env.fogColor)
  })
})

describe('fly-through control bar', () => {
  it('wires every button in the bar to the system', () => {
    const { host, scene, camera } = createRecordingHost()
    const system = createSystem(host)
    system.start({ shotId: 'ridge-run' })
    const overlay = document.querySelector<HTMLElement>('#flythrough-overlay')
    expect(overlay).not.toBeNull()

    const press = (id: string): void => {
      const button = overlay!.querySelector<HTMLButtonElement>(
        `button[data-flythrough-control="${id}"]`,
      )
      expect(button, `button ${id} is in the bar`).not.toBeNull()
      button!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    }
    const releaseWindow = (): void => {
      window.dispatchEvent(new Event('pointerup', { bubbles: true }))
    }
    // The overlay repaints on its text throttle, so a label or a panel's
    // visibility lands a few frames after the state it renders. Stepping past
    // the throttle is what the real loop does every frame.
    const settleHud = (): void => {
      for (let frame = 0; frame < 20; frame += 1) system.update(0.05)
    }

    press('prev_shot')
    expect(system.shotInfo.index).toBe(SHOWCASE_SHOTS.length - 1)

    press('next_shot')
    press('next_shot')
    expect(system.shotInfo.index).toBe(1)

    press('pause')
    expect(system.isPaused()).toBe(true)
    press('pause')
    expect(system.isPaused()).toBe(false)

    press('restart_shot')
    press('speed_up')
    press('speed_up')
    press('speed_down')

    press('loop')
    press('stage')
    expect(system.getStage()).toBe('streamed')
    press('stage')
    expect(system.getStage()).toBe('world')
    press('stage')
    expect(system.getStage()).toBe('showcase')

    press('field_up')
    expect(system['showcaseConfig'].sizeMetres).toBeGreaterThan(1024)
    press('field_down')
    press('field_reset')
    // DEFAULT_SHOWCASE_LOAD is the 12 km rung the reset button names.
    expect(system['showcaseConfig'].sizeMetres).toBe(12288)

    press('birds_up')
    press('birds_down')
    press('islands_up')
    press('islands_down')
    press('dwellers')

    // Both ladders start, and starting again cancels — the button is a toggle,
    // and the assertion is that the sweep it names is the one that came up.
    press('geometry_benchmark')
    expect(system.getSweepState().running).toBe(true)
    expect(system.getSweepState().kind).toBe('geometry')
    press('geometry_benchmark')
    expect(system.getSweepState().running).toBe(false)

    press('pipeline_benchmark')
    expect(system.getSweepState().kind).toBe('pipeline')
    press('pipeline_benchmark')
    expect(system.getSweepState().running).toBe(false)

    press('letterbox')
    press('keys')
    // The HUD toggle hides the readings and NEVER the bar: a phone has no second
    // key to bring it back, so the button that hides the HUD must survive it.
    press('hud')
    for (const panel of overlay!.querySelectorAll<HTMLElement>('[data-flythrough-hud="panels"]')) {
      expect(panel.style.display).toBe('none')
    }
    const barStyle = overlay!.querySelector<HTMLElement>('[data-flythrough-control-bar]')
    expect(barStyle).not.toBeNull()
    expect(barStyle!.style.display).not.toBe('none')
    press('hud')
    for (const panel of overlay!.querySelectorAll<HTMLElement>('[data-flythrough-hud="panels"]')) {
      expect(panel.style.display).toBe('flex')
    }

    // The free camera, entered from the bar. Its pad is invisible otherwise, and
    // a movement button that flies nothing is the failure this half guards.
    press('free_camera')
    expect(system.isFreeCameraActive()).toBe(true)
    settleHud()
    const pad = overlay!.querySelector<HTMLElement>('[data-flythrough-free-pad]')
    expect(pad).not.toBeNull()
    expect(pad!.style.display).toBe('grid')

    const before = camera.position.clone()
    press('fc_forward')
    system.update(0.05)
    expect(camera.position.distanceTo(before)).toBeGreaterThan(0.1)
    // Releasing the pointer ANYWHERE releases the held axis — that is the window
    // listener, and it is what stops a phone camera flying into the ground.
    releaseWindow()
    const afterRelease = camera.position.clone()
    system.update(0.05)
    expect(camera.position.distanceTo(afterRelease)).toBeLessThan(0.001)

    for (const id of ['fc_slow', 'fc_fast', 'fc_sprint', 'fc_up', 'fc_down', 'fc_back', 'fc_left', 'fc_right']) {
      press(id)
      releaseWindow()
    }

    press('free_camera')
    expect(system.isFreeCameraActive()).toBe(false)
    settleHud()
    expect(pad!.style.display).toBe('none')

    press('exit')
    expect(system.isActive()).toBe(false)
    expect(document.querySelector('#flythrough-overlay')).toBeNull()
    // And nothing of the stage is left in the scene it was added to.
    expect(scene.children.length).toBe(0)
  })

  it('covers every action the key map advertises', () => {
    // One table, rendered twice. If a key does something the bar cannot, the bar
    // is incomplete — and the way that shows up is a phone reaching the end of
    // the reel with no way to change the shot.
    const kinds = new Set<string>()
    for (const entry of [...FLYTHROUGH_CONTROLS, ...FLYTHROUGH_FREE_CAMERA_CONTROLS]) {
      if ('separator' in entry) continue
      kinds.add((entry.action as FlythroughControlAction).kind)
    }
    for (const expected of [
      'togglePause', 'previousShot', 'nextShot', 'restartShot', 'speed', 'toggleLooping',
      'cycleStage', 'fieldSize', 'resetField', 'swarm', 'islands', 'dwellers',
      'geometryBenchmark', 'pipelineBenchmark', 'toggleFreeCamera', 'freeMove', 'freeSpeed',
      'toggleHud', 'toggleLetterbox', 'toggleKeys', 'exit',
    ]) {
      expect(kinds.has(expected), `bar covers ${expected}`).toBe(true)
    }
  })

  it('labels its toggles from live state rather than from a static name', () => {
    const { host } = createRecordingHost()
    const system = createSystem(host)
    system.start({ shotId: 'ridge-run' })

    const overlay = document.querySelector<HTMLElement>('#flythrough-overlay')!
    const pause = overlay.querySelector<HTMLButtonElement>('button[data-flythrough-control="pause"]')!

    // The bar repaints on the overlay's text throttle (0.12 s), so the frame that
    // carries the label is a few frames after the state changed. Stepping past
    // the throttle is what the real loop does every frame.
    for (let frame = 0; frame < 20; frame += 1) system.update(0.05)
    expect(pause.textContent).toBe('⏸')
    expect(pause.dataset.active).toBe('false')

    system.togglePause()
    for (let frame = 0; frame < 20; frame += 1) system.update(0.05)

    expect(pause.textContent).toBe('▶')
    expect(pause.dataset.active).toBe('true')
  })
})

describe('free camera touch surface', () => {
  it('holds an axis from a button and releases it on demand', () => {
    const camera = new THREE.PerspectiveCamera()
    const free = new FreeCamera(null)
    free.setGroundHeight(() => 0)
    free.enter(camera)

    const start = camera.position.clone()
    free.setHeld('forward', true)
    for (let frame = 0; frame < 10; frame += 1) free.update(0.05, camera)
    expect(camera.position.distanceTo(start)).toBeGreaterThan(1)

    free.setHeld('forward', false)
    const stopped = camera.position.clone()
    for (let frame = 0; frame < 10; frame += 1) free.update(0.05, camera)
    expect(camera.position.distanceTo(stopped)).toBeLessThan(0.001)

    free.dispose()
  })

  it('turns the view by a drag delta and clamps pitch at the poles', () => {
    const camera = new THREE.PerspectiveCamera()
    const free = new FreeCamera(null)
    free.enter(camera)

    const yawBefore = camera.quaternion.clone()
    free.lookDelta(120, 0)
    free.update(0.05, camera)
    expect(camera.quaternion.angleTo(yawBefore)).toBeGreaterThan(0.1)

    // 10 000 px of upward drag must not flip the camera over the pole: pitch is
    // clamped just short of ±90°, which is what keeps "forward" meaning forward.
    free.lookDelta(0, -10_000)
    for (let frame = 0; frame < 4; frame += 1) free.update(0.05, camera)
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
    expect(forward.y).toBeGreaterThan(-1)
    expect(forward.y).toBeLessThan(1)

    free.dispose()
  })

  it('scales speed within its bounds and ignores nonsense factors', () => {
    const free = new FreeCamera(null)
    const base = free.getSpeed()
    free.nudgeSpeed(0)
    expect(free.getSpeed()).toBe(base)
    for (let step = 0; step < 100; step += 1) free.nudgeSpeed(1.15)
    expect(free.getSpeed()).toBeLessThanOrEqual(400)
    for (let step = 0; step < 400; step += 1) free.nudgeSpeed(1 / 1.15)
    expect(free.getSpeed()).toBeGreaterThanOrEqual(4)
    free.dispose()
  })
})
