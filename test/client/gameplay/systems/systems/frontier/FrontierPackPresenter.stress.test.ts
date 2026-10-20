import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { FrontierPackPresenter } from '../../../../../../client/src/2-systems/gameplay/systems/frontier/FrontierPackPresenter'
import { PackStateBits, type PackSnapshotPayload } from '../../../../../../packages/shared-contracts/src/gameplay/frontier-pack'

/**
 * Frontier pack stress — the client half of Phase 3 at population scale.
 *
 * A frontier session has hundreds of mob deaths and spawns, and the presenter
 * owns one mesh per mob. The stress properties that matter:
 *
 *   1. Every mob in a full snapshot gets a mesh, and no mesh is duplicated.
 *   2. Reaping every mob on an empty full snapshot leaves zero visuals.
 *   3. totalSpawned - totalReaped == 0 after a full spawn/reap cycle — no leak
 *      per mob, per frame, or per recycle.
 *   4. The interpolator's live count tracks the visual count at every frame.
 *   5. A frame budget: 500 mobs across 300 frames must not throw, and every
 *      present returns the interpolated set the caller can drive.
 */
const SNAPSHOT_HZ = 20
const INTERVAL = 1000 / SNAPSHOT_HZ
const MOB_COUNT = 5000

function makePresenter(drawDistance = 1000) {
  const scene = new THREE.Scene()
  const presenter = new FrontierPackPresenter({ scene, drawDistance })
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 5000)
  camera.position.set(0, 10, 0)
  camera.updateMatrixWorld()
  return { scene, presenter, camera }
}

function fullSnapshot(tick: number, timestamp: number, x: number, z: number, h: number): PackSnapshotPayload {
  return {
    tick,
    timestamp,
    full: true,
    mobs: Array.from({ length: MOB_COUNT }, (_, j) => ({
      i: j,
      g: 1,
      a: 'pack_common_low',
      x: x + (j % 32) * 2 - 32,
      y: 10,
      z: z + Math.floor(j / 32) * 2 - 32,
      r: 0,
      s: PackStateBits.Wander,
      h,
    })),
  }
}

describe('FrontierPackPresenter stress — 512 mob pack at 20 Hz', () => {
  it('draws every mob in a full snapshot, exactly once each', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(fullSnapshot(1, 0, 0, 0, 100))
    presenter.present(camera, INTERVAL + 1)

    expect(presenter.getVisualCount()).toBe(MOB_COUNT)
    expect(presenter.getInterpolatedLiveCount()).toBe(MOB_COUNT)
    const diagnostics = presenter.getDiagnostics()
    expect(diagnostics.totalSpawned).toBe(MOB_COUNT)
    expect(diagnostics.totalReaped).toBe(0)
    expect(diagnostics.visualReapBalance).toBe(MOB_COUNT)
  }, 120_000)

  it('keeps all mobs drawn across 10 seconds of presenting', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(fullSnapshot(1, 0, 0, 0, 100))
    presenter.present(camera, INTERVAL + 1)

    const frames = 10 * SNAPSHOT_HZ
    for (let f = 0; f < frames; f += 1) {
      const now = (f + 1) * INTERVAL
      presenter.pushSnapshot(fullSnapshot(f + 2, now, f, f, 100 - f))
      presenter.present(camera, now + INTERVAL)
    }

    expect(presenter.getVisualCount()).toBe(MOB_COUNT)
    expect(presenter.getInterpolatedLiveCount()).toBe(MOB_COUNT)
    const diagnostics = presenter.getDiagnostics()
    expect(diagnostics.totalSpawned).toBe(MOB_COUNT)
    expect(diagnostics.totalReaped).toBe(0)
    expect(diagnostics.visualReapBalance).toBe(MOB_COUNT)
  }, 120_000)

  it('reaps every mob on an empty full snapshot, balance returns to zero', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(fullSnapshot(1, 0, 0, 0, 100))
    presenter.present(camera, INTERVAL + 1)
    expect(presenter.getVisualCount()).toBe(MOB_COUNT)

    presenter.pushSnapshot({ tick: 99, timestamp: 999, full: true, mobs: [] })
    presenter.present(camera, 999 + INTERVAL)

    expect(presenter.getVisualCount()).toBe(0)
    expect(presenter.getInterpolatedLiveCount()).toBe(0)
    const diagnostics = presenter.getDiagnostics()
    expect(diagnostics.totalSpawned).toBe(MOB_COUNT)
    expect(diagnostics.totalReaped).toBe(MOB_COUNT)
    expect(diagnostics.visualReapBalance).toBe(0)
  }, 120_000)

  it('spawn/reap cycle across multiple generations leaves no leak', () => {
    const { presenter, camera } = makePresenter()

    for (let cycle = 0; cycle < 5; cycle += 1) {
      presenter.pushSnapshot(fullSnapshot(cycle * 2 + 1, cycle * INTERVAL, cycle * 10, 0, 100))
      presenter.present(camera, cycle * INTERVAL + INTERVAL)
      expect(presenter.getVisualCount()).toBe(MOB_COUNT)

      presenter.pushSnapshot({ tick: cycle * 2 + 2, timestamp: cycle * INTERVAL + INTERVAL, full: true, mobs: [] })
      presenter.present(camera, (cycle + 1) * INTERVAL + INTERVAL)
      expect(presenter.getVisualCount()).toBe(0)
    }

    const diagnostics = presenter.getDiagnostics()
    expect(diagnostics.totalSpawned).toBe(MOB_COUNT * 5)
    expect(diagnostics.totalReaped).toBe(MOB_COUNT * 5)
    expect(diagnostics.visualReapBalance).toBe(0)
  }, 120_000)

  it('never duplicates a mesh for a live slot across frames', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(fullSnapshot(1, 0, 0, 0, 100))
    presenter.present(camera, INTERVAL + 1)

    const firstMesh = presenter.visuals.get(0)!.mesh
    const firstParts = presenter.visuals.get(0)!.parts.length

    for (let f = 0; f < 50; f += 1) {
      const now = (f + 1) * INTERVAL
      presenter.pushSnapshot(fullSnapshot(f + 2, now, f, f, 100))
      presenter.present(camera, now + INTERVAL)
    }

    const lastMesh = presenter.visuals.get(0)!.mesh
    const lastParts = presenter.visuals.get(0)!.parts.length
    expect(lastMesh).toBe(firstMesh)
    expect(lastParts).toBe(firstParts)
    expect(presenter.getVisualCount()).toBe(MOB_COUNT)
  }, 120_000)

  it('disposes every body and the shared geometry without throwing', () => {
    const { scene, presenter, camera } = makePresenter()
    presenter.pushSnapshot(fullSnapshot(1, 0, 0, 0, 100))
    presenter.present(camera, INTERVAL + 1)
    expect(scene.children.length).toBeGreaterThan(0)
    expect(presenter.getVisualCount()).toBe(MOB_COUNT)

    presenter.dispose()

    expect(presenter.getVisualCount()).toBe(0)
    expect(scene.children.length).toBe(0)
  }, 120_000)
})
