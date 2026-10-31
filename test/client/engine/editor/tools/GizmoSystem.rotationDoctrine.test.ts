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

/**
 * Doctrine regression lock for `cumulative-delta-compound`.
 *
 * `worldDelta` handed to `applyRotation` is an offset from DRAG START, not a
 * per-frame increment. The original code premultiplied that cumulative delta
 * onto the live quaternion on every pointermove, so the rotation compounded
 * until the handle visibly slipped off the object it was editing — no error, no
 * warning, and the entity data looked fine while the scene graph was wrong.
 *
 * The invariant under test is therefore RELATIONAL, not an absolute angle: the
 * same cumulative delta applied twice must yield the same result twice, and the
 * result must be resolved against the drag-start snapshot rather than the live
 * rotation. Under compounding the second result is twice the first, so the
 * first assertion below is exactly what the old bug violated.
 */
describe('GizmoSystem rotation doctrine', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  function buildDragSession() {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000)
    const set = vi.fn(() => true)
    const stateManager = {
      get: vi.fn((key: string) => {
        if (key.endsWith('.position')) return { x: 0, y: 0, z: 0 }
        if (key.endsWith('.rotation')) return { x: 0, y: 0, z: 0 }
        if (key.endsWith('.scale')) return { x: 1, y: 1, z: 1 }
        return undefined
      }),
      set,
    }
    const modeManager = {
      getMode: vi.fn(() => 'editor'),
      registerListener: vi.fn(() => () => undefined),
    }

    const gizmo = new GizmoSystem(scene, stateManager as any, modeManager as any, camera, {
      enableLogging: false,
    })
    gizmo.setMode('rotate')
    gizmo.setSnapSettings({ enabled: false })

    const entity = new Entity('e1', 'TestObject')
    gizmo.setEntityManager({
      getEntity: () => entity,
      onEntityDestroyed: () => () => undefined,
      onEntityUpdated: () => () => undefined,
    } as any)

    const internals = gizmo as any
    internals.selectedEntityId = 'e1'
    internals.draggedAxis = 'y'
    internals.dragSelectionIds = ['e1']
    internals.dragStartCentroid.set(0, 0, 0)
    internals.dragStartSnapshots.set('e1', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    })

    const rotationWrites = () => set.mock.calls
      .filter((call: any) => call[0] === 'entities.e1.rotation')
      .map((call: any) => call[1] as { x: number; y: number; z: number })

    return { gizmo, entity, rotationWrites }
  }

  it('applies the same cumulative drag delta identically on every frame', () => {
    const { gizmo, rotationWrites } = buildDragSession()
    const internals = gizmo as any
    const cumulativeDelta = new THREE.Vector3(0, 0, 0.5)

    internals.applyRotation(cumulativeDelta)
    internals.applyRotation(cumulativeDelta)

    const writes = rotationWrites()
    expect(writes).toHaveLength(2)
    expect(writes[1]).toEqual(writes[0])
  })

  it('keeps the gizmo handle quaternion absolute rather than compounded', () => {
    const { gizmo } = buildDragSession()
    const internals = gizmo as any
    const cumulativeDelta = new THREE.Vector3(0, 0, 0.5)
    const identity = new THREE.Quaternion().toArray()

    internals.applyRotation(cumulativeDelta)
    const afterFirst = internals.gizmoGroup.quaternion.toArray()

    internals.applyRotation(cumulativeDelta)
    const afterSecond = internals.gizmoGroup.quaternion.toArray()

    // Component equality, not angleTo(): the handle is written with an absolute
    // copy, so the same cumulative delta must produce byte-identical state.
    // Under the old compounding path the second value was the product of both.
    expect(afterSecond).toEqual(afterFirst)
    expect(afterFirst).not.toEqual(identity)
  })

  it('still tracks the drag distance, so the identical-result lock is not vacuous', () => {
    const { gizmo, rotationWrites } = buildDragSession()
    const internals = gizmo as any

    internals.applyRotation(new THREE.Vector3(0, 0, 0.5))
    internals.applyRotation(new THREE.Vector3(0, 0, 1))

    const writes = rotationWrites()
    expect(writes).toHaveLength(2)
    expect(writes[1]).not.toEqual(writes[0])
  })

  it('resolves against the snapshot taken at drag start, not the live rotation', () => {
    const { gizmo, entity, rotationWrites } = buildDragSession()
    const internals = gizmo as any

    internals.applyRotation(new THREE.Vector3(0, 0, 0.5))
    const firstResult = { ...rotationWrites()[0] }

    // Something else moved the entity mid-drag (network, another tool). The
    // drag must still resolve against the drag-start snapshot, so the authored
    // result is unchanged instead of being live-rotation-relative.
    entity.setRotation({ x: 1.2, y: 0.4, z: 0 })
    internals.applyRotation(new THREE.Vector3(0, 0, 0.5))

    expect(rotationWrites()[1]).toEqual(firstResult)
  })

  it('keeps the gizmo quaternion unit-length so the handles cannot stretch', () => {
    const { gizmo } = buildDragSession()
    const internals = gizmo as any

    // three.js turns a non-unit quaternion on a scene-graph node into an
    // implicit scale of |q|^2. The rotate ring used to be written with such a
    // quaternion (built from a 0.5-length "axis"), so the arrows visibly grew
    // and shrank with every turn while the object itself rotated correctly.
    for (const delta of [
      new THREE.Vector3(0, 0, 0.5),
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0.4, 0, 0.7),
    ]) {
      internals.applyRotation(delta)
      expect(internals.gizmoGroup.quaternion.lengthSq()).toBeCloseTo(1, 10)
    }
  })

  it('rotates about the axis that was actually dragged', () => {
    const { gizmo, rotationWrites } = buildDragSession()
    const internals = gizmo as any

    internals.draggedAxis = 'y'
    internals.applyRotation(new THREE.Vector3(0, 0, 0.5))

    const written = rotationWrites()[0]
    expect(written.y).toBeCloseTo(1, 6)
    expect(written.x).toBeCloseTo(0, 6)
    expect(written.z).toBeCloseTo(0, 6)
  })

  it('detects compounding: the relational assertion above fails on the old behaviour', () => {
    // Meta-check for the assertions above. This is the exact arithmetic of the
    // original bug: the same cumulative delta premultiplied onto a live
    // quaternion twice. If this test ever starts passing, the relational
    // assertions above can no longer tell the two behaviours apart.
    const axis = new THREE.Vector3(0, 1, 0)
    const cumulativeDelta = new THREE.Quaternion().setFromAxisAngle(axis, 1)
    const live = new THREE.Quaternion()

    live.premultiply(cumulativeDelta)
    const afterFirstFrame = live.toArray()
    live.premultiply(cumulativeDelta)
    const afterSecondFrame = live.toArray()

    expect(afterSecondFrame).not.toEqual(afterFirstFrame)
  })
})

