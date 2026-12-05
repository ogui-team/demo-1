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
import { PackStateBits, PACK_ARCHETYPES, PACK_ARCHETYPES_BY_ID, type PackSnapshotPayload } from '../../packages/shared-contracts/src/gameplay/frontier-pack'
import { BUILTIN_PREFABS } from '../../client/src/assets/prefabs'
import { createInstance } from '../../client/src/2-systems/gameplay/systems/assets/AssetRegistry'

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
  mobs: Array<{ i: number; x?: number; y?: number; z?: number; h?: number; g?: number; a?: string }>,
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
      a: mob.a ?? 'pack_common_low',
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

  it('draws a composite prefab body, not a primitive box', () => {
    // THE POINT OF THE 2026-10-05 CHANGE, and the test that stops it regressing.
    //
    // A frontier mob used to be one `THREE.Mesh` on a unit `BoxGeometry`. The
    // archetype table now carries `visualPrefab`, and `pack_common_low` names
    // `enemy_jungle_stalker` — a five-part body. A player who sees a coloured cube
    // next to a singleplayer zombie has found this again.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    presenter.present(camera, INTERVAL + 1)

    const mesh = presenter.visuals.get(0)!.mesh
    // More than one part, and specifically not a bare box: the part count is what
    // distinguishes a prefab body from the primitive fallback, and asserting the
    // count (rather than only "not a box") means a regression to a single mesh
    // also fails.
    const parts: THREE.Mesh[] = []
    mesh.traverse((child) => { if (child instanceof THREE.Mesh) parts.push(child) })
    expect(parts.length).toBeGreaterThan(1)
    expect(mesh).not.toBeInstanceOf(THREE.Mesh)
  })

  it('seats the prefab body on the ground, at its authored size', () => {
    // This test used to be called "scales the prefab body to its OWN collider
    // height", and it pinned the target of the size fit: `halfExtents.y * 2`.
    // That fit belongs to the COMPOSITE branch and moved with it — a model is
    // drawn at its authored size, because fitting the height of a 0.73 m
    // quadruped to a 2.0 m collider stretched it to 4.4 m. The collider-height
    // relationship across all four tiers is now asserted in
    // `FrontierPackCompositeFallback.test.ts`, on the branch that has it.
    //
    // What is left is the property BOTH branches must hold, and it is the one
    // that has produced three separate real bugs: the feet land on the root's
    // origin, which is where `present()` writes the snapshot's y.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    presenter.present(camera, INTERVAL + 1)

    const mesh = presenter.visuals.get(0)!.mesh
    const bounds = new THREE.Box3().setFromObject(mesh)

    // One decimal, not two: a model part can be posed below its rest line by an
    // authored animation, and the floor, not the pose, is what is being pinned.
    expect(bounds.min.y, 'the body floats above or sinks through the ground').toBeCloseTo(0, 1)

    // And no rescale: the drawn height is the model's, not the archetype's.
    const archetype = PACK_ARCHETYPES_BY_ID.get('pack_common_low')!
    const prefab = BUILTIN_PREFABS[archetype.visualPrefab! as keyof typeof BUILTIN_PREFABS] as
      | { assetKey?: string }
    const authored = new THREE.Box3().setFromObject(createInstance(prefab.assetKey!)!)
      .getSize(new THREE.Vector3())
    expect(bounds.max.y - bounds.min.y).toBeCloseTo(authored.y, 5)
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
    //
    // Rewritten for composite bodies. It used to spy on `mesh.material`, which
    // works only because a mob WAS one mesh — `THREE.Group.material` is
    // `undefined`, and reading `.dispose` off it throws. The old assertion could
    // not have caught that; this one asserts on every part, which is also what
    // "the leak is per mob" now means, since a prefab mob owns several materials.
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0 }]))
    presenter.present(camera, INTERVAL + 1)

    const mesh = presenter.visuals.get(0)!.mesh
    const parts: THREE.Mesh[] = []
    mesh.traverse((child) => { if (child instanceof THREE.Mesh) parts.push(child) })
    expect(parts.length).toBeGreaterThan(1)
    const spies = parts.map((part) => vi.spyOn(part.material as THREE.Material, 'dispose'))

    presenter.pushSnapshot(snapshot(2, INTERVAL, []))
    presenter.present(camera, INTERVAL * 2 + 1)

    expect(presenter.visuals.size).toBe(0)
    // Every part released exactly once — a double dispose is as wrong as none.
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1)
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
    //
    // Composite-aware: the spy is on every PART's material, and `scene.children`
    // counts groups now. Both changed with the body, and the "one child per mob"
    // count is now what proves the old body was replaced rather than duplicated —
    // `releaseBody` runs on the generation change, so a mob whose archetype is
    // also recycled rebuilds rather than growing a body per occupant.
    const { scene, presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, x: 0, y: 0, z: 0, g: 1 }]))
    presenter.present(camera, INTERVAL + 1)
    const mesh = presenter.visuals.get(0)!.mesh
    const parts: THREE.Mesh[] = []
    mesh.traverse((child) => { if (child instanceof THREE.Mesh) parts.push(child) })
    const spies = parts.map((part) => vi.spyOn(part.material as THREE.Material, 'dispose'))

    presenter.pushSnapshot(snapshot(2, INTERVAL, [{ i: 0, x: 9, y: 0, z: 9, g: 2 }]))
    presenter.present(camera, INTERVAL * 2 + 1)

    expect(presenter.getVisualCount()).toBe(1)
    expect(presenter.visuals.get(0)!.mesh).toBe(mesh)
    expect(scene.children.length).toBe(1)
    // The mesh OBJECT survives the recycle — same archetype, so `releaseBody` is
    // not called and nothing is disposed.
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })
})

describe('FrontierPackPresenter seating — the snapshot y IS the mob feet', () => {
  /**
   * THE SERVER'S Y CONVENTION, PINNED AT THE LAST PLACE IT CAN GO WRONG.
   *
   * `FrontierPackRuntime.snapToWalkableSurface` writes `position.y =
   * getWalkableSurfaceHeightAt(x, z)` every tick — the mob's FEET on the
   * terrain — and `FrontierPackSnapshot` sends that y verbatim. The presenter
   * writes it to the root's position. So the drawn body's bottom must land at
   * that y: the prefab path seats itself (`resolvePrefabMesh` lifts the inner
   * motion group by `-bounds.min.y`), and the primitive fallback does the same
   * arithmetic for a centred unit box.
   *
   * These run at y = 10, not y = 0. Every feet/centre mistake in this repo has
   * been accidentally correct on flat ground at the origin — `origin.y` is 0
   * there, and a half-metre error at y = 0 is indistinguishable from a
   * different half-metre error. A height the terrain actually has is the only
   * value that discriminates.
   */
  it('seats every archetype body ON the surface', () => {
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(
      snapshot(1, 0, PACK_ARCHETYPES.map((archetype, i) => ({ i, a: archetype.id, y: 10 }))),
    )
    presenter.present(camera, INTERVAL + 1)

    for (let i = 0; i < PACK_ARCHETYPES.length; i += 1) {
      const body = presenter.visuals.get(i)!.mesh
      const bounds = new THREE.Box3().setFromObject(body)
      // Bottom at the snapshot y, and a body with real height above it: a
      // centred body would put min.y at 10 − halfHeight and fail both.
      expect(bounds.min.y, PACK_ARCHETYPES[i].id).toBeCloseTo(10, 1)
      expect(bounds.max.y, PACK_ARCHETYPES[i].id).toBeGreaterThan(10.5)
    }
  })

  it('seats the primitive fallback box ON the surface, not halfway through it', () => {
    // THE FALLBACK HALF-BURIAL, which is the exact "mobs stuck halfway in the
    // floor" symptom: the unit BoxGeometry is CENTRED on its own origin, so a
    // scaled box at the feet position spans feet − halfHeight … feet + halfHeight
    // — half the mob under the floor, with no error anywhere. The lift lives on
    // an inner node because `present()` rewrites the root's position every frame.
    //
    // An UNKNOWN archetype id reaches the fallback (archetype data absent →
    // default extents), which is also the path a stale shared-contracts build
    // takes; the report assertion below pins that it says so instead of drawing
    // anonymous boxes in silence.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { presenter, camera } = makePresenter()
    presenter.pushSnapshot(snapshot(1, 0, [{ i: 0, a: 'pack_seating_probe_unknown', y: 10 }]))
    presenter.present(camera, INTERVAL + 1)

    const body = presenter.visuals.get(0)!.mesh
    const bounds = new THREE.Box3().setFromObject(body)
    expect(bounds.min.y).toBeCloseTo(10, 1)
    // Default halfExtents.y is 0.9, so the seated box is 1.8 m tall. The old
    // centred box spanned 9.1 … 10.9; these two assertions together fail it.
    expect(bounds.max.y).toBeCloseTo(11.8, 1)

    error.mockRestore()
  })

  it('reports an unknown archetype id once per id, not once per mob', () => {
    // The black-hole rule: unknown input must stay observable. The fallback for
    // an unknown id has no prefab name to complain about, so without this the
    // only tell is a box among prefab bodies.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { presenter, camera } = makePresenter()
    const unknown = 'pack_seating_probe_reported'

    // Two mobs, the same unknown id, two frames: the report is per ID.
    presenter.pushSnapshot(snapshot(1, 0, [
      { i: 0, a: unknown },
      { i: 1, a: unknown },
    ]))
    presenter.present(camera, INTERVAL + 1)
    presenter.pushSnapshot(snapshot(2, INTERVAL, [
      { i: 0, a: unknown },
      { i: 1, a: unknown },
    ], false))
    presenter.present(camera, INTERVAL * 2 + 1)

    const reports = error.mock.calls.filter((call) => String(call[0]).includes(unknown))
    expect(reports).toHaveLength(1)
    expect(String(reports[0]?.[0])).toContain('PACK_ARCHETYPES_BY_ID')

    error.mockRestore()
  })
})
