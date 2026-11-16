import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  entityRootName,
  resolveEntityHitLocation,
} from '@engine/4-runtime/runtime/coordinators/EntityHitLocation'

/**
 * The live zone source.
 *
 * The world path has no hurt-boxes; the zone comes from the rendered bounds of
 * the entity root. These cases pin the naming convention (`entity_<id>`, the one
 * `EntityRenderer` and the 2026-10-29 rebind both use) and the degrade.
 */

function sceneWithBody(): THREE.Scene {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  root.name = entityRootName('mob_1')
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial())
  mesh.position.y = 1 // feet at 0, head at 2
  root.add(mesh)
  scene.add(root)
  scene.updateMatrixWorld(true)
  return scene
}

describe('resolveEntityHitLocation', () => {
  it('classifies a hit against the rendered bounds', () => {
    const scene = sceneWithBody()

    expect(resolveEntityHitLocation(scene, 'mob_1', { x: 0, y: 1.8, z: 0 })).toBe('head')
    expect(resolveEntityHitLocation(scene, 'mob_1', { x: 0, y: 1.0, z: 0 })).toBe('torso')
    expect(resolveEntityHitLocation(scene, 'mob_1', { x: 0, y: 0.2, z: 0 })).toBe('limb')
  })

  it('degrades to the torso when the entity has no mesh in the scene', () => {
    const scene = sceneWithBody()

    expect(resolveEntityHitLocation(scene, 'nobody', { x: 0, y: 9, z: 0 })).toBe('torso')
  })

  it('degrades to the torso when there is no scene at all', () => {
    expect(resolveEntityHitLocation(null, 'mob_1', { x: 0, y: 1.8, z: 0 })).toBe('torso')
    expect(resolveEntityHitLocation(sceneWithBody(), '', { x: 0, y: 1.8, z: 0 })).toBe('torso')
  })

  it('does not confuse one entity with another', () => {
    const scene = sceneWithBody()
    const other = new THREE.Group()
    other.name = entityRootName('mob_2')
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    mesh.position.y = 0.5 // a knee-high drone: 0..1
    other.add(mesh)
    scene.add(other)
    scene.updateMatrixWorld(true)

    // The same world point is a head hit on the drone and a torso hit on the mob.
    expect(resolveEntityHitLocation(scene, 'mob_2', { x: 0, y: 0.9, z: 0 })).toBe('head')
    expect(resolveEntityHitLocation(scene, 'mob_1', { x: 0, y: 0.9, z: 0 })).toBe('torso')
  })
})