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
import { GizmoSystem } from '@engine/4-runtime/editor/tools/GizmoSystem'
import { Entity } from '@engine/1-kernel/core/Entity'

describe('GizmoSystem', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('publishes transform changes and removes subscribers on disposal', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000)
    const gizmo = new GizmoSystem(scene, { get: vi.fn(), set: vi.fn(() => true) } as any, null, camera)
    const changed = vi.fn()
    const off = gizmo.onTransformChange(changed)

    ;(gizmo as any).emitTransformChange()
    expect(changed).toHaveBeenCalledTimes(1)
    off()
    ;(gizmo as any).emitTransformChange()
    expect(changed).toHaveBeenCalledTimes(1)

    gizmo.destroy()
  })

  it('initializes, cycles modes, attaches an entity, and cleans up', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000)
    const stateManager = {
      get: vi.fn((key: string) => {
        if (key === 'entities.entity-1.position') return { x: 1, y: 2, z: 3 }
        if (key === 'entities.entity-1.rotation') return { x: 0, y: 0, z: 0 }
        if (key === 'entities.entity-1.scale') return { x: 1, y: 1, z: 1 }
        return undefined
      }),
      set: vi.fn(() => true),
    }
    const modeManager = {
      getMode: vi.fn(() => 'editor'),
      registerListener: vi.fn(() => () => undefined),
    }

    const gizmo = new GizmoSystem(scene, stateManager as any, modeManager as any, camera, {
      enableLogging: false,
    })

    expect(gizmo.getMode()).toBe('translate')
    gizmo.setMode('rotate')
    expect(gizmo.getMode()).toBe('rotate')
    gizmo.setMode('scale')
    expect(gizmo.getMode()).toBe('scale')

    gizmo.attachEntity('entity-1')
    const debugState = gizmo.getDebugState()
    expect((debugState.metrics as any).selectedEntityId).toBe('entity-1')

    gizmo.disable()
    expect(gizmo.isEnabled()).toBe(false)
    expect(() => gizmo.destroy()).not.toThrow()
  })

  it('applies independent translate, rotate, and scale snap increments', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000)
    const gizmo = new GizmoSystem(scene, { get: vi.fn(), set: vi.fn(() => true) } as any, null, camera)

    gizmo.setSnapSettings({ enabled: true, translate: 0.5, rotate: Math.PI / 6, scale: 0.25 })
    expect((gizmo as any).snapValue(0.49, 0.5)).toBe(0.5)
    expect((gizmo as any).snapValue(Math.PI / 12, Math.PI / 6)).toBeCloseTo(Math.PI / 6)
    expect((gizmo as any).snapValue(0.24, 0.25)).toBe(0.25)

    gizmo.setSnapSettings({ translate: 0 })
    expect((gizmo as any).snapValue(0.49, 0)).toBe(0.49)
    gizmo.setSnapSettings({ enabled: false, translate: 0.5 })
    expect((gizmo as any).snapValue(0.49, 0.5)).toBe(0.49)

    gizmo.destroy()
  })

  it('keeps locked markers selectable but exposes no transform gizmo', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000)
    const stateManager = {
      get: vi.fn((key: string) => {
        if (key.endsWith('.position')) return { x: 0, y: 0, z: 0 }
        if (key.endsWith('.rotation')) return { x: 0, y: 0, z: 0 }
        if (key.endsWith('.scale')) return { x: 1, y: 1, z: 1 }
        return undefined
      }),
      set: vi.fn(() => true),
    }
    const modeManager = { getMode: vi.fn(() => 'editor'), registerListener: vi.fn(() => () => undefined) }
    const floor = new Entity('floor-1', 'WorldGround')
    floor.addComponent({ name: 'locked', data: { immovable: true } })
    const gizmo = new GizmoSystem(scene, stateManager as any, modeManager as any, camera, {
      enableLogging: false,
    })
    gizmo.setEntityManager({
      getEntity: () => floor,
      onEntityDestroyed: () => () => undefined,
      onEntityUpdated: () => () => undefined,
    })

    gizmo.setSelectedEntityIds([floor.id])
    expect((gizmo as any).selectedEntityId).toBe('floor-1')
    expect((gizmo as any).gizmoGroup.children).toHaveLength(0)
    expect((gizmo as any).validateTransformTarget(floor.id, 'test')).toBe(false)
    expect((gizmo.getDebugState().metrics as any).isTransformLocked).toBe(true)

    gizmo.destroy()
  })
})
