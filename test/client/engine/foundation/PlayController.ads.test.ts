// @vitest-environment happy-dom
//
// THE INPUT END OF AIM-DOWN-SIGHTS
// ================================
// `ADS.test.ts` proves that `WeaponPresentationSystem.setAds()` does the right
// thing. It cannot prove that anything ever CALLS it, and for the whole of the
// feature's life nothing did:
//
//   PlayController -> `Engine.getWeaponPresentationSystem?.()` -> undefined
//
// `PlayController` does not import the runtime facade; it reads the ambient
// `Engine` global declared in `global.d.ts`. That global is built by
// `mountEngineGlobalProxy()`, which used to forward a HAND-WRITTEN allow-list of
// member names. `getWeaponPresentationSystem` was not on the list, so the
// optional call was a no-op: no error, no warning, no FOV change, no viewmodel
// centring, on every right-click.
//
// These cases drive the REAL pointer handlers through the REAL global proxy, so
// the failing link is the one that actually broke. They fail against the
// allow-list proxy even though every unit below it is green.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController'
import {
  mountEngineGlobalProxy,
  unmountEngineGlobalProxy,
} from '@engine/0-foundation/foundation/EngineGlobals'

interface FakeWeaponPresentation {
  setAds: ReturnType<typeof vi.fn>
  isAdsActive: () => boolean
}

let weaponPresentation: FakeWeaponPresentation
let previousEngine: unknown

/** A right/left button press, as the browser delivers it to `InputManager`. */
function pointerEvent(type: 'mousedown' | 'mouseup', button: number): MouseEvent {
  return new MouseEvent(type, { button, bubbles: true, cancelable: true })
}

beforeEach(() => {
  previousEngine = (globalThis as Record<string, unknown>).Engine
  weaponPresentation = { setAds: vi.fn(), isAdsActive: () => false };

  // The facade the runtime parks on `__Engine` during bootstrap. Only the two
  // members this suite needs: the one the old allow-list did not carry (ADS)
  // and a second that was missing for the same reason.
  (globalThis as Record<string, unknown>).__Engine = {
    getWeaponPresentationSystem: () => weaponPresentation,
    getGasAbilitySystem: () => null,
  }
  mountEngineGlobalProxy()
})

afterEach(() => {
  unmountEngineGlobalProxy()
  delete (globalThis as Record<string, unknown>).__Engine
  if (previousEngine !== undefined) {
    (globalThis as Record<string, unknown>).Engine = previousEngine
  }
})

describe('PlayController — aim down sights is wired to the presentation system', () => {
  it('right mouse DOWN asks the live weapon presentation system to aim', () => {
    const controller = new PlayController()
    controller.enable()

    const handled = controller.handlePointerDown(pointerEvent('mousedown', 2))

    expect(weaponPresentation.setAds).toHaveBeenCalledWith(true)
    // The press is deliberately not consumed: the same click must still reach
    // the combat system, which is why the handler returns false.
    expect(handled).toBe(false)
  })

  it('right mouse UP releases aim', () => {
    const controller = new PlayController()
    controller.enable()

    controller.handlePointerDown(pointerEvent('mousedown', 2))
    weaponPresentation.setAds.mockClear()

    controller.handlePointerUp(pointerEvent('mouseup', 2))

    expect(weaponPresentation.setAds).toHaveBeenCalledWith(false)
  })

  it('left mouse does not touch ADS', () => {
    const controller = new PlayController()
    controller.enable()

    controller.handlePointerDown(pointerEvent('mousedown', 0))

    expect(weaponPresentation.setAds).not.toHaveBeenCalled()
  })
})
