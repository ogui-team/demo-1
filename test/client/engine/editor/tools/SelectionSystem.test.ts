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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { SelectionSystem } from '@engine/4-runtime/editor/tools/SelectionSystem'

describe('SelectionSystem', () => {
  beforeEach(() => {
    document.body.innerHTML = '<canvas id="canvas" width="800" height="600"></canvas>'
  })

  it('enables and disables selection, and notifies subscribers', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000)
    const entity = { id: 'entity-1', type: 'Object' }
    const entityManager = {
      onEntityCreated: vi.fn(() => () => undefined),
      onEntityDestroyed: vi.fn(() => () => undefined),
      onEntityUpdated: vi.fn(() => () => undefined),
      getEntities: vi.fn(() => [entity]),
    }
    const modeManager = { getMode: vi.fn(() => 'editor') }

    const system = new SelectionSystem(scene, entityManager as any, modeManager as any, camera, {
      enableLogging: false,
    })

    expect(system.isEnabled()).toBe(false)
    system.enable()
    expect(system.isEnabled()).toBe(true)

    const onSelect = vi.fn()
    const onDeselect = vi.fn()
    system.onSelect(onSelect)
    system.onDeselect(onDeselect)

    system.selectEntity('entity-1')
    expect(system.getSelected()).toBe('entity-1')
    expect(onSelect).toHaveBeenCalledWith('entity-1')

    system.deselect()
    expect(system.getSelected()).toBeNull()
    expect(onDeselect).toHaveBeenCalledWith('entity-1')

    expect(system.validateSelection()).toBe(true)
    system.disable()
    expect(system.isEnabled()).toBe(false)
  })

  it('refreshes selection outlines on gizmo events and frame updates', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000)
    const entity = { id: 'entity-1', type: 'Object' }
    const entityManager = {
      onEntityCreated: vi.fn(() => () => undefined),
      onEntityDestroyed: vi.fn(() => () => undefined),
      onEntityUpdated: vi.fn(() => () => undefined),
      getEntities: vi.fn(() => [entity]),
    }
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
    mesh.name = 'entity_entity-1'
    scene.add(mesh)
    const system = new SelectionSystem(scene, entityManager as any, { getMode: () => 'editor' }, camera)
    system.enable()
    system.selectEntity('entity-1')

    const setFromObject = vi.spyOn(THREE.BoxHelper.prototype, 'setFromObject')
    const updateWorldMatrix = vi.spyOn(mesh, 'updateWorldMatrix')
    const emitTransformChange = (): void => undefined
    let notifyTransformChange = (): void => undefined
    system.bindGizmoTransformChangeSource({ onTransformChange: (handler) => { notifyTransformChange = handler; return () => undefined } })

    setFromObject.mockClear()
    updateWorldMatrix.mockClear()
    notifyTransformChange()
    expect(updateWorldMatrix).toHaveBeenCalledWith(true, true)
    setFromObject.mockClear()
    system.update(1 / 60)
    expect(setFromObject).toHaveBeenCalledTimes(0)

    setFromObject.mockRestore()
    updateWorldMatrix.mockRestore()
    system.destroy()
  })

  it('resolves a child mesh to the root ECS entity id', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000)
    const entity = { id: 'root-entity', type: 'Object' }
    const entityManager = {
      onEntityCreated: vi.fn(() => () => undefined),
      onEntityDestroyed: vi.fn(() => () => undefined),
      onEntityUpdated: vi.fn(() => () => undefined),
      getEntities: vi.fn(() => [entity]),
    }
    const root = new THREE.Group()
    root.name = 'entity_root-entity'
    root.userData.entityId = 'root-entity'
    const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    child.name = 'visual-child'
    child.userData.entityId = 'visual-child'
    root.add(child)
    scene.add(root)
    const system = new SelectionSystem(scene, entityManager as any, { getMode: () => 'editor' }, camera)

    // The root-preference in `getEntityIdFromMesh` is driven by the ECS registry,
    // which only `enable()` populates from `entityManager.getEntities()`. Without
    // it nothing is a "real ECS entity" and the nearest ancestor id always wins.
    system.enable()
    expect((system as any).getEntityIdFromMesh(child)).toBe('root-entity')
    system.destroy()
  })

  it('selects multiple entities in a subtree when scene graph is set', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000)
    const selectableEntity = { id: 'entity-1', type: 'Object' }
    const entityManager = {
      onEntityCreated: vi.fn(() => () => undefined),
      onEntityDestroyed: vi.fn(() => () => undefined),
      onEntityUpdated: vi.fn(() => () => undefined),
      getEntities: vi.fn(() => [selectableEntity]),
    }
    const modeManager = { getMode: vi.fn(() => 'editor') }
    const system = new SelectionSystem(scene, entityManager as any, modeManager as any, camera)

    let subtreeCalled = false
    system.setSceneGraph({
      getSubtree: (rootId: string) => {
        subtreeCalled = true
        return [rootId, 'entity-2']
      },
    } as any)
    const onSelect = vi.fn()
    system.onSelect(onSelect)

    system.enable()
    system.selectWithSubtree('entity-1')
    expect(subtreeCalled).toBe(true)
    expect(onSelect).toHaveBeenCalledWith('entity-1')
  })
})
