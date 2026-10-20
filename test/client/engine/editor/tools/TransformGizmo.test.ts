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
import { TransformGizmo } from '@engine/4-runtime/editor/tools/TransformGizmo'

describe('TransformGizmo', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('cycles modes, attaches an entity, and detaches cleanly', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000)
    const stateStore = new Map<string, unknown>([
      ['entities.entity-1.position', { x: 1, y: 2, z: 3 }],
      ['entities.entity-1.rotation', { x: 0, y: 0, z: 0 }],
      ['entities.entity-1.scale', { x: 1, y: 1, z: 1 }],
    ])
    const stateManager = {
      get: vi.fn((key: string) => stateStore.get(key)),
      set: vi.fn((key: string, value: unknown) => {
        stateStore.set(key, value)
        return true
      }),
    }
    const entity = {
      id: 'entity-1',
      type: 'Object',
      getPosition: () => ({ x: 1, y: 2, z: 3 }),
      getRotation: () => ({ x: 0, y: 0, z: 0 }),
      getScale: () => ({ x: 1, y: 1, z: 1 }),
      setPosition: vi.fn(),
      setRotation: vi.fn(),
      setScale: vi.fn(),
    }

    const gizmo = new TransformGizmo(scene, stateManager as any, camera)
    expect(gizmo.getMode()).toBe('move')
    gizmo.cycleMode()
    expect(gizmo.getMode()).toBe('rotate')
    gizmo.cycleMode()
    expect(gizmo.getMode()).toBe('scale')

    gizmo.enable()
    gizmo.setEntity(entity as any)
    expect(gizmo.getEntity()).toBe(entity)

    gizmo.setEntity(null)
    expect(gizmo.getEntity()).toBeNull()

    gizmo.destroy()
    expect(document.getElementById('gizmo-mode-indicator')).toBeNull()
  })
})
