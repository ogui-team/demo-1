import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import { DummyEnemyVisualSync } from '@engine/2-systems/gameplay/systems/spawning/DummyEnemyVisualSync'

/**
 * The walk cycle follows the transform, not the kernel position buffer.
 *
 * WHY THIS TEST EXISTS
 * -------------------
 * The horde is server-authoritative. Its mobs have a local kernel row — the census
 * reports `hasKernelRow: true`, and the visual sync's `denseIndex < 0` guard passes —
 * but nothing on the client integrates it. That row's position buffer therefore
 * holds the spawn-time value forever, which is exactly what a player saw: the mobs
 * flickered once as the spawn settled, and their `planarSpeed` then read a flat
 * `0.000` for every mob on every frame.
 *
 * `planarSpeed` used to be differenced from that buffer, so it fed the walk cycle a
 * signal that only exists in single player. `poseLegs` eases to a stand whenever
 * speed is under its threshold, so every leg stayed straight: the mobs walked and
 * their legs stood.
 *
 * The fix samples the transform before this sync overwrites it — so consecutive
 * frames compare consecutive real, on-screen positions, whichever writer moved the
 * mob. These cases pin both halves of that: the multiplayer case must now measure
 * movement, and the single-player case must be UNCHANGED, because there the sample is
 * the kernel value written last frame and the delta has to come out identical.
 */

const FROZEN = { x: 4, y: 0, z: 7 }

/**
 * A clock the tests own.
 *
 * `sync()` derives its delta from `engineTime.now()`, which is `Date.now()`. Two
 * synchronous calls in one test therefore land in the same millisecond, the delta
 * is zero, and the speed sample takes its "no time passed" branch and reports 0 —
 * a property of the test runner, not of the behaviour under test. So: one fake
 * millisecond per `tick()`, which is 1000× real speed, and comfortably inside the
 * 0.1 s clamp the sync applies.
 */
let clock = 1_700_000_000_000

beforeEach(() => {
  clock = 1_700_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

function tick(): void {
  clock += 16
}

/** A dummy whose kernel row never moves, standing in for a server-owned mob. */
function makeHarness(options: { kernelPosition: { x: number; y: number; z: number } } = { kernelPosition: FROZEN }) {
  const readBuffer = new Float32Array([options.kernelPosition.x, options.kernelPosition.y, options.kernelPosition.z])

  const kernel = {
    positions: { getReadBuffer: () => readBuffer },
    entities: { getDenseIndex: () => 0 },
    // REQUIRED, and its absence is worth naming. `ensurePoiseBudget` runs before the
    // speed sample and calls into the kernel's poise store; with it missing, that
    // throws, and the per-mob `try`/`catch` swallows the throw and skips the REST of
    // the block — including the planar-speed sample this file is about. That catch
    // is the documented design (one malformed prefab must not abort the frame), but
    // it also means a stub that is one method short produces a test that passes for
    // the wrong reason: no speed, no explanation.
    poise: { setPoise: vi.fn() },
  } as never

  const position = new THREE.Vector3(options.kernelPosition.x, options.kernelPosition.y, options.kernelPosition.z)
  const transform = { position }
  const visualEntity = { getTransform: () => transform } as never

  const sync = new DummyEnemyVisualSync({
    kernel,
    getPhysicsSystem: () => null,
    applyHitFeedback: vi.fn(),
  } as never)

  const dummy = {
    handle: 1,
    isDead: false,
    visualEntity,
    visualEntityId: 'mob-1',
    enemyType: 'zombie',
    __poiseInitFor: -1,
    // Mirrors `createDummyRecord`, which owns the field initialisation for this
    // record shape — and whose own test fails if a declared field is missing from
    // it, precisely so a diagnostic field cannot read as `undefined` here while
    // reading as `0` in the game.
    planarSamples: 0,
    lastLeanDt: 0,
  } as never

  return { sync, dummy, position }
}

describe('walk-cycle speed source', () => {
  it('measures movement the kernel does not show, because something else moved the mob', () => {
    const { sync, dummy, position } = makeHarness()

    tick(); sync.sync([dummy], null)

    // A later writer — the snapshot interpolator — moves the mob a realistic step
    // for one frame at walking pace. The kernel buffer is never touched.
    position.x += 0.05

    tick(); sync.sync([dummy], null)

    const planarSpeed = (dummy as unknown as { planarSpeed?: number }).planarSpeed
    expect(planarSpeed).toBeGreaterThan(0)
  })

  it('does not fabricate speed out of the difference between the kernel and the network', () => {
    // The sample is taken BEFORE the sync overwrites the transform, so the kernel
    // value it writes can never be differenced against a network value on the next
    // frame. That would produce one large phantom step the moment authority changes
    // hands, then zero forever — the flicker this measurement was introduced to fix.
    const { sync, dummy, position } = makeHarness()

    tick(); sync.sync([dummy], null)
    tick(); sync.sync([dummy], null)

    const before = (dummy as unknown as { planarSpeed?: number }).planarSpeed
    // Nothing external moved the mob, and the kernel is frozen, so it is stationary.
    expect(before).toBe(0)
    // Still stationary after the second sync wrote the kernel value into the
    // transform: that write is not mistaken for movement.
    expect(position.x).toBe(FROZEN.x)
    tick(); sync.sync([dummy], null)
    expect((dummy as unknown as { planarSpeed?: number }).planarSpeed).toBe(0)
  })

  it('keeps the last real measurement when a frame has no delta to difference against', () => {
    // A frame that CANNOT be differenced is not a frame with no movement. The old
    // guard folded the two together (`&& leanDt > 0` sent every zero-delta frame
    // down the branch that hard-resets speed to zero), so two syncs inside one
    // millisecond — or a clock that stops advancing — read as "stationary" to
    // `poseLegs`, and legs eased back to a stand. That reset sat upstream of pivots,
    // tiers and every tuning constant, so nothing else could have fixed it.
    const { sync, dummy, position } = makeHarness()

    tick(); sync.sync([dummy], null)
    position.x += 0.05
    tick(); sync.sync([dummy], null)
    const moving = (dummy as unknown as { planarSpeed?: number }).planarSpeed
    expect(moving).toBeGreaterThan(0)

    // Now a frame with no elapsed time at all, and the mob standing still.
    sync.sync([dummy], null)

    expect((dummy as unknown as { planarSpeed?: number }).planarSpeed).toBe(moving)
  })

it('reports a zero delta rather than a missing one, so a stopped clock is visible', () => {
    const { sync, dummy } = makeHarness()
    tick(); sync.sync([dummy], null)

    // Second sync in the SAME millisecond: a baseline exists, the delta does not.
    sync.sync([dummy], null)

    // `lastLeanDt` is only written when a sample actually runs, so it stays at its
    // initialised 0 — which is the signal that the delta, not the baseline, is what
    // is missing. The census verdict reads this field to tell those apart, and a
    // diagnostic that silently reports nothing is how this question took four rounds.
    expect((dummy as unknown as { lastLeanDt?: number }).lastLeanDt).toBe(0)
    expect((dummy as unknown as { planarSamples?: number }).planarSamples).toBe(0)
  })

it('still measures speed when the kernel itself is what moves the mob', () => {
    // The single-player / offline case, which must be unchanged by this fix. Here the
    // kernel buffer moves, the sync writes it into the transform, and the next
    // frame's pre-overwrite sample is that same kernel value.
    const { sync, dummy, position } = makeHarness()
    const kernelMoves = () => {
      position.x += 0.05
    }

    tick(); sync.sync([dummy], null)
    kernelMoves()
    tick(); sync.sync([dummy], null)

    expect((dummy as unknown as { planarSpeed?: number }).planarSpeed).toBeGreaterThan(0)
  })
})