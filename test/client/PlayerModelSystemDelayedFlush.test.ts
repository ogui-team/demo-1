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

/**
 * The interpolation buffer that never drained — "remote players don't move".
 *
 * WHAT BROKE
 * ----------
 * `flushDelayedSnapshot` compared the SERVER's snapshot stamp against
 * `Engine.time.now()`. Those are two clocks on two machines, and in this client
 * they are not even the same KIND of clock:
 *
 *   - the server stamps `Date.now()` on its own machine → real epoch, ~1.79e12;
 *   - the client's `Engine.time.now()` AND its `Date.now()` are both pinned to 0
 *     by the determinism shim (`injectLegacyDeterminismShim` rewrites `Date.now`
 *     to `time.now()`, and `DeterministicTimeImpl` has no gameLoop and no anchor,
 *     so `now()` = `anchorMs + tickIndex * 16` = 0 forever).
 *
 * `targetTime = 0 - 50 = -50`, so `snapshot.timestamp <= targetTime` was false
 * for every snapshot that ever arrived. The buffer filled to its cap of 8,
 * discarded the oldest of every burst, and never handed anything to the
 * interpolator: `lastQueuedSnapshotSeq` stayed 0 and the avatar's `targetPos`
 * stayed at its spawn transform for the whole session.
 *
 * The measured tell, from a live two-client session: the WIRE snapshot moved
 * 4.20 m across the window while the RENDERED avatar moved 0.00 m and the
 * buffer sat pinned at `pending: 8`. Correct data, wrong render — the shape
 * from AGENTS.md §3 says look at the later pass, and the later pass is here.
 *
 * WHAT THE FIX IS
 * ---------------
 * The delay is a statement about LOCAL time ("hold each snapshot 50 ms before
 * rendering it"), so it is measured from ARRIVAL on `performance.now()` — a
 * clock that advances, belongs to this machine, and is not patched by the shim.
 * Ordering uses a local push counter instead of either clock.
 *
 * WHY IT IS TESTED THIS WAY
 * -------------------------
 * The buffer's deadline is injected through `flushDelayedSnapshot(playerId,
 * rec, now)`, so the test can freeze the clock exactly as the shim froze it
 * and assert the buffer still drains — without waiting on wall time, and
 * without building the whole system (it reaches for `Engine` and creates real
 * `Entity` objects; `PlayerModelSystemRemotePrune.test.ts` documents why the
 * prune is re-derived instead). The methods under test are called for real
 * through the prototype, so a mutation of the comparison fails here.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { PlayerModelSystem } from '../../client/src/2-systems/gameplay/game/PlayerModelSystem'

const DELAY_MS = 50

/** A real server stamp from the recorded session — epoch milliseconds. */
const SERVER_STAMP = 1_791_288_033_056

interface BareRecord {
  prevPos: { x: number; y: number; z: number }
  prevRot: { x: number; y: number; z: number }
  targetPos: { x: number; y: number; z: number }
  targetRot: { x: number; y: number; z: number }
  alpha: number
  dead: boolean
  pendingSnapshots: Array<Record<string, unknown>>
  lastQueuedSnapshotSeq: number
  lastSeenSnapshotTimestamp: number
}

const SPAWN = { x: 0, y: 1, z: 0 }

/**
 * A system with only the state the flush touches.
 *
 * `Object.create(prototype)` rather than `new`: the constructor needs an
 * `Engine` global and an `EntityManager`, and neither the delay comparison nor
 * the queue is what they provide. `playerGroups` is deliberately EMPTY — the
 * no-group branch of `_queueTransformUpdate` writes `targetPos`/`alpha` from
 * the record alone, which is the observable outcome this test reads.
 */
function makeSystem(): {
  system: Record<string, any>
  rec: BareRecord
  queue: (position: { x: number; y: number; z: number }, stamp: number) => void
  flush: (now: number) => void
} {
  const system: Record<string, any> = Object.create(PlayerModelSystem.prototype)
  system.snapshotInterpolationDelayMs = DELAY_MS
  system.players = new Map<string, BareRecord>()
  system.playerGroups = new Map<string, unknown>()

  const rec: BareRecord = {
    prevPos: { ...SPAWN },
    prevRot: { x: 0, y: 0, z: 0 },
    targetPos: { ...SPAWN },
    targetRot: { x: 0, y: 0, z: 0 },
    alpha: 1,
    dead: false,
    pendingSnapshots: [],
    lastQueuedSnapshotSeq: 0,
    lastSeenSnapshotTimestamp: SERVER_STAMP,
  }
  system.players.set('player-b', rec)

  return {
    system,
    rec,
    queue: (position, stamp) =>
      system.queueDelayedTransformUpdate('player-b', position, { x: 0, y: 0, z: 0 }, false, stamp),
    flush: (now) => system.flushDelayedSnapshot('player-b', rec, now),
  }
}

describe('remote avatar interpolation buffer', () => {
  let harness: ReturnType<typeof makeSystem>

  beforeEach(() => {
    harness = makeSystem()
  })

  it('drains when the local clock is the one that has advanced', () => {
    // THE regression. Arrival is stamped on `performance.now()` inside the
    // system; the flush then ages that same domain. The server stamp is
    // irrelevant to the deadline, which is the whole point — on the old
    // comparison this assertion failed, because a 1.79e12 stamp can never be
    // `<=` a local monotonic timestamp.
    const before = performance.now()
    harness.queue({ x: 9, y: 1, z: 9 }, SERVER_STAMP)

    harness.flush(before + 5_000)

    expect(harness.rec.targetPos).toEqual({ x: 9, y: 1, z: 9 })
    // `alpha` is reset by `_queueTransformUpdate`, which only runs on a drain.
    expect(harness.rec.alpha).toBe(0)
    expect(harness.rec.pendingSnapshots).toHaveLength(0)
    expect(harness.rec.lastQueuedSnapshotSeq).toBeGreaterThan(0)
  })

  it('holds the snapshot until the interpolation delay has actually elapsed', () => {
    const before = performance.now()
    harness.queue({ x: 9, y: 1, z: 9 }, SERVER_STAMP)

    // 10 ms in: still inside the 50 ms window, so nothing may move yet.
    harness.flush(before + DELAY_MS - 40)

    expect(harness.rec.targetPos).toEqual(SPAWN)
    expect(harness.rec.alpha).toBe(1)
    expect(harness.rec.pendingSnapshots).toHaveLength(1)

    harness.flush(before + DELAY_MS + 5_000)
    expect(harness.rec.targetPos).toEqual({ x: 9, y: 1, z: 9 })
  })

  it('ignores a server stamp of zero instead of flushing early', () => {
    // The mirror-image failure, and the second way the old code was wrong: a
    // server whose own clock reads 0 makes `0 <= now - delay` true IMMEDIATELY,
    // so the delay never happens and the buffer is applied the instant it
    // arrives. Arrival-based timing does not read the stamp at all.
    const before = performance.now()
    harness.queue({ x: 9, y: 1, z: 9 }, 0)

    harness.flush(before + DELAY_MS - 40)
    expect(harness.rec.targetPos).toEqual(SPAWN)
    expect(harness.rec.pendingSnapshots).toHaveLength(1)

    harness.flush(before + DELAY_MS + 5_000)
    expect(harness.rec.targetPos).toEqual({ x: 9, y: 1, z: 9 })
  })

  it('applies the newest eligible snapshot and never an older one', () => {
    const before = performance.now()
    harness.queue({ x: 1, y: 1, z: 1 }, SERVER_STAMP)
    harness.queue({ x: 2, y: 1, z: 2 }, SERVER_STAMP + 20)
    harness.queue({ x: 3, y: 1, z: 3 }, SERVER_STAMP + 40)

    harness.flush(before + DELAY_MS + 5_000)

    // The whole eligible run is consumed and the LAST one is what is rendered —
    // that is what keeps a burst from replaying in order and lagging behind.
    expect(harness.rec.targetPos).toEqual({ x: 3, y: 1, z: 3 })
    expect(harness.rec.pendingSnapshots).toHaveLength(0)

    // The ordering guard is a local counter, so it must not advance past the
    // snapshot that was just applied, and a later flush with nothing new must
    // leave the transform alone.
    const queuedSeq = harness.rec.lastQueuedSnapshotSeq
    harness.flush(before + DELAY_MS + 10_000)
    expect(harness.rec.targetPos).toEqual({ x: 3, y: 1, z: 3 })
    expect(harness.rec.lastQueuedSnapshotSeq).toBe(queuedSeq)
  })

  it('still refuses to queue an older snapshot after a newer one', () => {
    const before = performance.now()
    harness.queue({ x: 5, y: 1, z: 5 }, SERVER_STAMP)
    harness.flush(before + DELAY_MS + 5_000)
    expect(harness.rec.targetPos).toEqual({ x: 5, y: 1, z: 5 })

    const appliedSeq = harness.rec.lastQueuedSnapshotSeq

    // Re-delivery of a snapshot that has already been applied: it must be
    // dropped, not written over the newer transform.
    const stale = harness.rec.pendingSnapshots
    stale.push({
      position: { x: 1, y: 1, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      dead: false,
      timestamp: SERVER_STAMP - 1_000,
      arrivedAtMs: performance.now() - 10_000,
      seq: appliedSeq - 1,
    })

    harness.flush(before + DELAY_MS + 20_000)

    expect(harness.rec.targetPos).toEqual({ x: 5, y: 1, z: 5 })
    expect(harness.rec.lastQueuedSnapshotSeq).toBe(appliedSeq)
  })

  it('caps the queue so a stalled flush cannot grow it without bound', () => {
    const before = performance.now()
    for (let i = 1; i <= 12; i += 1) {
      harness.queue({ x: i, y: 1, z: i }, SERVER_STAMP + i * 20)
    }

    expect(harness.rec.pendingSnapshots).toHaveLength(8)

    // The cap drops the OLDEST, so after the drain the newest wins.
    harness.flush(before + DELAY_MS + 5_000)
    expect(harness.rec.targetPos).toEqual({ x: 12, y: 1, z: 12 })
    expect(harness.rec.pendingSnapshots).toHaveLength(0)
  })
})
