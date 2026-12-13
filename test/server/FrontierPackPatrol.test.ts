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
 * Server-authoritative HERD movement.
 *
 * THE CHANGE
 * ----------
 * A wandering member used to advance its own `wanderPhase` by `dt * 0.35`.
 * That is a CLOCK, not a destination, and it was wrong in two independent
 * ways that a single-mob test could not see:
 *
 * 1. Every member was on ITS OWN circle, centred on ITS OWN spawn position,
 *    with its own radius and its own phase. A zone therefore held N members
 *    spinning N independent orbits, and from the player's side that reads as a
 *    room full of props, not as a patrol.
 * 2. The phase ran while `isPositionUsable` held a mob on a collider, so a
 *    blocked member's phase and its position drifted apart and it ended up
 *    somewhere arbitrary relative to its own goal.
 *
 * The first fix kept what was right about it — the destination is SHARED and
 * it may only advance once the group has ARRIVED — but kept a fixed radius and
 * an ordered circuit of legs, and that is a circle BY CONSTRUCTION. A
 * playtest reported it exactly: "warum sollen die überhaupt im Kreis laufen?"
 * The circle was never a decision, so it is not defended here.
 *
 * The destination is now one random point drawn inside the zone, the radius
 * varies with the draw, and the group holds that point until everyone is in
 * place. It grazes; it does not orbit.
 *
 * These tests drive the real runtime against plain-number ports, which is the
 * reason the runtime was written as a port at all.
 */

import { describe, expect, it } from 'vitest'
import {
  FrontierPackRuntime,
  type FrontierPackRuntimePorts,
  type PackZone,
} from '../../server/src/actor/FrontierPackRuntime'

const TICK = 1 / 60
const ZONE_RADIUS = 40

const ZONE: PackZone = {
  id: 'zone_1',
  center: { x: 0, y: 0, z: 0 },
  radius: ZONE_RADIUS,
  populationTarget: 8,
  tier: 1,
  spawnerCount: 0,
  spawnRadius: 0,
  roster: [],
}

/**
 * A seeded LCG, not a constant.
 *
 * The obvious fixture `random: () => 0.5` makes every draw identical, so the
 * herd would redraw the SAME point forever and stand still — and a suite
 * written against it would pass while the mobs did nothing at all.
 */
function makeRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

// CM-1 interest witness: 100 m east of the zone centre. Inside the 150 m AI
// interest radius (so the zone is awake and spawns), but far beyond every
// archetype's detection range (the herd roams an annulus at most ~32 m from
// the centre, so the closest a member ever gets is ~68 m) — nothing can
// aggro, and the population stays on 'wander' for as long as a test needs it
// there. Before the interest gate this fixture ran with zero players; with
// the gate, zero players means a permanently dormant zone.
const WITNESS = { id: 'witness', position: { x: 100, y: 0, z: 0 }, dead: false }

function makeRuntime(random: () => number = makeRandom(12345)): FrontierPackRuntime {
  const ports: FrontierPackRuntimePorts = {
    sessionId: 'session-patrol',
    random,
    getPlayers: () => [WITNESS],
    isPositionUsable: () => true,
    getWalkableSurfaceHeightAt: () => 0,
    applyDamageToPlayer: () => {},
    rollLoot: () => [],
  }
  const runtime = new FrontierPackRuntime(ports)
  runtime.setZones([ZONE])
  return runtime
}

/** A member's own place in the herd, derived the same way the runtime derives it. */
function placeOf(
  point: { x: number; z: number },
  mob: { wanderPhase: number; wanderRadius: number },
): { x: number; z: number } {
  return {
    x: point.x + Math.cos(mob.wanderPhase) * mob.wanderRadius,
    z: point.z + Math.sin(mob.wanderPhase) * mob.wanderRadius,
  }
}

function wanderers(runtime: FrontierPackRuntime) {
  return runtime.listMobs().filter((m) => m.state === 'wander')
}

describe('server frontier mobs herd as a group', () => {
  it('sends the whole zone to ONE shared point', () => {
    // The defect this replaces was N members each walking its OWN destination.
    // If the point were per-mob the members would scatter, so this is the
    // property every other test in this file depends on.
    const runtime = makeRuntime()
    for (let i = 0; i < 2400; i += 1) runtime.tick(TICK)

    const point = runtime.getHerdPoint(ZONE.id)
    expect(point, 'the zone never got a herd point').toBeDefined()

    // Every member places itself at its OWN authored distance FROM that one
    // point — a rosette around it, not a stack on it and not a scatter.
    //
    // Counted as a 75% majority rather than unanimity, because the herd leaves
    // once it is mostly assembled and a straggler is still walking in. Against
    // a PER-MOB destination this still collapses: no member would sit at its
    // authored distance from the one point the zone names.
    const slack = 3.0 // arrival radius is 2.5; a member may still be settling
    const members = wanderers(runtime)
    expect(members.length, 'the zone spawned nobody').toBeGreaterThan(0)
    let home = 0
    for (const mob of members) {
      const place = placeOf(point!, mob)
      const off = Math.hypot(place.x - mob.position.x, place.z - mob.position.z)
      if (off < slack) home += 1
    }
    expect(home / members.length, `${home} of ${members.length} sat at their place`)
      .toBeGreaterThan(0.75)
  })

  it('keeps the herd point inside the zone, away from the centre and the edge', () => {
    // An annulus, not the full disc: the centre collapses the group onto one
    // coordinate, the boundary presses them into the leash.
    const runtime = makeRuntime()
    const inner = 0.35 * ZONE_RADIUS
    const outer = 0.8 * ZONE_RADIUS
    const seen: number[] = []
    for (let i = 0; i < 6000; i += 1) {
      runtime.tick(TICK)
      const p = runtime.getHerdPoint(ZONE.id)!
      seen.push(Math.hypot(p.x - ZONE.center.x, p.z - ZONE.center.z))
    }
    expect(Math.min(...seen), 'a herd point sat inside the inner bound').toBeGreaterThanOrEqual(inner)
    expect(Math.max(...seen), 'a herd point sat outside the outer bound').toBeLessThanOrEqual(outer)
  })

  it('ROAMS — it does not walk a circle', () => {
    // The playtest report this suite exists to answer: "warum sollen die
    // überhaupt im Kreis laufen?" A circuit keeps a constant radius from the
    // zone centre, so the distance would be flat for the whole run. What makes
    // a roam is that the distance VARIES and the point keeps moving.
    const runtime = makeRuntime()
    runtime.tick(TICK) // the point is created lazily, so it exists only after one
    let previous = runtime.getHerdPoint(ZONE.id)!
    const distances: number[] = []
    let pathLength = 0
    for (let i = 0; i < 6000; i += 1) {
      runtime.tick(TICK)
      const p = runtime.getHerdPoint(ZONE.id)!
      pathLength += Math.hypot(p.x - previous.x, p.z - previous.z)
      previous = p
      distances.push(Math.hypot(p.x - ZONE.center.x, p.z - ZONE.center.z))
    }

    const spread = Math.max(...distances) - Math.min(...distances)
    // The annulus is 18 m wide, so a real roam covers a good part of it. The
    // circuit this replaces covers NONE of it — its spread is exactly 0.
    expect(spread, `herd point varied only ${spread.toFixed(2)} m in radius — a circle`)
      .toBeGreaterThan(6)
    // Secondary guard that the herd MOVES AT ALL. Deliberately loose: at the
    // authored wander speed of ~1.1 m/s a 100 s window covers only a handful
    // of 6-14 m steps, so a tight bound would fail against correct behaviour.
    // What it must still reject is a herd that never sets off, whose total is
    // exactly 0.
    expect(pathLength, 'the herd point never moved').toBeGreaterThan(15)
  })

  it('holds one point until most of the herd is home, then moves', () => {
    // Moving the goal out from under the group is the failure a per-member
    // arrival check produces: the first member of a tick counts itself as
    // arrived and drags the goal away from the other seven.
    //
    // The claim is a MAJORITY at the moment of the move, not unanimity. A
    // probe of the real runtime showed what unanimity costs: at t=50s every
    // member sat at its arrival radius except one still 10.2 m out, so the
    // herd never counted as assembled and only moved on the 25 s leg timeout
    // — two moves in fifty seconds, which is standing still. A herd moves when
    // it is mostly gathered and the stragglers catch up.
    const runtime = makeRuntime()
    // Warm up past the spawn transient: a member still walking in for the
    // first time is legitimately nowhere near its place.
    for (let i = 0; i < 3000; i += 1) runtime.tick(TICK)
    let previous = runtime.getHerdPoint(ZONE.id)!
    const gaps: number[] = [] // seconds between consecutive moves
    let lastMove = 0
    let worstMajority = 1
    for (let i = 0; i < 3000; i += 1) {
      runtime.tick(TICK)
      const p = runtime.getHerdPoint(ZONE.id)!
      if (p.x !== previous.x || p.z !== previous.z) {
        gaps.push((i - lastMove) * TICK)
        lastMove = i
        const members = wanderers(runtime)
        let home = 0
        for (const mob of members) {
          const place = placeOf(previous, mob)
          if (Math.hypot(place.x - mob.position.x, place.z - mob.position.z) < 3.5) home += 1
        }
        worstMajority = Math.min(worstMajority, home / Math.max(members.length, 1))
      }
      previous = p
    }

    // The cadence, not the count — the count depends on where the sampling
    // window happens to fall. Arrival-driven legs measure 4-10 s; a herd that
    // ONLY ever moved on the leg timeout would measure 40 s gaps. Asserting
    // that every gap is well under the timeout is what proves the advance is
    // arrival-driven, and it is a claim the timeout alone can never satisfy.
    expect(gaps.length, 'the herd never moved on during the sample').toBeGreaterThan(1)
    expect(Math.max(...gaps), 'the herd waited for its leg timeout between moves')
      .toBeLessThan(30)
    expect(worstMajority, 'the goal moved while most of the herd was still walking to it')
      .toBeGreaterThan(0.5)
  })

  it('keeps the herd together — nobody is left behind', () => {
    // A per-mob destination, or a beat taken from the fastest member, both show
    // up here as a zone that stretches until it stops reading as one group.
    const runtime = makeRuntime()
    // Warm up first: members spawn anywhere in the zone and have to walk in,
    // so sampling from tick one measures the spawn scatter, not the herd.
    for (let i = 0; i < 3000; i += 1) runtime.tick(TICK)
    let worstPair = 0
    for (let i = 0; i < 3000; i += 1) {
      runtime.tick(TICK)
      const members = wanderers(runtime)
      for (let a = 0; a < members.length; a += 1) {
        for (let b = a + 1; b < members.length; b += 1) {
          const dx = members[a].position.x - members[b].position.x
          const dz = members[a].position.z - members[b].position.z
          worstPair = Math.max(worstPair, Math.hypot(dx, dz))
        }
      }
    }

    // PAIRWISE, and deliberately not distance-from-place: the point jumps when
    // the herd moves on, so every member is suddenly a whole leg away from its
    // place and that metric measures the redraw rather than the formation.
    // What a player sees is whether the group is still one group, which is the
    // widest gap between two of its members. The place ring spans about 18 m
    // across, so 30 m would mean half of them are somewhere else.
    expect(worstPair, `two members ended ${worstPair.toFixed(1)} m apart`).toBeLessThan(30)
  })

  it('keeps members of a zone apart, not in a clump', () => {
    // Reported from a live playtest: they move together, but they are far too
    // close. Probing the settled formation showed why — min, median and max
    // nearest-neighbour distance were all EXACTLY 2.00, because
    // `resolveSeparation` pinned every closer pair to a hard 2 m
    // (`distanceSq > 4`, `push = (2 - distance) * 0.5`). That floor, not the
    // patrol, decided how densely they stood, so a threshold at or below 2 m
    // would have passed against the crowding this rejects.
    const runtime = makeRuntime()
    for (let i = 0; i < 3000; i += 1) runtime.tick(TICK)

    // MEDIAN, not minimum. Members cross paths in transit and a single close
    // pass is legitimate; what reads as a clump in play is the settled spacing.
    const perSweep: number[] = []
    for (let i = 0; i < 600; i += 1) {
      runtime.tick(TICK)
      const members = wanderers(runtime)
      let nearest = Number.POSITIVE_INFINITY
      for (let a = 0; a < members.length; a += 1) {
        for (let b = a + 1; b < members.length; b += 1) {
          const dx = members[a].position.x - members[b].position.x
          const dz = members[a].position.z - members[b].position.z
          nearest = Math.min(nearest, Math.hypot(dx, dz))
        }
      }
      if (Number.isFinite(nearest)) perSweep.push(nearest)
    }
    expect(perSweep.length, 'no two members were ever sampled together').toBeGreaterThan(0)

    const sorted = [...perSweep].sort((x, y) => x - y)
    const median = sorted[Math.floor(sorted.length / 2)]
    // The threshold sits ABOVE the old 2 m separation floor on purpose: at or
    // below it the test passes against the crowded behaviour it rejects.
    expect(median, `settled herd members sat ${median.toFixed(2)} m apart — a clump`)
      .toBeGreaterThan(2.5)
  })

  it('draws no destination at all when nobody is wandering', () => {
    // The point is created lazily, on the first member that needs one, so an
    // empty zone must still have none after a long run. If `advanceHerds` ever
    // drew for a zone with no members it would drain the shared seeded stream
    // and shift every later draw for the whole session.
    const empty: PackZone = { ...ZONE, id: 'zone_empty', populationTarget: 0 }
    const runtime = makeRuntime()
    runtime.setZones([empty])

    for (let i = 0; i < 600; i += 1) runtime.tick(TICK)
    expect(runtime.getMobCount(), 'the empty zone spawned something').toBe(0)
    expect(runtime.getHerdPoint(empty.id), 'an empty zone drew a destination')
      .toBeUndefined()
  })
})
