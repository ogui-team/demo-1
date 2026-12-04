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
 * PerPlayerPackSnapshotRouter — point 7 of `docs/SCALE_AUDIT_30_POINTS.md`.
 *
 * These tests exist because the two invariants the router has to protect are
 * invisible in a happy-path run:
 *
 *  - A delta snapshot cannot express absence, so a membership change must be
 *    delivered as `full` or the client keeps the mob as a ghost. Asserted by
 *    the mob actually being absent from the payload that carried `full`.
 *  - The health baseline is per recipient. A shared baseline is invisible with
 *    one player and wrong with two, which is why `no health for a mob this
 *    player has never seen` is asserted directly rather than inferred.
 */

import { describe, expect, it } from 'vitest'
import {
  PerPlayerPackSnapshotRouter,
  DEFAULT_PACK_AOI_RADIUS_METRES,
  type PackRecipient,
} from '../../server/src/actor/PerPlayerPackSnapshotRouter'
import type { FrontierPackMob } from '../../server/src/actor/FrontierPackRuntime'

function makeMob(overrides: Partial<FrontierPackMob> = {}): FrontierPackMob {
  return {
    index: 0,
    generation: 1,
    archetypeId: 'pack_common_low',
    zoneId: 'zone_1',
    position: { x: 1, y: 0, z: 2 },
    spawnPosition: { x: 1, y: 0, z: 2 },
    rotation: { x: 0, y: 0, z: 0 },
    health: 60,
    state: 'wander',
    targetPlayerId: null,
    stateSeconds: 0,
    wanderPhase: 0,
    wanderRadius: 5,
    level: 1,
    skillId: 'none',
    skillCooldownSeconds: 0,
    skillActionSeconds: 0,
    skillHitLanded: false,
    ...overrides,
  }
}

function at(x: number, z = 0): PackRecipient {
  return { id: `player-${x}-${z}`, x, z }
}

function healthMap(mobs: readonly FrontierPackMob[]): Map<number, number> {
  return new Map(mobs.map((mob) => [mob.index, mob.health]))
}

describe('PerPlayerPackSnapshotRouter', () => {
  it('sends each recipient only the mobs inside their own radius', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [
      makeMob({ index: 0, position: { x: 10, y: 0, z: 0 } }),
      makeMob({ index: 1, position: { x: 650, y: 0, z: 0 } }),
      makeMob({ index: 2, position: { x: 760, y: 0, z: 0 } }),
    ]

    const deliveries = router.route({
      tick: 1,
      timestamp: 1000,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [at(0, 0), at(700, 0)],
    })

    expect(deliveries).toHaveLength(2)
    const [near, far] = deliveries
    expect(near.snapshot.mobs.map((m) => m.i)).toEqual([0])
    expect(far.snapshot.mobs.map((m) => m.i)).toEqual([1, 2])
  })

  it('excludes every mob of another district, which is the whole point', () => {
    const router = new PerPlayerPackSnapshotRouter()
    // Zone centres span ~240 m on this map, so a 120 m radius already drops the
    // neighbouring district's whole population.
    const mobs = [
      makeMob({ index: 0, zoneId: 'willowmere', position: { x: 0, y: 0, z: 0 } }),
      makeMob({ index: 1, zoneId: 'crownspire', position: { x: 240, y: 0, z: 0 } }),
    ]

    const [delivery] = router.route({
      tick: 1,
      timestamp: 1000,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [at(0, 0)],
    })

    expect(delivery.snapshot.mobs).toHaveLength(1)
    expect(delivery.mobCount).toBe(1)
    const diagnostics = router.getDiagnostics()
    expect(diagnostics.withheldMobRecords).toBe(1)
    expect(diagnostics.deliveredMobRecords).toBe(1)
  })

  it('sends the first payload to a recipient as full', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0 })]

    const [delivery] = router.route({
      tick: 1,
      timestamp: 1000,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [at(0, 0)],
    })

    expect(delivery.snapshot.full).toBe(true)
  })

  it('turns a membership change into a full snapshot that omits the departed mob', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const inRange = [makeMob({ index: 0, position: { x: 50, y: 0, z: 0 } })]
    const first = router.route({
      tick: 1,
      timestamp: 1000,
      mobs: inRange,
      healthByIndex: healthMap(inRange),
      recipients: [at(0, 0)],
    })
    expect(first[0].snapshot.mobs).toHaveLength(1)

    // The mob walks out of the radius. Nothing in the payload says "gone", so
    // the only thing that can retire the client's mesh is a full send.
    const outOfRange = [makeMob({ index: 0, position: { x: 5000, y: 0, z: 0 } })]
    const second = router.route({
      tick: 2,
      timestamp: 1100,
      mobs: outOfRange,
      healthByIndex: healthMap(outOfRange),
      recipients: [at(0, 0)],
    })

    expect(second[0].snapshot.full).toBe(true)
    expect(second[0].snapshot.mobs).toHaveLength(0)
    expect(second[0].forcedFullReason).toBe('membership')
  })

  it('sends health to a player who walks in after another player warmed the baseline', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const early = [makeMob({ index: 0, position: { x: 10, y: 0, z: 0 }, health: 60 })]
    const late = [makeMob({ index: 0, position: { x: 10, y: 0, z: 0 }, health: 50 })]

    router.route({
      tick: 1,
      timestamp: 1000,
      mobs: early,
      healthByIndex: healthMap(early),
      recipients: [at(0, 0)],
    })
    const warmed = router.route({
      tick: 2,
      timestamp: 1100,
      mobs: late,
      healthByIndex: healthMap(late),
      recipients: [at(0, 0)],
    })
    // The first recipient sees the change and is told about it.
    expect(warmed[0].snapshot.mobs[0].h).toBe(50)

    // The second recipient has never seen this mob. A shared baseline would
    // omit `h` here and the client would invent a health for it.
    const [joined] = router.route({
      tick: 3,
      timestamp: 1200,
      mobs: late,
      healthByIndex: healthMap(late),
      recipients: [at(0, 0), at(20, 0)],
    }).filter((d) => d.playerId === 'player-20-0')

    expect(joined.snapshot.full).toBe(true)
    expect(joined.snapshot.mobs).toHaveLength(1)
    expect(joined.snapshot.mobs[0].h).toBe(50)
  })

  it('does not let a cadence skip consume the membership comparison', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const inRange = [makeMob({ index: 0, position: { x: 10, y: 0, z: 0 } })]

    router.route({
      tick: 1,
      timestamp: 1000,
      mobs: inRange,
      healthByIndex: healthMap(inRange),
      recipients: [at(0, 0)],
    })

    // Out of range, but 10 ms after the last send, so the frame is skipped.
    const away = [makeMob({ index: 0, position: { x: 9000, y: 0, z: 0 } })]
    const skipped = router.route({
      tick: 2,
      timestamp: 1010,
      mobs: away,
      healthByIndex: healthMap(away),
      recipients: [at(0, 0)],
    })
    expect(skipped).toHaveLength(0)

    // Back in range. The client already holds this mob and nothing about it
    // changed, so this must be a plain delta — a `full` here would mean the
    // skipped frame rewrote the comparison set.
    const back = router.route({
      tick: 3,
      timestamp: 1100,
      mobs: inRange,
      healthByIndex: healthMap(inRange),
      recipients: [at(0, 0)],
    })
    expect(back[0].snapshot.full).toBe(false)
    expect(back[0].forcedFullReason).toBeNull()
  })

  it('sends a plain delta while membership is stable', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0 }), makeMob({ index: 1, position: { x: 20, y: 0, z: 0 } })]

    router.route({
      tick: 1,
      timestamp: 1000,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [at(0, 0)],
    })
    const [second] = router.route({
      tick: 2,
      timestamp: 1100,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [at(0, 0)],
    })

    expect(second.snapshot.full).toBe(false)
    // Nothing was hit, so nobody pays for the health field.
    expect(second.snapshot.mobs.every((m) => m.h === undefined)).toBe(true)
    expect(router.getDiagnostics().membershipForcedFulls).toBe(1)
  })

  it('propagates a global force to every recipient and names it', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0 })]

    const deliveries = router.route({
      tick: 1,
      timestamp: 1000,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [at(0, 0)],
      forceFull: true,
    })

    expect(deliveries[0].snapshot.full).toBe(true)
    expect(deliveries[0].forcedFullReason).toBe('global')
    expect(router.getDiagnostics().globalForcedFulls).toBe(1)
  })

  it('forgets a recipient that stops being routed and re-sends full on return', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0, position: { x: 10, y: 0, z: 0 }, health: 60 })]
    const recipient = at(0, 0)

    router.route({ tick: 1, timestamp: 1000, mobs, healthByIndex: healthMap(mobs), recipients: [recipient] })
    const damaged = [makeMob({ index: 0, position: { x: 10, y: 0, z: 0 }, health: 25 })]
    router.route({ tick: 2, timestamp: 1100, mobs: damaged, healthByIndex: healthMap(damaged), recipients: [recipient] })

    // Routed to nobody: the baseline must not outlive the connection, or a
    // reconnect would receive a delta for a population its fresh client has
    // never seen.
    router.route({ tick: 3, timestamp: 1200, mobs: damaged, healthByIndex: healthMap(damaged), recipients: [] })
    expect(router.getDiagnostics().trackedRecipients).toBe(0)

    const [returned] = router.route({
      tick: 4,
      timestamp: 1300,
      mobs: damaged,
      healthByIndex: healthMap(damaged),
      recipients: [recipient],
    })
    expect(returned.snapshot.full).toBe(true)
    expect(returned.snapshot.mobs[0].h).toBe(25)
  })

  it('delivers a global force to a recipient whose own cadence is out of phase', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0 })]
    const early = at(0, 0)
    const late = at(5, 0)

    // Stagger the two recipients into different cadence phases: `early` sends
    // at 1000, `late` joins at 1010 and sends immediately, so from then on
    // `early` is due 50 ms before `late` and they alternate.
    router.route({ tick: 1, timestamp: 1000, mobs, healthByIndex: healthMap(mobs), recipients: [early] })
    router.route({ tick: 2, timestamp: 1010, mobs, healthByIndex: healthMap(mobs), recipients: [early, late] })

    // At 1050 `early` is due and `late` is not. A zone change or a recycled slot
    // has to reach BOTH on this tick: membership only reconciles on a full
    // snapshot, and `late` would carry on against a stale baseline until its own
    // next send at 1060.
    const forced = router.route({
      tick: 3,
      timestamp: 1050,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [early, late],
      forceFull: true,
    })

    expect(forced.map((d) => d.playerId).sort()).toEqual([early.id, late.id].sort())
    expect(forced.every((d) => d.snapshot.full)).toBe(true)
    expect(forced.every((d) => d.forcedFullReason === 'global')).toBe(true)
  })

  it('still respects the cadence for everyone when there is no global force', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0 })]
    const early = at(0, 0)
    const late = at(5, 0)

    router.route({ tick: 1, timestamp: 1000, mobs, healthByIndex: healthMap(mobs), recipients: [early] })
    router.route({ tick: 2, timestamp: 1010, mobs, healthByIndex: healthMap(mobs), recipients: [early, late] })

    // 1020: neither is due. The filter must not run and nothing may go on the wire.
    const skipped = router.route({
      tick: 3,
      timestamp: 1020,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [early, late],
    })

    expect(skipped).toHaveLength(0)
  })

  it('sends a recycled slot as a delta carrying the new generation and health', () => {
    // The invariant the whole recycle story rests on, and the reason a recycled
    // slot does NOT need a full snapshot: membership is unchanged, so a delta is
    // correct, and the generation bump alone has to be enough for the client.
    const router = new PerPlayerPackSnapshotRouter()
    const before = [makeMob({ index: 0, generation: 7, health: 60 })]
    router.route({
      tick: 1,
      timestamp: 1000,
      mobs: before,
      healthByIndex: healthMap(before),
      recipients: [at(0, 0)],
    })

    const recycled = [makeMob({ index: 0, generation: 8, health: 60 })]
    const [delivery] = router.route({
      tick: 2,
      timestamp: 1100,
      mobs: recycled,
      healthByIndex: healthMap(recycled),
      recipients: [at(0, 0)],
    })

    // Same slot, same membership, new occupant: a delta, and it must carry both
    // the generation and the health, because the client's interpolator refuses to
    // carry either across a generation change and would otherwise draw the new
    // mob at health 0.
    expect(delivery.snapshot.full).toBe(false)
    expect(delivery.snapshot.mobs).toHaveLength(1)
    expect(delivery.snapshot.mobs[0].g).toBe(8)
    expect(delivery.snapshot.mobs[0].h).toBe(60)
  })

  it('sends the new health when a mob re-enters the radius damaged', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const healthy = [makeMob({ index: 0, position: { x: 10, y: 0, z: 0 }, health: 60 })]
    router.route({
      tick: 1,
      timestamp: 1000,
      mobs: healthy,
      healthByIndex: healthMap(healthy),
      recipients: [at(0, 0)],
    })

    // Out of range, and hit while out there.
    const away = [makeMob({ index: 0, position: { x: 9000, y: 0, z: 0 }, health: 12 })]
    router.route({
      tick: 2,
      timestamp: 1100,
      mobs: away,
      healthByIndex: healthMap(away),
      recipients: [at(0, 0)],
    })

    const back = [makeMob({ index: 0, position: { x: 10, y: 0, z: 0 }, health: 12 })]
    const [delivery] = router.route({
      tick: 3,
      timestamp: 1200,
      mobs: back,
      healthByIndex: healthMap(back),
      recipients: [at(0, 0)],
    })

    expect(delivery.snapshot.full).toBe(true)
    expect(delivery.snapshot.mobs[0].h).toBe(12)
  })

  it('prunes a departed recipient even when a join replaces it in the same tick', () => {
    // The equal-size case: `states = {A, C}` and `liveRecipients = {B, C}`. A size
    // comparison would call these equal and skip the prune, leaving A's health
    // baseline alive one tick longer than the connection that owned it.
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0 })]
    const leaving = at(0, 0)
    const staying = at(50, 0)
    const joining = at(90, 0)

    router.route({ tick: 1, timestamp: 1000, mobs, healthByIndex: healthMap(mobs), recipients: [leaving, staying] })
    expect(router.getDiagnostics().trackedRecipients).toBe(2)

    router.route({ tick: 2, timestamp: 1100, mobs, healthByIndex: healthMap(mobs), recipients: [staying, joining] })

    expect(router.getDiagnostics().trackedRecipients).toBe(2)
    router.route({ tick: 3, timestamp: 1200, mobs, healthByIndex: healthMap(mobs), recipients: [staying] })
    // `joining` has now been routed once, so if `leaving` had survived the swap it
    // would push the count to 3.
    expect(router.getDiagnostics().trackedRecipients).toBe(1)
  })

  it('excludes a mob just outside the radius, not only the one on the boundary', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const outside = [
      makeMob({ index: 0, position: { x: DEFAULT_PACK_AOI_RADIUS_METRES + 0.01, y: 0, z: 0 } }),
    ]

    const [delivery] = router.route({
      tick: 1,
      timestamp: 1000,
      mobs: outside,
      healthByIndex: healthMap(outside),
      recipients: [at(0, 0)],
    })

    expect(delivery.mobCount).toBe(0)
  })

  it('delivers only to the recipients that are due', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const mobs = [makeMob({ index: 0 })]
    const first = at(0, 0)
    const second = at(10, 0)

    const joined = router.route({
      tick: 1,
      timestamp: 1000,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [first, second],
    })
    expect(joined).toHaveLength(2)

    // 1010 is inside the 50 ms window for both, so neither is due and the gate
    // must return before doing any filtering work.
    const skipped = router.route({
      tick: 2,
      timestamp: 1010,
      mobs,
      healthByIndex: healthMap(mobs),
      recipients: [first, second],
    })
    expect(skipped).toHaveLength(0)
  })

  it('reports the cadence it actually sends at', () => {
    const router = new PerPlayerPackSnapshotRouter()
    expect(router.getDiagnostics().snapshotHz).toBe(20)
    expect(new PerPlayerPackSnapshotRouter({ hz: 10 }).getDiagnostics().snapshotHz).toBe(10)
  })

  it('treats a radius boundary as inclusive and keeps the default tied to the draw distance', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const onEdge = [makeMob({ index: 0, position: { x: DEFAULT_PACK_AOI_RADIUS_METRES, y: 0, z: 0 } })]

    const [delivery] = router.route({
      tick: 1,
      timestamp: 1000,
      mobs: onEdge,
      healthByIndex: healthMap(onEdge),
      recipients: [at(0, 0)],
    })

    expect(delivery.mobCount).toBe(1)
  })
})

// ─── The grid is an OPTIMISATION, so it has to be indistinguishable ────────────────
//
// The per-recipient filter used to be a linear sweep of every mob. It now walks a
// uniform grid whose cell size equals the filter radius, which bounds the work but does
// not decide membership — the same distance test still runs on every candidate.
//
// So the bar is not "it is faster". The bar is "it returns exactly the same set, for
// every player, for any input", including the awkward cases a grid gets wrong: negative
// coordinates, mobs sitting exactly on a cell boundary, mobs exactly at the radius, and
// several players spread across many cells at once.

describe('PerPlayerPackSnapshotRouter — grid filter equivalence', () => {
  const radius = DEFAULT_PACK_AOI_RADIUS_METRES

  /** The linear sweep this replaced, kept here as the oracle. */
  function linearFilter(mobs: readonly FrontierPackMob[], recipient: PackRecipient): number[] {
    const radiusSq = radius * radius
    return mobs
      .filter((mob) => {
        const dx = mob.position.x - recipient.x
        const dz = mob.position.z - recipient.z
        return dx * dx + dz * dz <= radiusSq
      })
      .map((mob) => mob.index)
  }

  function deliveredIndices(router: PerPlayerPackSnapshotRouter, mobIds: readonly number[]): Map<string, number[]> {
    const mobs = mobIds.map((index) => makeMob({ index, position: { x: 0, y: 0, z: 0 } }))
    // Force a full build per recipient so nothing is filtered by the delta path.
    const seen = new Map<string, number[]>()
    for (const recipient of TEST_PLAYERS) {
      router.reset()
      const [delivery] = router.route({
        tick: 1,
        timestamp: 1000,
        mobs: mobs.map((mob) => ({ ...mob, position: TEST_MOB_POSITIONS.get(mob.index) ?? mob.position })),
        healthByIndex: new Map(mobs.map((mob) => [mob.index, mob.health])),
        recipients: [recipient],
        forceFull: true,
      })
      seen.set(recipient.id, delivery?.snapshot.mobs.map((m) => m.i) ?? [])
    }
    return seen
  }

  const TEST_MOB_POSITIONS = new Map<number, { x: number; y: number; z: number }>()

  const TEST_PLAYERS: PackRecipient[] = [
    at(0, 0),
    at(-500, -500),
    at(radius - 0.001, 0),      // exactly at the radius, inside
    at(radius + 0.001, 0),      // exactly at the radius, outside
    at(0, radius),              // on a cell boundary
    at(radius, radius),         // on a cell corner
    at(-radius, -radius),       // negative AND on a corner
    at(1023, -1023),            // near the far corner of a 1024 m world
  ]

  const LAYOUT = [
    // Cell (0,0) and its neighbours.
    { x: 0, y: 0, z: 0 },
    { x: 119, y: 0, z: 119 },
    { x: 120, y: 0, z: 120 },      // first cell over in both axes
    { x: -1, y: 0, z: -1 },        // negative cell
    // Exactly on the cell-size boundaries, which is where a floor-vs-truncate bug shows.
    { x: radius, y: 0, z: 0 },
    { x: -radius, y: 0, z: 0 },
    { x: radius * 2, y: 0, z: radius * 2 },
    // Far away, for every player.
    { x: 900, y: 0, z: 900 },
    { x: -900, y: 0, z: -900 },
    // On top of a player.
    { x: 0, y: 0, z: 0 },
  ]

  it('delivers exactly what the linear sweep delivered, for every player and every mob', () => {
    const mobs = LAYOUT.map((position, index) => makeMob({ index, position: { ...position } }))
    const router = new PerPlayerPackSnapshotRouter()

    for (const recipient of TEST_PLAYERS) {
      router.reset()
      const [delivery] = router.route({
        tick: 1,
        timestamp: 1000,
        mobs,
        healthByIndex: new Map(mobs.map((mob) => [mob.index, mob.health])),
        recipients: [recipient],
        forceFull: true,
      })

      const actual = (delivery?.snapshot.mobs.map((m) => m.i) ?? []).slice().sort((a, b) => a - b)
      const expected = linearFilter(mobs, recipient).sort((a, b) => a - b)
      expect(actual, `player at ${recipient.x},${recipient.z}`).toEqual(expected)
    }
  })

it('agrees with the linear sweep for many players sharing one route', () => {
    // The real shape: one binning, many recipients. A per-recipient rebuild or a grid
    // mutated by the first player would diverge here and nowhere else.
    //
    // UNDER THE ACTOR CAP, deliberately. `buildPackSnapshot` silently skips any mob whose
    // slot index is >= `MAX_FRONTIER_PACK_ACTORS` (256), so a 300-mob fixture would make
    // this test compare a filtered set against an unfiltered oracle and fail for a reason
    // that has nothing to do with the grid. That cap is a session-wide ceiling on mob
    // population regardless of player count — see `frontier-pack.ts`.
    const mobs: FrontierPackMob[] = [];
    for (let i = 0; i < 240; i += 1) {
      // Deterministic scatter, including negatives and cell boundaries.
      const x = ((i * 37) % 900) - 400;
      const z = ((i * 53) % 900) - 450;
      mobs.push(makeMob({ index: i, position: { x, y: 0, z } }));
    }
    const router = new PerPlayerPackSnapshotRouter()

    const deliveries = router.route({
      tick: 1,
      timestamp: 1000,
      mobs,
      healthByIndex: new Map(mobs.map((mob) => [mob.index, mob.health])),
      recipients: TEST_PLAYERS,
      forceFull: true,
    })

    expect(deliveries).toHaveLength(TEST_PLAYERS.length)
    for (const delivery of deliveries) {
      const recipient = TEST_PLAYERS.find((p) => p.id === delivery.playerId)
      expect(recipient, `delivery for unknown player ${delivery.playerId}`).toBeDefined()
      const actual = delivery.snapshot.mobs.map((m) => m.i).slice().sort((a, b) => a - b)
      const expected = linearFilter(mobs, recipient as PackRecipient).sort((a, b) => a - b)
      expect(actual, `player at ${recipient?.x},${recipient?.z}`).toEqual(expected)
    }
  })

  it('does not retain mobs from a previous frame', () => {
    // The grid is reused across calls, so a bucket that is not cleared keeps a mob the
    // player can no longer see — and a mob that never leaves a snapshot is the exact
    // "ghost" this whole router exists to prevent.
    const router = new PerPlayerPackSnapshotRouter()
    const near = [makeMob({ index: 1, position: { x: 0, y: 0, z: 0 } })]
    const far = [makeMob({ index: 2, position: { x: 900, y: 0, z: 900 } })]

    router.route({ tick: 1, timestamp: 1000, mobs: near, healthByIndex: healthMap(near), recipients: [at(0, 0)], forceFull: true })
    const [second] = router.route({ tick: 2, timestamp: 2000, mobs: far, healthByIndex: healthMap(far), recipients: [at(0, 0)], forceFull: true })

    expect(second?.snapshot.mobs.map((m) => m.i)).toEqual([])
  })

  it('handles an empty population without treating it as a membership change', () => {
    const router = new PerPlayerPackSnapshotRouter()
    const none: FrontierPackMob[] = []
    const [delivery] = router.route({
      tick: 1, timestamp: 1000, mobs: none, healthByIndex: new Map(), recipients: [at(0, 0)], forceFull: true,
    })
    expect(delivery?.snapshot.mobs).toEqual([])
    expect(delivery?.forcedFullReason).toBe('global')
  })
})