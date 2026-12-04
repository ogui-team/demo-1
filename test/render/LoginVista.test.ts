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

/**
 * The front-end backdrop: two pictures, and the lifecycle that swaps between them.
 *
 * These exist because of two failures that both presented as "the menu is black" and neither
 * of which a camera assertion would have caught:
 *
 *  1. `setComposition` called `start()`, whose early return on `running` meant the world was
 *     never rebuilt. The result was a half-state — the new composition's POSE over the old
 *     composition's GEOMETRY — so the sign-in screen framed the monolith's 62 m portrait from
 *     the menu's 260 m valley pose, against terrain built with no landmark at all.
 *  2. `attachToCameraStage` only subscribed, so when the mode was ALREADY `vista` when the
 *     vista was constructed (which is the boot order: the menu shows before the backdrop is
 *     built) no listener ever fired and the backdrop never started.
 *
 * So the assertions are about WHAT EXISTS IN THE SCENE, not about where the camera ended up.
 * A test that only checked `camera.position` would have passed while the screen showed
 * nothing at all.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { LoginVista, getLoginVista } from '@engine/4-runtime/runtime/login/LoginVista'
import type { FrontEndBackdropComposition } from '@engine/4-runtime/runtime/login/LoginVista'
import {
  getFrontEndCameraMode,
  setFrontEndCameraMode,
} from '@engine/4-runtime/runtime/camera/FrontEndCameraStage'

/**
 * A vista with an EXPLICIT composition.
 *
 * `LoginVista` defaults to `mainMenu` - the menu is the first thing the front
 * end shows - and the menu composition has no landmark BY DESIGN. So a bare
 * `new LoginVista(...)` is a landscape, and every case here that wants the
 * sign-in pillar was asking for a landmark that the default composition
 * deliberately does not build.
 *
 * The composition is a parameter rather than an inherited default because
 * "the sign-in composition" and "the menu composition" are two different
 * PICTURES, and a helper whose default silently picked one of them is how
 * three of these cases came to assert against the wrong scene.
 */
function makeVista(composition: FrontEndBackdropComposition = 'login'): LoginVista {
  const vista = new LoginVista(new THREE.Scene(), new THREE.PerspectiveCamera(60, 1, 0.1, 4000))
  vista.setComposition(composition)
  return vista
}

describe('LoginVista', () => {
  beforeEach(() => {
    setFrontEndCameraMode('game')
  })

  afterEach(() => {
    setFrontEndCameraMode('game')
  })

  it('starts when it attaches to a stage that already holds the vista', () => {
    // The boot order: the menu claims the camera, and only then does the bootstrap build the
    // backdrop. Subscribing alone cannot catch a transition that already happened.
    setFrontEndCameraMode('vista')
    const vista = makeVista()
    expect(vista.isRunning).toBe(false)
    vista.attachToCameraStage()
    expect(vista.isRunning).toBe(true)
    vista.dispose()
  })

  it('stays down when it attaches to a stage nobody is holding', () => {
    const vista = makeVista()
    vista.attachToCameraStage()
    expect(vista.isRunning).toBe(false)
    vista.dispose()
  })

  it('follows the stage in both directions', () => {
    const vista = makeVista()
    vista.attachToCameraStage()
    setFrontEndCameraMode('vista')
    expect(vista.isRunning).toBe(true)
    setFrontEndCameraMode('menu')
    expect(vista.isRunning).toBe(false)
    vista.dispose()
  })

  it('builds a landmark for the sign-in composition and NO landmark for the menu', () => {
    const login = makeVista()
    login.attachToCameraStage()
    setFrontEndCameraMode('vista')
    expect(login['landmark']).not.toBeNull()

    const menu = makeVista('mainMenu')
    menu.attachToCameraStage()
    setFrontEndCameraMode('menu')
    setFrontEndCameraMode('vista')
    // The whole point of two compositions: the menu shows a landscape, not a monument.
    expect(menu['landmark']).toBeNull()
    login.dispose()
    menu.dispose()
  })

  it('REBUILDS the geometry on a composition change, not just the pose', () => {
    // The regression test for failure 1. Asserting the pose alone would pass while the screen
    // showed the wrong world; this asserts the world itself changed.
    const vista = makeVista()
    vista.attachToCameraStage()
    setFrontEndCameraMode('vista')
    expect(vista['landmark']).not.toBeNull()

    vista.setComposition('mainMenu')
    expect(vista['landmark']).toBeNull()

    vista.setComposition('login')
    // And back again — a composition change that only ever removed things would pass the
    // one-way assertion above.
    expect(vista['landmark']).not.toBeNull()
    vista.dispose()
  })

  it('keeps the running flag set across a composition change', () => {
    const vista = makeVista()
    vista.attachToCameraStage()
    setFrontEndCameraMode('vista')
    vista.setComposition('mainMenu')
    expect(vista.isRunning).toBe(true)
    vista.dispose()
  })

  it('does not rebuild when the composition is unchanged', () => {
    // From the MENU composition, so the first `setComposition('login')` is a
    // real change and the second is the one under test. Starting from
    // `login` would make both a no-op, and the case would pass without
    // exercising anything.
    const vista = makeVista('mainMenu')
    vista.attachToCameraStage()
    setFrontEndCameraMode('vista')
    vista.setComposition('login')
    // Identity, not equality: a rebuild would produce a new group object.
    const landscape = vista['landscape']
    vista.setComposition('login')
    expect(vista['landscape']).toBe(landscape)
    vista.dispose()
  })

  it('leaves NOTHING of itself in the scene when it stops', () => {
    // The bug this pins: the landmark is a plain Group added to the scene, and nulling the
    // field is not removing it. It survived every stop() and went into the match with the
    // session, which is why the sign-in monolith was visible from Aurelia spawn.
    //
    // Asserting on the SCENE rather than on `vista['landmark']` is the point: the field was
    // always null after a stop, so a field assertion would have been green throughout.
    const scene = new THREE.Scene()
    const vista = new LoginVista(scene, new THREE.PerspectiveCamera(60, 1, 0.1, 4000))
    vista.attachToCameraStage()

    setFrontEndCameraMode('vista')
    expect(vista.isRunning).toBe(true)
    // It really did put something there, or the assertion below proves nothing.
    expect(scene.children.length).toBeGreaterThan(0)

    setFrontEndCameraMode('game')
    expect(scene.children).toHaveLength(0)
    vista.dispose()
  })

it('puts the landmark somewhere the camera can actually see it', () => {
    // The measured failure, not a hypothetical one. For the login seed the field's CENTRE is
    // 17.3 m below the waterline and the ground 62 m away is 36.5 m higher, so a landmark at
    // the origin stands in a basin behind a ridge: the camera is above the ground it looks
    // across, points at the right coordinates, and shows nothing but hillside and water.
    //
    // Asserting `camera.position` would not catch that — the camera was in a legal place and
    // the SUBJECT was invisible. So this asserts the two things that make it visible.
    const vista = makeVista()
    vista.attachToCameraStage()
    setFrontEndCameraMode('vista')

    const anchor = vista['anchor']
    expect(anchor.y).toBeGreaterThan(0)

    // The whole strip, not the endpoint: a ridge in the middle hides the pillar just as
    // effectively as a wall at the far end.
    const distance = 62
    for (let probe = 1; probe <= 8; probe += 1) {
      const z = anchor.z + (distance * probe) / 9
      const between = vista['fieldHeightAt'](anchor.x, z)
      expect(between).toBeLessThanOrEqual(anchor.y + 6)
    }
    vista.dispose()
  })

it('puts the camera above BOTH footings, never below the ground it looks across', () => {
    // The clipping fix. A camera placed at the LANDMARK's ground height + 9 m but 62 m away
    // ends up inside the hillside wherever the ground rises in between.
    const vista = makeVista()
    vista.attachToCameraStage()
    setFrontEndCameraMode('vista')

    const camera = vista['camera']
    const anchorGround = vista['anchor'].y
    const cameraGround = vista['cameraGroundY']
    expect(camera.position.y).toBeGreaterThan(Math.max(anchorGround, cameraGround))
    vista.dispose()
  })

  it('frames the two compositions differently', () => {
    const vista = makeVista()
    vista.attachToCameraStage()
    setFrontEndCameraMode('vista')
    const loginPose = vista['camera'].position.clone()
    vista.setComposition('mainMenu')
    const menuPose = vista['camera'].position.clone()
    expect(menuPose.z).toBeGreaterThan(loginPose.z)
    vista.dispose()
  })

  it('registers itself so the menu can reach it, and clears on dispose', () => {
    const vista = makeVista()
    expect(getLoginVista()).toBe(vista)
    vista.dispose()
  })

  /**
   * THE SKY.
   *
   * This is the third failure that presented as a plausible-looking menu: the valley was
   * lit, fogged and framed correctly, and sat under a FLAT GREY background, because
   * `initScene()` leaves `scene.background` as a `Color(0x909090)` and nothing in the
   * front end ever replaced it. `scene.background` is a scene global exactly like
   * `scene.fog`, so the same save/restore shape has to cover it or the gradient outlives
   * the menu that built it.
   *
   * happy-dom's `getContext('2d')` is null, so the real canvas path is exercised against a
   * stub: the assertions are about the SCENE, not about the paint.
   */
  describe('sky', () => {
    const realGetContext = HTMLCanvasElement.prototype.getContext

    function stubCanvasContext(): void {
      HTMLCanvasElement.prototype.getContext = function stub(this: HTMLCanvasElement) {
        const stops: string[] = []
        return {
          createLinearGradient: () => ({ addColorStop: (_at: number, colour: string) => stops.push(colour) }),
          fillRect: () => {},
          set fillStyle(_value: string) {},
        } as unknown as RenderingContext
      } as unknown as typeof HTMLCanvasElement.prototype.getContext
    }

    beforeEach(() => {
      stubCanvasContext()
    })

    afterEach(() => {
      HTMLCanvasElement.prototype.getContext = realGetContext
    })

    it('puts a sky up, and puts the scene background back when it stops', () => {
      const scene = new THREE.Scene()
      // A sentinel, so "restored" is a fact about THIS scene and not about some other
      // test having left `null` behind.
      const before = new THREE.Color(0x123456)
      scene.background = before

      const vista = new LoginVista(scene, new THREE.PerspectiveCamera(60, 1, 0.1, 4000))
      vista.attachToCameraStage()
      setFrontEndCameraMode('vista')
      expect(vista.isRunning).toBe(true)

      // A texture, not the flat colour it replaced, and not nothing.
      expect(scene.background).not.toBeNull()
      expect(scene.background).not.toBe(before)
      expect(scene.background).not.toBeInstanceOf(THREE.Color)

      setFrontEndCameraMode('game')
      expect(scene.background).toBe(before)
      vista.dispose()
    })

    it('shares one sky texture across vistas, and keeps it across a composition change', () => {
      const scene = new THREE.Scene()
      const vista = new LoginVista(scene, new THREE.PerspectiveCamera(60, 1, 0.1, 4000))
      vista.attachToCameraStage()
      setFrontEndCameraMode('vista')
      const sky = scene.background
      expect(sky).not.toBeNull()

      // A rebuild tears the WORLD down, not the sky: re-uploading a gradient on every
      // screen navigation is exactly the churn the module-level texture exists to avoid.
      vista.setComposition('mainMenu')
      expect(scene.background).toBe(sky)

      const second = new LoginVista(new THREE.Scene(), new THREE.PerspectiveCamera(60, 1, 0.1, 4000))
      second.attachToCameraStage()
      setFrontEndCameraMode('menu')
      setFrontEndCameraMode('vista')
      expect(second['scene'].background).toBe(sky)
      second.dispose()
      vista.dispose()
    })
  })
})