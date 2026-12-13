/**
 * FrontierPackPresenter — CM-1 distance tiers.
 *
 * Beyond 60 m a mob's pose freezes and its body stops casting shadows;
 * beyond the 120 m draw distance it hides. The tier crossing must WRITE the
 * shadow flag (a mob that merely never had it written keeps whatever the
 * body builder left), and the walk bookkeeping must keep advancing while
 * paused so re-entry speed is not measured across the whole pause.
 */

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { FrontierPackPresenter } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierPackPresenter'
import { PackStateBits, type PackSnapshotPayload } from '../../packages/shared-contracts/src/gameplay/frontier-pack'

const INTERVAL = 1000 / 20

function makePresenter() {
  const scene = new THREE.Scene()
  const presenter = new FrontierPackPresenter({ scene })
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
  camera.position.set(0, 2, 0)
  camera.updateMatrixWorld()
  return { presenter, camera }
}

function snapshotAt(tick: number, timestamp: number, x: number): PackSnapshotPayload {
  return {
    tick,
    timestamp,
    full: true,
    mobs: [{ i: 0, g: 1, a: 'pack_common_low', x, y: 0, z: 0, r: 0, s: PackStateBits.Wander }],
  }
}

function partsOf(presenter: FrontierPackPresenter): THREE.Mesh[] {
  const mesh = (presenter as unknown as { visuals: Map<number, { mesh: THREE.Object3D }> }).visuals.get(0)!.mesh
  const parts: THREE.Mesh[] = []
  mesh.traverse((child) => { if (child instanceof THREE.Mesh) parts.push(child) })
  return parts
}

describe('FrontierPackPresenter CM-1 tiers', () => {
  it('defaults to the server AOI radius (120 m) for drawing', () => {
    const { presenter } = makePresenter()
    expect(presenter.getDiagnostics().drawDistance).toBe(120)
    expect(presenter.getDiagnostics().animDistance).toBe(60)
  })

  it('stops shadow casting past 60 m while staying visible, and restores it on re-entry', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshotAt(1, 0, 100))
    presenter.present(camera, INTERVAL + 1)

    const visual = (presenter as unknown as { visuals: Map<number, { mesh: THREE.Object3D }> }).visuals.get(0)!
    expect(visual.mesh.visible).toBe(true)
    const parts = partsOf(presenter)
    expect(parts.length).toBeGreaterThan(0)
    expect(parts.every((p) => p.castShadow === false), 'parts still cast at 100 m').toBe(true)

    // Camera walks up to the mob: tier crossing writes castShadow back on.
    camera.position.set(100, 2, 0)
    camera.updateMatrixWorld()
    presenter.present(camera, INTERVAL * 2 + 1)
    expect(parts.every((p) => p.castShadow === true), 'parts did not resume casting at melee range').toBe(true)
  })

  it('hides past the draw distance and does not animate while paused in the mid tier', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshotAt(1, 0, 100))
    presenter.present(camera, INTERVAL + 1)

    const visual = (presenter as unknown as {
      visuals: Map<number, { mesh: THREE.Object3D; walkPhase?: number; lastPosition?: { x: number; z: number } }>
    }).visuals.get(0)!

    // Paused tier: the walk phase never advances (the pose driver is gated),
    // but lastPosition tracks the mob so re-entry speed stays one-frame.
    expect(visual.walkPhase).toBeUndefined()
    expect(visual.lastPosition?.x).toBe(100)

    presenter.pushSnapshot(snapshotAt(2, INTERVAL, 5000))
    presenter.present(camera, INTERVAL * 2 + 1)
    expect(visual.mesh.visible).toBe(false)
    expect(presenter.getVisualCount()).toBe(1)
  })
})
