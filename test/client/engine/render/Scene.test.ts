import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { initScene, getScene, addToScene, removeFromScene, clearScene, snapshotSceneRoot, replaceSceneRoot } from '@engine/render/Scene'

describe('Scene module', () => {
  beforeEach(() => {
    clearScene()
  })

  it('initializes scene and manages objects', () => {
    const scene = initScene()
    expect(scene).toBeDefined()
    expect((scene.background as THREE.Color).isColor).toBe(true)
    expect((scene.background as THREE.Color).getHex()).toBe(0x909090)
    expect(getScene()).toBe(scene)

    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    addToScene(box)
    expect(scene.children).toContain(box)

    removeFromScene(box)
    expect(scene.children).not.toContain(box)

    addToScene(box)
    clearScene()
    expect(scene.children.length).toBe(0)
  })

  it('does not freeze culled ground visibility across repeated world restores', () => {
    const scene = initScene()
    const group = new THREE.Group()
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160))
    ground.name = 'ground'
    ground.visible = false
    ground.frustumCulled = false
    ground.userData.cullingRegistrationId = 'static_level:old:ground'
    const hidden = new THREE.Object3D()
    hidden.name = 'hidden'
    hidden.visible = false
    group.add(ground, hidden)
    scene.add(group)
    for (let cycle = 0; cycle < 4; cycle++) {
      const snapshot = snapshotSceneRoot()!
      replaceSceneRoot(snapshot)
      const restored = scene.getObjectByName('ground')!
      expect(restored.visible).toBe(true)
      expect(restored.frustumCulled).toBe(true)
      expect(restored.userData.cullingRegistrationId).toBeUndefined()
      expect(scene.getObjectByName('hidden')!.visible).toBe(false)
    }
    expect(ground.visible).toBe(false)
  })
})
