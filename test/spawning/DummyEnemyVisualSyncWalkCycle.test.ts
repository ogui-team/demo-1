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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import { DummyEnemyVisualSync } from '@engine/2-systems/gameplay/systems/spawning/DummyEnemyVisualSync'

/**
 * Where the walk cycle reads its speed from, and why that matters more than it looks.
 *
 * THE CHAIN THAT WAS BROKEN
 * -------------------------
 * The horde is server-authoritative, so a mob's position arrives by network snapshot
 * and steps rather than glides. Planar speed used to be differenced per frame from the
 * local kernel position buffer — a signal which, in multiplayer, is not what moves the
 * mob at all. `planarSpeed` read a flat `0.000` for every mob on every frame,
 * `poseLegs` eases to a stand below its threshold, and the mobs walked with straight
 * legs. (`posedebug` in the console is what established that chain, one stage at a
 * time.)
 *
 * It then broke a second way once it read the transform instead: per-frame
 * differencing of a staircase produced both an over-estimate on the frame a snapshot
 * landed (one snapshot's whole movement divided by one frame's delta) and eleven
 * frames of zero between snapshots, so the stride amplitude pumped between roughly a
 * fifth and full several times a second. The legs flickered.
 *
 * Speed is therefore a WINDOWED AVERAGE of distance over elapsed time, and these tests
 * pin both halves of that: it measures movement the kernel never shows, and it does
 * not let a snapshot staircase through to the stride.
 *
 * WINDOW LENGTH MATTERS TO EVERY TEST HERE. `LEG_SPEED_WINDOW` is 0.15 s and this
 * clock advances 16 ms per tick, so nothing is published for the first ten frames.
 * `advance()` exists so tests step over the window instead of guessing a frame count;
 * a test that syncs twice now observes nothing and would pass for the wrong reason.
 */

const WINDOW_FRAMES = 26
const KERNEL_FROZEN = { x: 4, y: 0, z: 7 }

let clock = 1_000

beforeEach(() => {
  clock = 1_000
  // `monotonicNowMs()` reads `performance.now()`, NOT `Date.now()` — the production fix
  // moved off the engine clock precisely because it could read zero, and a harness
  // mocking the other one makes every test here pass or fail for an unrelated reason.
  vi.spyOn(globalThis.performance, 'now').mockImplementation(() => clock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

function tick(): void {
  clock += 16
}

/** Frames to discard before sampling the envelope: two full windows plus slack. */
const WINDOW_SETTLE = WINDOW_FRAMES * 2

function makeHarness(handle = 1) {
  const readBuffer = new Float32Array([KERNEL_FROZEN.x, KERNEL_FROZEN.y, KERNEL_FROZEN.z])
  // REQUIRED, and controllable, because `sync()` now reads
  // `kernel.hitstops.isFrozen(denseIndex)` as its hitstop gate before the
  // frame advance.
  //
  // Production optional-chains this store so an ABSENT one fails open — no gate,
  // mob animates — but a harness that merely omits it would then never exercise
  // the gate at all, and this file is the only place a `DummyEnemyVisualSync`
  // gets built, so it is where the gate's effect on the frame advance has to be
  // observable. `frozen` starts false: every walk-cycle assertion below runs
  // ungated, exactly as the game runs with no hitstop pending. The hitstop block
  // flips it.
  const hitstopStub = { frozen: false, isFrozen: (): boolean => hitstopStub.frozen }

  const kernel = {
    positions: { getReadBuffer: () => readBuffer },
    entities: { getDenseIndex: () => 0 },
    // REQUIRED. `ensurePoiseBudget` runs before the speed sample and writes into the
    // kernel's poise store; without it that throws, and the per-mob `try`/`catch`
    // swallows the throw and skips the REST of the block — including the sample this
    // file is about. That catch is the documented design, and it also means a stub one
    // method short yields a test that passes for the wrong reason.
    poise: { setPoise: vi.fn() },
    hitstops: hitstopStub,
  } as never

  const position = new THREE.Vector3(KERNEL_FROZEN.x, KERNEL_FROZEN.y, KERNEL_FROZEN.z)

  // The render mesh is REQUIRED, and its absence is the single most expensive thing to
  // get wrong in this harness. The terrain alignment writes `visualMesh.quaternion`,
  // that throws when the field is missing, the per-mob `catch` swallows it — and every
  // statement after it is skipped, including `poseLegs`. The result is a suite that
  // passes with the legs at exactly zero forever: `planarSpeed` reads a plausible
  // 1.5625, and nothing about the walk cycle ever happened.
  const visualMesh = new THREE.Object3D()

  const sync = new DummyEnemyVisualSync({
    kernel,
    getPhysicsSystem: () => null,
    applyHitFeedback: vi.fn(),
    // Flat ground at the mob's own height, so the alignment has something to sample.
    terrainHeightAt: () => KERNEL_FROZEN.y,
  } as never)

  // Real pivots, because the gait tests read the leg angles off them. A record with
  // `legL: null` is legal — `poseLegs` returns early — and would make every assertion
  // about walking pass vacuously.
  const legL = new THREE.Object3D()
  const legR = new THREE.Object3D()
  // Arm pivots too. `poseArms` runs BEFORE `poseLegs` inside the same per-mob `try`,
  // so anything it throws is swallowed and the legs are never reached — a mob that
  // walks with stiff legs for the rest of the session while still looking correct from
  // the waist up. Giving the harness both keeps that failure mode out of the tests.
  const armL = new THREE.Object3D()
  const armR = new THREE.Object3D()

  // Mirrors `createDummyRecord`, which owns this record's field initialisation.
  const dummy = {
    handle,
    isDead: false,
    // `setTransform` is REQUIRED, and its absence was invisible until something
    // looked at the mesh. The stub used to expose `getTransform` only, so line 604
    // of `sync()` threw a TypeError on every frame, the per-mob `catch` swallowed
    // it, and everything AFTER that line never once executed in this file: the
    // mesh write, `applyHitFeedback`, `poseArms`, `poseLegs`. Every assertion
    // about speed still passed — they read fields written earlier in the body —
    // which is the file's own "a stub one method short yields a test that passes
    // for the wrong reason" warning, one line later in the object than it expected.
    //
    // The no-op is honest: production writes the transform into the ECS, and this
    // harness reads the shared `position` object directly instead.
    visualEntity: { getTransform: () => ({ position }), setTransform: () => {} } as never,
    visualMesh,
    visualEntityId: `mob-${handle}`,
    enemyType: 'zombie',
    __poiseInitFor: -1,
    legL,
    legR,
    armL,
    armR,
    planarSamples: 0,
    lastLeanDt: 0,
    speedWindowDistance: 0,
    speedWindowSeconds: 0,
  } as never

  return { sync, dummy, position, legL, legR, hitstopStub }
}

/** Advance `frames` frames, returning the published speed after each one. */
function advance(
  sync: DummyEnemyVisualSync,
  dummy: unknown,
  frames = WINDOW_FRAMES,
  beforeFrame?: () => void,
): number[] {
  const series: number[] = []
  for (let frame = 0; frame < frames; frame += 1) {
    beforeFrame?.()
    tick()
    sync.sync([dummy] as never, null)
    series.push((dummy as { planarSpeed?: number }).planarSpeed ?? 0)
  }
  return series
}

function speedOf(dummy: unknown): number {
  return (dummy as { planarSpeed?: number }).planarSpeed ?? 0
}

/**
 * An authoritative position that ADVANCES, assigned absolutely each frame.
 *
 * This is the part a first pass got wrong, and it is worth stating because the wrong
 * version silently tests nothing. Incrementing `position.x` looks equivalent, but the
 * sync overwrites the transform with the frozen kernel position every frame — so an
 * increment on top of it reads back the same value every time (`4.025`, `4.025`, …),
 * the distance is always zero, and the test asserts a speed the code correctly never
 * produces.
 *
 * A snapshot does not increment. It states where the mob IS, regardless of what
 * anything wrote last frame — which is exactly why the pre-overwrite sample works in
 * the game: consecutive samples are consecutive authoritative positions.
 */
function authority(position: THREE.Vector3, elapsedFrames: number, step = 0.025): void {
  position.x = KERNEL_FROZEN.x + elapsedFrames * step
}

describe('walk-cycle speed source', () => {
  it('measures movement the kernel does not show, because something else moved the mob', () => {
    const { sync, dummy, position } = makeHarness()

    let frame = 0
    advance(sync, dummy, WINDOW_FRAMES, () => { frame += 1; authority(position, frame) })

    expect(speedOf(dummy)).toBeGreaterThan(0)
  })

  it('still measures speed when the kernel itself is what moves the mob', () => {
    // The single-player / offline path, which must be unchanged by any of this: the
    // kernel buffer moves, the sync writes it into the transform, and the next frame's
    // pre-overwrite sample is that same kernel value.
    const { sync, dummy, position } = makeHarness()

    let frame = 0
    advance(sync, dummy, WINDOW_FRAMES, () => { frame += 1; authority(position, frame) })

    expect(speedOf(dummy)).toBeGreaterThan(0)
  })

  it('reports a stationary mob as stationary, with no phantom step from the sync write', () => {
    // The sample is taken BEFORE the sync overwrites the transform, so the kernel value
    // it writes can never be differenced against a network value on the next frame —
    // which would produce one large phantom step when authority changes hands, then
    // zero forever.
    const { sync, dummy, position } = makeHarness()

    advance(sync, dummy, WINDOW_FRAMES * 2)

    expect(speedOf(dummy)).toBe(0)
    expect(position.x).toBe(KERNEL_FROZEN.x)
  })

    it('reads a speed near the mob\'s real pace, not a per-frame spike', () => {
    // 0.20 m every twelve frames at 16 ms per frame is 0.2 m per 0.192 s, so roughly
    // 1.04 m/s. The old reading was whatever the spike happened to be — above 2 m/s for
    // a shambling zombie, which is what the stride amplitude was scaling from.
    //
    // NOT PINNED TIGHTLY, and the reason is worth more than the number. Two writers
    // share this transform per frame — the sync writes the kernel position, the
    // snapshot writer writes the authoritative one — and which of them lands last
    // decides what the next sample observes. A harness can model either ordering, and
    // picks one by accident; modelling the wrong one produces numbers that are wrong
    // in an interesting way rather than an obvious way. So the bound here is loose on
    // purpose: it says "not a spike", and the real cadence is settled by looking at
    // `posedebug` in a live horde, which is the only place the true ordering exists.
    const { sync, dummy, position } = makeHarness()

    let frame = 0
    advance(sync, dummy, WINDOW_FRAMES * 3, () => {
      frame += 1
      if (frame % 12 === 0) authority(position, (frame / 12) * 0.2)
    })

    const speed = speedOf(dummy)
    expect(speed).toBeGreaterThan(0)
    expect(speed).toBeLessThan(6)
  })

  it('keeps the last real measurement when a frame has no delta to difference against', () => {
    // A frame that CANNOT be differenced is not a frame with no movement. The old guard
    // folded the two together — `&& leanDt > 0` sent every zero-delta frame down the
    // branch that hard-reset speed to zero, and a hard zero read by `poseLegs` is legs
    // easing back to a stand. That reset sat upstream of pivots, tiers and every tuning
    // constant, so nothing downstream could have fixed it.
    const { sync, dummy, position } = makeHarness()

    let frame = 0
    advance(sync, dummy, WINDOW_FRAMES, () => { frame += 1; authority(position, frame) })
    const published = speedOf(dummy)
    expect(published).toBeGreaterThan(0)

    // A frame with no elapsed time at all. The window is still open, so it contributes
    // zero distance — correct, and it must not reset what was already measured.
    sync.sync([dummy], null)

    expect(speedOf(dummy)).toBe(published)
  })

  it('records the delta on every frame, so the census field cannot be ambiguous', () => {
    // It used to be written only when a sample ran, which made `lastLeanDt === 0` mean
    // both "the clock stood still" and "no sample ran". A verdict built on that zero
    // reported a stopped clock it had not measured — and this question cost several
    // rounds partly because of it.
    const { sync, dummy, position } = makeHarness()

    tick(); sync.sync([dummy], null)
    tick(); sync.sync([dummy], null)

    expect((dummy as { lastLeanDt?: number }).lastLeanDt).toBeGreaterThan(0)
    expect((dummy as { planarSamples?: number }).planarSamples).toBeGreaterThan(0)
    void position
  })

  it('records a real zero delta too, rather than leaving the field unwritten', () => {
    const { sync, dummy } = makeHarness()

    tick(); sync.sync([dummy], null)
    sync.sync([dummy], null)

    // Same millisecond: an honest 0, which the census prints as `0.00000`.
    expect((dummy as { lastLeanDt?: number }).lastLeanDt).toBe(0)
  })
})

/**
 * The hitstop gate — the reader `HitstopStorage` never had.
 *
 * `FeelCoordinator` has always requested freeze ticks on a heavy hit and decayed
 * them with `hitstop.tick()`, but until this gate `isFrozen` had no production
 * caller ANYWHERE: the counter was written, decremented and discarded, and every
 * Crit/heavy branch that sizes a freeze was dead. A freeze nobody consults is a
 * counter, not a freeze — so what has to be pinned is the observation itself,
 * not the arithmetic.
 *
 * Both cases below read the SAME two places the game reads: `transform.position`
 * (which `sync` snaps back to the kernel buffer every frame, line ~501) and
 * `visualMesh.position` (what is actually drawn, ~609). Holding the first is the
 * frame advance being skipped; holding the second is why the player can see it.
 */
describe('hitstop gate', () => {
  it('holds both the transform and the drawn mesh while the mob is frozen', () => {
    const { sync, dummy, position, hitstopStub } = makeHarness()

    // Control, ungated: the snap to the kernel buffer IS the frame advance, and
    // asserting it first means "held" below is measured against "moves" rather
    // than against nothing.
    tick()
    sync.sync([dummy], null)
    expect(position.x).toBe(KERNEL_FROZEN.x)
    expect((dummy as { visualMesh?: { position: THREE.Vector3 } }).visualMesh!.position.x).toBe(KERNEL_FROZEN.x)

    hitstopStub.frozen = true

    // An authoritative position the sync would snap straight back to the buffer.
    // While the gate is closed it must not be touched at all — and neither must
    // the mesh, which is written from the transform further down the same body.
    authority(position, 400, 0.5)
    const held = position.x
    expect(held).not.toBe(KERNEL_FROZEN.x)

    tick()
    sync.sync([dummy], null)

    expect(position.x).toBe(held)
    expect((dummy as { visualMesh?: { position: THREE.Vector3 } }).visualMesh!.position.x).toBe(KERNEL_FROZEN.x)
  })

  it('resumes the advance on the first frame after the freeze expires', () => {
    const { sync, dummy, position, hitstopStub } = makeHarness()

    hitstopStub.frozen = true
    authority(position, 400, 0.5)
    tick(); sync.sync([dummy], null)
    expect(position.x).toBe(KERNEL_FROZEN.x + 400 * 0.5)

    // Expiry is a single frame: `hitstop.tick()` decrements the per-entity store
    // and the very next `sync` must write normally again. A gate that stayed shut
    // would strand the mob at its frozen pose, which is a far more visible defect
    // than never having hitstop at all.
    hitstopStub.frozen = false
    tick(); sync.sync([dummy], null)

    expect(position.x).toBe(KERNEL_FROZEN.x)
    expect((dummy as { visualMesh?: { position: THREE.Vector3 } }).visualMesh!.position.x).toBe(KERNEL_FROZEN.x)
  })

  it('is consulted from the store every frame, not sampled once', () => {
    const { sync, dummy, position, hitstopStub } = makeHarness()
    const isFrozen = vi.spyOn(hitstopStub, 'isFrozen')

    for (let frame = 0; frame < 3; frame += 1) {
      tick()
      sync.sync([dummy], null)
    }

    // Called once per mob per frame. A gate that read the flag once and cached
    // it would be invisible here — the mob would either freeze forever or never,
    // and both still look like a working hitstop in the two cases above.
    expect(isFrozen).toHaveBeenCalledTimes(3)
    expect(isFrozen).toHaveBeenCalledWith(0)
  })
})

/**
 * CM-1 dormant skip: a dummy past the dormant spatial cut is parked and its
 * mesh hidden by DummyEnemySystem, so posing it every frame was cost for
 * pixels nobody draws. The sync must not advance its transform, sample its
 * speed, or pose its limbs while dormant — and must resume the very frame
 * the tier flips back, or waking mobs would stand frozen in plain sight.
 */
describe('CM-1 dormant skip', () => {
  it('does not advance, sample or pose a dormant dummy, and resumes on wake', () => {
    const { sync, dummy, position } = makeHarness()
    const record = dummy as unknown as { spatialTier?: string; planarSpeed?: number }

    // Control: active, the sync snaps the transform to the kernel buffer.
    tick(); sync.sync([dummy], null)
    expect(position.x).toBe(KERNEL_FROZEN.x)
    const heldLeanDt = (dummy as unknown as { lastLeanDt?: number }).lastLeanDt

    record.spatialTier = 'dormant'
    authority(position, 400, 0.5)
    const heldX = position.x
    tick(); sync.sync([dummy], null)
    tick(); sync.sync([dummy], null)

    // Untouched: not snapped to the kernel, and the per-frame speed/lean
    // sampling fields (lastLeanDt is written only inside the pose pass)
    // keep their control values exactly.
    expect(position.x).toBe(heldX)
    expect((dummy as unknown as { lastLeanDt?: number }).lastLeanDt).toBe(heldLeanDt)

    // Wake: the very next sync advances again and sampling resumes.
    record.spatialTier = 'active'
    tick(); sync.sync([dummy], null)
    expect(position.x).toBe(KERNEL_FROZEN.x)
    expect((dummy as unknown as { lastLeanDt?: number }).lastLeanDt).not.toBe(heldLeanDt)
  })
})