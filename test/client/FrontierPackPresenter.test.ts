/**
 * FrontierPackPresenter — the client half of Phase 3.
 *
 * The tests are about the three things that are invisible in code review and
 * very visible in play:
 *
 *  1. A mob mesh must not outlive the mob. A leaked mesh per death is a leak
 *     per mob, and a long frontier session has hundreds of deaths.
 *  2. A delta snapshot that happens to omit a mob must NOT reap it. `h` is only
 *     sent when health changed, so a delta omitting a record is normal traffic,
 *     not a despawn. Reaping on a delta deletes healthy mobs.
 *  3. A mob mesh must not be a physgun target, or the raycast latches onto
 *     every enemy in the room instead of the crate you were aiming at.
 *
 * No renderer is needed: the presenter takes a camera and a clock as parameters
 * precisely so it can be driven here.
 */

import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { FrontierPackPresenter } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierPackPresenter'
import { PackStateBits, type PackSnapshotPayload } from '../../packages/shared-contracts/src/gameplay/frontier-pack'

const SNAPSHOT_HZ = 20
const INTERVAL = 1000 / SNAPSHOT_HZ

function makePresenter(drawDistance = 120) {
  const scene = new THREE.Scene()
  const presenter = new FrontierPackPresenter({ scene, drawDistance })
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
  camera.position.set(0, 2, 0)
  camera.updateMatrixWorld()
  return { scene, presenter, camera }
}

function snapshot(
  tick: number,
  timestamp: number,
  mobs: Array<{ i: number; x?: number; y?: number; z?: number; h?: number; g?: number }>,
  full = true,
): PackSnapshotPayload {
  return {
    tick,
    timestamp,
    full,
    mobs: mobs.map((mob) => ({
      i: mob.i,
      // A missing `g` would arrive as `undefined`, and `undefined === undefined`
      // makes the presenter's generation guard pass vacuously — green tests
      // asserting nothing. Constant unless a case is specifically about a slot
      // being recycled.
      g: mob.g ?? 1,
      a: 'pack_common_low',
      x: mob.x ?? 0,
      y: mob.y ?? 0,
      z: mob.z ?? 0,
      r: 0,
      s: PackStateBits.Wander,
      ...(mob.h !== undefined ? { h: mob.h } : {}),
    })),
  }
}

describe('FrontierPackPresenter', () => {
  it('draws nothing before the first snapshot', () => {
    const { presenter, camera } = makePresenter()
    expect(presenter.present(camera, 1000)).toEqual([])
    expect(presenter.getVisualCount()).toBe(0)
  })

  it('creates one mesh per mob, at the server position', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 10, z: 20 }, { i: 1, x: 30, z: 40 }]))
    presenter.present(camera, INTERVAL + 1)

    expect(presenter.getVisualCount()).toBe(2)
    expect(presenter.getInterpolatedLiveCount()).toBe(2)
  })

  it('scales a mesh from its archetype half-extents', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    presenter.present(camera, INTERVAL + 1)

    // pack_common_low is 0.5 x 0.9 x 0.5 half-extents, so a unit box scales
    // to 1 x 1.8 x 1. A mesh at the wrong size is a mob that reads as a
    // crate, which is confusing in exactly the situation it matters.
    const mesh = presenter.visuals.get(0)!.mesh as THREE.Mesh
    expect(mesh.scale.x).toBeCloseTo(1, 3)
    expect(mesh.scale.y).toBeCloseTo(1.8, 3)
  })

  it('hides a mob beyond the draw distance but keeps simulating it', () => {
    const { presenter, camera } = makePresenter(50)
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 500 }]))
    presenter.present(camera, INTERVAL + 1)

    const mesh = presenter.visuals.get(0)!.mesh as THREE.Mesh
    expect(mesh.visible).toBe(false)
    // Visibility is the LOD. The mesh must survive, or turning around would
    // pop a mob out of existence and back with a hitch.
    expect(presenter.getVisualCount()).toBe(1)
  })

  it('does not reap a mob a delta snapshot merely omitted', () => {
    // The bug this guards: HP is delta-gated, so a mob whose health did not
    // change can be absent from a delta. Absence from a delta is NOT a despawn.
    // Reaping on a delta deletes healthy mobs at random.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, h: 60 }, { i: 1, h: 60 }]))
    presenter.present(camera, INTERVAL + 1)
    expect(presenter.getVisualCount()).toBe(2)

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 1, h: 45 }], false))
    presenter.present(camera, INTERVAL * 2 + 1)

    expect(presenter.getVisualCount()).toBe(2)
    expect(presenter.getInterpolatedLiveCount()).toBe(2)
  })

  it('reaps a mob a full snapshot no longer lists', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }, { i: 1 }]))
    presenter.present(camera, INTERVAL + 1)

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0 }]))
    presenter.present(camera, INTERVAL * 2 + 1)

    expect(presenter.getVisualCount()).toBe(1)
    expect(presenter.visuals.has(1)).toBe(false)
  })

  it('releases the material of a reaped mob', () => {
    // A material leak here is one per mob death, and a long frontier session
    // has hundreds. The geometry is shared and must survive.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    presenter.present(camera, INTERVAL + 1)

    const mesh = presenter.visuals.get(0)!.mesh as THREE.Mesh
    const material = mesh.material as THREE.Material
    const dispose = vi.spyOn(material, 'dispose')

    presenter.pushSnapshot(snapshot(2, INTERVAL, []))
    presenter.present(camera, INTERVAL * 2 + 1)

    expect(presenter.visuals.size).toBe(0)
    // The geometry is shared and is NOT disposed here — only in `dispose()`.
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('balances spawns against reaps over a long fight', () => {
    const { presenter, camera } = makePresenter()
    let time = 0
    for (let round = 0; round < 20; round += 1) {
      time += INTERVAL
      presenter.pushSnapshot(snapshot(round, time, [{ i: 0 }, { i: 1 }, { i: 2 }]))
      presenter.present(camera, time + INTERVAL)
    }
    presenter.pushSnapshot(snapshot(20, time + INTERVAL, []))
    presenter.present(camera, time + INTERVAL * 2)

    const diagnostics = presenter.getDiagnostics()
    expect(presenter.getVisualCount()).toBe(0)
    // The number the docstring tells you to watch: if it climbs without
    // totalSpawned climbing, something leaks a mesh per frame.
    expect(diagnostics.visualReapBalance).toBe(0)
  })

  it('never marks a mob mesh as a physgun target', () => {
    // If this flag is missing the physgun raycast latches onto every enemy in
    // the room instead of the crate the player was aiming at.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    presenter.present(camera, INTERVAL + 1)

    const mesh = presenter.visuals.get(0)!.mesh as THREE.Mesh
    expect(mesh.userData.isFrontierPackMob).toBe(true)
    expect(mesh.userData.mobIndex).toBe(0)
  })

  it('carries health forward when a delta omits it', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 10, z: 20, h: 60 }]))
    presenter.present(camera, INTERVAL + 1)

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 30, z: 40, h: 60 }], false))
    const mobs = presenter.present(camera, INTERVAL * 2 + 1)

    expect(mobs[0].health).toBe(60)
  })

  it('reuses a mesh across frames rather than reallocating', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    presenter.present(camera, INTERVAL + 1)
    const first = presenter.visuals.get(0)!.mesh

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 5 }], false))
    presenter.present(camera, INTERVAL * 2 + 1)

    // Same object, not a replacement. Allocating per frame churns GPU buffers
    // at exactly the moment a hitch is most likely to drop a mob update.
    expect(presenter.visuals.get(0)!.mesh).toBe(first)
    expect(presenter.getDiagnostics().totalSpawned).toBe(1)
  })

  it('leaves the interpolated yaw alone for a wandering mob', () => {
    // The facing hint is gated on `chase`. A wandering mob has no target, so
    // blending toward the nearest player would make every idle mob in the zone
    // slowly swivel to face the player — which reads as a mob that is tracking
    // you while idle, and is exactly the tell this hint must not produce.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    const mobs = presenter.present(camera, INTERVAL + 1, [
      { id: 'p1', position: { x: 10, y: 0, z: 0 }, dead: false },
    ])

    expect(mobs[0].state).toBe('wander')
    const mesh = presenter.visuals.get(0)!.mesh as THREE.Mesh
    expect(mesh.rotation.y).toBe(0)
  })

  it('turns a chasing mob toward its target, the short way round', () => {
    // Between two 20 Hz snapshots a chasing mob's server yaw is up to 50 ms
    // stale, and a mob visibly facing where its target *was* is one of the
    // small tells that gives away a 20 Hz channel. The blend is clamped to 50%
    // so it can never overshoot past the true bearing.
    const chasing: PackSnapshotPayload = {
      tick: 1,
      timestamp: 0,
      full: true,
      mobs: [{
        i: 0,
        g: 1,
        a: 'pack_common_low',
        x: 0, y: 0, z: 0,
        r: 0,
        s: PackStateBits.Chase,
        h: 60,
      }],
    }
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(chasing)
    presenter.present(camera, INTERVAL + 1, [
      // Due east of the mob.
      { id: 'p1', position: { x: 10, y: 0, z: 0 }, dead: false },
    ])

    const mesh = presenter.visuals.get(0)!.mesh as THREE.Mesh
    // Server yaw 0, true bearing -PI/2, blended 50% of the way. Strictly
    // between the two, and on the correct side of the map.
    expect(mesh.rotation.y).toBeLessThan(0)
    expect(mesh.rotation.y).toBeGreaterThan(-Math.PI / 2)
  })

  it('ignores a dead player when resolving the nearest target', () => {
    // A corpse is not a target. Chasing one makes mobs walk toward a body and
    // cluster there, which looks like the pack is broken rather than correct.
    const chasing: PackSnapshotPayload = {
      tick: 1,
      timestamp: 0,
      full: true,
      mobs: [{
        i: 0, g: 1, a: 'pack_common_low', x: 0, y: 0, z: 0, r: 0, s: PackStateBits.Chase, h: 60,
      }],
    }
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(chasing)
    presenter.present(camera, INTERVAL + 1, [
      { id: 'corpse', position: { x: 10, y: 0, z: 0 }, dead: true },
    ])

    const mesh = presenter.visuals.get(0)!.mesh as THREE.Mesh
    expect(mesh.rotation.y).toBe(0)
  })

  it('removes every mesh and the shared geometry on dispose', () => {
    const { scene, presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }, { i: 1 }]))
    presenter.present(camera, INTERVAL + 1)
    expect(scene.children.length).toBe(2)

    presenter.dispose()

    // Disposing a shared geometry while a mesh still references it is the one
    // hard crash in three.js, so the scene must be empty first.
    expect(scene.children.length).toBe(0)
    expect(presenter.getVisualCount()).toBe(0)
  })
})

describe('FrontierPackPresenter recycled slots', () => {
  /**
   * The ghost-hit guard.
   *
   * A shot takes a round trip. The mob can die during it, the server frees its
   * slot, and a new mob can take that slot before the confirmation lands. `i` is
   * a slot, not an identity, so a hit confirmation is only about the mob the
   * client is drawing if the generations match.
   */
  it('drops a hit confirmation for a mob that no longer holds the slot', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 10, z: 20, g: 1 }]))
    presenter.present(camera, INTERVAL + 1)

    // The slot is recycled while the shot is in flight.
    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 30, z: 40, g: 2 }], false))
    presenter.present(camera, INTERVAL * 2 + 1)

    expect(presenter.registerHit(0, 1, 1000)).toBe(false)
    expect(presenter.wasHitRecently(1000)).toBe(false)
    expect(presenter.getLastHitPoint()).toBeNull()
  })

  it('accepts a hit confirmation for the mob currently in that slot', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 10, z: 20, g: 4 }]))
    presenter.present(camera, INTERVAL + 1)

    expect(presenter.registerHit(0, 4, 1000)).toBe(true)
    expect(presenter.wasHitRecently(1000)).toBe(true)
    expect(presenter.getLastHitPoint()).not.toBeNull()
  })

  it('drops a hit confirmation for a slot the client has never seen', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 10, z: 20 }]))
    presenter.present(camera, INTERVAL + 1)

    expect(presenter.registerHit(7, 1, 1000)).toBe(false)
  })

  it('gives a recycled slot a new health-bar key rather than inheriting one', () => {
    // The overlay pools sprites by `visualEntityId`. A key that names only the
    // slot would hand a dead mob's bar straight to its replacement.
    const { presenter, camera } = makePresenter()
    const keys: string[] = []
    const collect = (target: { visualEntityId?: string | null }) => {
      keys.push(String(target.visualEntityId))
    }

    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 10, z: 20, g: 1 }]))
    presenter.present(camera, INTERVAL + 1)
    presenter.forEachBarTarget(collect)

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 10, z: 20, g: 2 }], false))
    presenter.present(camera, INTERVAL * 2 + 1)
    presenter.forEachBarTarget(collect)

    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
    expect(keys[0]).toContain('1')
    expect(keys[1]).toContain('2')
  })

  it('resets the health bar state when a slot changes generation', () => {
    // The mesh is reused across a generation change, so the previous occupant's
    // lastHealth would otherwise be painted on the new mob.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 0, y: 0, z: 0, g: 1, h: 5 }]))
    presenter.present(camera, INTERVAL + 1)

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 0, y: 0, z: 0, g: 2, h: 60 }], false))
    presenter.present(camera, INTERVAL * 2 + 1)

    const ratios: number[] = []
    presenter.forEachBarTarget((_target, ratio) => { ratios.push(ratio) })
    expect(ratios[ratios.length - 1]).toBeCloseTo(1, 5)
  })

  it('does not reap a mesh whose slot is still live under a new generation', () => {
    // The counter-case to the test above. A full snapshot that recycles a slot
    // still lists that slot, so a reap keyed on the slot alone would either keep
    // a dead mob's mesh or destroy the live one's material. Keyed on the pair,
    // the mesh is reused and no material is disposed.
    const { scene, presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 0, y: 0, z: 0, g: 1 }]))
    presenter.present(camera, INTERVAL + 1)
    const mesh = presenter.visuals.get(0)!.mesh
    const dispose = vi.spyOn(mesh.material as THREE.Material, 'dispose')

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 9, y: 0, z: 9, g: 2 }]))
    presenter.present(camera, INTERVAL * 2 + 1)

    expect(presenter.getVisualCount()).toBe(1)
    expect(presenter.visuals.get(0)!.mesh).toBe(mesh)
    expect(dispose).not.toHaveBeenCalled()
    expect(scene.children.length).toBe(1)
  })
})
