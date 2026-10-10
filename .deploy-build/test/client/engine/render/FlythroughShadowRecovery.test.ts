import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  countSceneShadowCasters,
  shouldRearmSunShadows,
} from '../../../../client/src/4-runtime/runtime/flythrough/FlythroughCameraRuntime'

/**
 * Regression lock for a capability the fly-through was quietly deleting.
 *
 * Measured before/during/after on one page: shadow casters went 1 → 0 → 0, and
 * never came back. `restoreEnvironment` wrote `castShadow` from a snapshot that
 * had captured `false` for a sun the engine builds with shadows on, so the
 * restore did its job perfectly and still left the engine flat-lit for the rest
 * of the session. The engine was darker after a fly-through than before it.
 *
 * The guard is deliberately narrow, and the second half of these tests is the
 * point: a world that legitimately had no casters must NOT get shadows forced
 * on, which is what the original restore comment was protecting.
 */

describe('fly-through shadow recovery', () => {
  describe('countSceneShadowCasters', () => {
    it('counts only lights that cast shadows', () => {
      const scene = new THREE.Scene()
      const sun = new THREE.DirectionalLight(0xffffff, 1)
      sun.castShadow = true
      const fill = new THREE.DirectionalLight(0xffffff, 0.4)
      const ambient = new THREE.AmbientLight(0xffffff, 0.5)
      scene.add(sun, fill, ambient)

      expect(countSceneShadowCasters(scene)).toBe(1)
    })

    it('counts a caster nested inside a group', () => {
      const scene = new THREE.Scene()
      const group = new THREE.Group()
      const spot = new THREE.SpotLight(0xffffff, 1)
      spot.castShadow = true
      group.add(spot)
      scene.add(group)

      expect(countSceneShadowCasters(scene)).toBe(1)
    })

    it('treats no scene as zero rather than throwing', () => {
      expect(countSceneShadowCasters(null)).toBe(0)
    })
  })

  describe('shouldRearmSunShadows', () => {
    it('fires when the restore would leave the scene with no caster', () => {
      expect(shouldRearmSunShadows(1, 0)).toBe(true)
    })

    it('stays quiet when a caster survived', () => {
      expect(shouldRearmSunShadows(1, 1)).toBe(false)
      expect(shouldRearmSunShadows(3, 1)).toBe(false)
    })

    it('stays quiet for a world that had no casters to begin with', () => {
      // The case the original restore comment was protecting: forcing shadows on
      // a world that never had them is its own silent behaviour change.
      expect(shouldRearmSunShadows(0, 0)).toBe(false)
    })
  })
})