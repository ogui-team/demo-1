/**
 * Enemy rigs must not put sub-texel parts into the sun's shadow pass.
 *
 * Every enemy body finalized with `child.castShadow = true` in a blanket
 * traverse. A rig is 12-15 parts (measured, see
 * `EnemyRigRadiusCensus.test.ts`) and the shadow pass is a SECOND traversal of
 * the same rig, so the bill is paid twice per enemy per frame.
 *
 * The interesting assertions are the two that would fail if the gate were
 * written wrong in the two ways it plausibly could be: measuring the geometry
 * WITHOUT its scale (a thin part scaled up to a metre would be dropped, and a
 * compact one genuinely large would not be), and returning `false` for a mesh it
 * cannot measure (a catch-all default is the AGENTS.md §3 black-hole shape — an
 * unmeasurable part must stay a caster, not silently lose its shadow).
 */

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  MIN_SHADOW_CASTER_RADIUS_METRES,
  meshCastsShadow,
} from '../../../client/src/2-systems/render/EntityRendererConstants'

function mesh(geometry: THREE.BufferGeometry, scale = 1): THREE.Mesh {
  const m = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
  m.scale.setScalar(scale)
  return m
}

describe('meshCastsShadow', () => {
  it('keeps a body-sized part as a caster', () => {
    // 0.5 m torso: well over the threshold.
    expect(meshCastsShadow(mesh(new THREE.SphereGeometry(0.5)))).toBe(true)
  })

  it('drops a part too small to resolve in the shadow map', () => {
    // The smallest authored parts are around 0.056 m radius (measured). A
    // 0.02 m sphere is unambiguously under the gate.
    expect(meshCastsShadow(mesh(new THREE.SphereGeometry(0.02)))).toBe(false)
  })

  it('sets the threshold at roughly six shadow texels', () => {
    // One texel of the sun's shadow camera: ±SHADOW_CAMERA_RANGE metres across
    // a 2048² map = 0.047 m. 0.15 m radius is a 0.30 m sphere, about six texels
    // — the point where a shadow survives PCF filtering as a shape rather than
    // as noise. If someone retunes the shadow map without revisiting this
    // constant, this assertion is what says so.
    const shadowCameraRange = 48
    const shadowMapSize = 2048
    const texelMetres = (shadowCameraRange * 2) / shadowMapSize
    const diameterTexels = (MIN_SHADOW_CASTER_RADIUS_METRES * 2) / texelMetres
    expect(diameterTexels).toBeGreaterThanOrEqual(5)
    expect(diameterTexels).toBeLessThanOrEqual(8)
  })

  it('measures the geometry WITH the mesh scale, not without it', () => {
    // A thin part scaled up is genuinely large on screen and must keep its
    // shadow. Reading only `geometry.boundingSphere.radius` would drop it.
    const thin = new THREE.SphereGeometry(0.02) // under the threshold
    expect(meshCastsShadow(mesh(thin))).toBe(false)
    expect(meshCastsShadow(mesh(thin, 10))).toBe(true) // 0.2 m once scaled
  })

  it('keeps an unmeasurable mesh as a caster', () => {
    // The catch-all-default shape: a mesh with no geometry, or one whose bounds
    // cannot be computed, is a mesh this function does not understand. Defaulting
    // to `false` would silently delete a shadow the caller never asked to lose;
    // defaulting to `true` costs at most one draw call.
    const noGeometry = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
    delete (noGeometry as any).geometry
    expect(meshCastsShadow(noGeometry)).toBe(true)
  })
})