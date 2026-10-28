/**
 * ADS — THE CAMERA HALF OF THE WIRE
 * =================================
 * `ADS.test.ts` proves `WeaponPresentationSystem.setAds()` asks the camera
 * adapter for a -14 degree channel. That is a statement about a CALL, not about
 * the camera: the adapter could ignore the channel, and a per-frame camera sync
 * could overwrite the result on the next frame.
 *
 * These cases run the real `CameraStateAdapter` against a real
 * `THREE.PerspectiveCamera` and a real `WeaponPresentationSystem`, and assert
 * the number the renderer would actually use:
 *
 *   before ADS : fov 75
 *   ADS held   : fov 61  (75 + -14)
 *   after ADS  : fov 75
 *
 * The two middle cases are the ones that make it survive a live session: the
 * per-frame snapshot the camera sync sends carries POSITION only (no fov), and
 * the base recapture after a look move must subtract the offset before storing
 * it, or the zoom bakes into the base and never leaves.
 */
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  CameraStateAdapter,
  getCameraAuthority,
  initCameraStateAdapter,
  setCameraProvider,
  setStateManagerProvider,
} from '@engine/2-systems/camera/CameraStateAdapter'
import { WeaponPresentationSystem } from '@engine/2-systems/gameplay/game/WeaponPresentationSystem'

const BASE_FOV = 75
const ADS_FOV_OFFSET = -14
const ADS_FOV = BASE_FOV + ADS_FOV_OFFSET

let camera: THREE.PerspectiveCamera
let adapter: CameraStateAdapter | null = null
let store: { fov: number }

const makeConfig = () => ({
  scene: { add: () => undefined, remove: () => undefined } as never,
  getCamera: () => camera as never,
  getLocalPlayerId: () => 'player_1',
  weaponSystem: {
    getChargeFraction: () => 0,
    getEquippedEnhancementLevel: () => 0,
  } as never,
  playerModels: { getGroup: () => null } as never,
  vfxMaker: { triggerPreset: () => undefined } as never,
})

function makeSystem(): WeaponPresentationSystem {
  return new WeaponPresentationSystem(makeConfig())
}

beforeEach(() => {
  if (!camera) {
    camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.1, 10000)
    store = { fov: BASE_FOV }
    setCameraProvider(() => camera)
    setStateManagerProvider(() => ({
      subscribe: () => () => undefined,
      update: (values: Record<string, unknown>) => {
        if (typeof values['camera.fov'] === 'number') store.fov = values['camera.fov']
      },
      get: (path: string) => (path === 'camera' ? { position: { x: 0, y: 0, z: 0 }, fov: store.fov } : undefined),
    }))
    adapter = initCameraStateAdapter()
  }
  // Normalise between cases: no ADS channel, base fov back at 75.
  camera.fov = BASE_FOV
  adapter!.applySnapshot({ fov: BASE_FOV }, getCameraAuthority())
})

afterEach(() => {
  adapter?.clearFovOffset('ads')
})

describe('aim down sights — the camera actually narrows', () => {
  it('holding ADS narrows the real camera fov by the channel offset', () => {
    const wp = makeSystem()

    wp.setAds(true)

    expect(wp.isAdsActive()).toBe(true)
    expect(camera.fov).toBeCloseTo(ADS_FOV, 6)
  })

  it('the per-frame camera snapshot (position only) does not wipe the zoom', () => {
    const wp = makeSystem()
    wp.setAds(true)

    // This is exactly what ClientWorldRuntimeCoordinatorCameraSync sends every
    // frame in first person: position + rotation, and NO fov.
    adapter!.applySnapshot(
      {
        position: { x: 4, y: 2, z: -3 },
        rotation: { x: 0, y: 0.5, z: 0 },
      },
      getCameraAuthority(),
    )

    expect(camera.fov).toBeCloseTo(ADS_FOV, 6)
  })

  it('recapturing the base after a look move does not bake the offset in', () => {
    const wp = makeSystem()
    wp.setAds(true)

    // `syncCameraToState` re-reads the live camera as the new BASE. If it copies
    // the already-narrowed 61 verbatim, releasing ADS restores 61 instead of 75
    // and the weapon stays zoomed for the rest of the session.
    adapter!.syncCameraToState()
    expect(store.fov).toBeCloseTo(BASE_FOV, 6)

    wp.setAds(false)

    expect(wp.isAdsActive()).toBe(false)
    expect(camera.fov).toBeCloseTo(BASE_FOV, 6)
  })
})
