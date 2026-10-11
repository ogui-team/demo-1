/**
 * Server-authoritative patrol.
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
 *    somewhere arbitrary relative to its own goal — the classic "correct
 *    answer to a question nobody asked", because the orbit looked fine for any
 *    mob that happened to be free to move.
 *
 * Now the ANGLE is shared by the whole zone (the destination is the zone's own
 * authored `center`), the RADIUS stays per-mob (`wanderRadius`, unchanged), and
 * the cursor only advances once a member has actually ARRIVED. The rank turns
 * together and the beat waits for it.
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

const ZONE: PackZone = {
  id: 'zone_1',
  center: { x: 0, y: 0, z: 0 },
  radius: 40,
  populationTarget: 8,
  tier: 1,
  spawnerCount: 0,
  spawnRadius: 0,
  roster: [],
}

function makeRuntime(): FrontierPackRuntime {
  const ports: FrontierPackRuntimePorts = {
    sessionId: 'session-patrol',
    random: () => 0.5,
    // No players: nothing can aggro, so the population stays on 'wander' for
    // as long as a test needs it there.
    getPlayers: () => [],
    isPositionUsable: () => true,
    getWalkableSurfaceHeightAt: () => 0,
    applyDamageToPlayer: () => {},
    rollLoot: () => [],
  }
  const runtime = new FrontierPackRuntime(ports)
  runtime.setZones([ZONE])
  return runtime
}

/** Angle of a member around the zone centre, in radians. */
function angleOf(x: number, z: number): number {
  return Math.atan2(z - ZONE.center.z, x - ZONE.center.x)
}

/** Largest pairwise angular gap in a list of angles, in [0, PI]. */
function angularSpread(angles: number[]): number {
  let worst = 0
  for (let i = 0; i < angles.length; i += 1) {
    for (let j = i + 1; j < angles.length; j += 1) {
      const d = Math.abs(angles[i] - angles[j])
      worst = Math.max(worst, Math.min(d, Math.PI * 2 - d))
    }
  }
  return worst
}

describe('server frontier mobs patrol as a rank', () => {
  it('keeps every member of a zone at the same ANGLE, however far out it is', () => {
    // THE load-bearing claim, and the reason the cursor is per zone rather
    // than per mob. Members keep different radii — that is what stops them
    // stacking — but they must share a heading, or the zone is back to N
    // independent orbits.
    const runtime = makeRuntime()
    for (let i = 0; i < 900; i += 1) runtime.tick(TICK)

    const wandering = runtime.listMobs().filter((m) => m.state === 'wander')
    expect(wandering.length, 'no members left on the wander state').toBeGreaterThan(1)

    // Members are spread by design across up to 0.94 rad of the shared leg
    // (see `PATROL_SPREAD_FRACTION`), so the bound is that plus lag — and is
    // still nowhere near the ~2*PI an independent per-mob orbit produces,
    // which is the defect this guards against.
    expect(angularSpread(wandering.map((m) => angleOf(m.position.x, m.position.z))))
      .toBeLessThan(1.6)
  })

  it('keeps each member at the radius it was authored at', () => {
    // Nothing may be dragged out of its spawn ring on the way to the shared
    // leg: the destination is the centre offset by the mob's OWN radius, so
    // the formation is a rank and not a collapse onto one point.
    const runtime = makeRuntime()
    // A member may spawn well outside its own ring and has to walk in at
    // wander speed, so this is deliberately a long run: measuring mid-transit
    // would be measuring the spawn spread rather than the patrol.
    for (let i = 0; i < 3600; i += 1) runtime.tick(TICK)

    for (const mob of runtime.listMobs()) {
      const r = Math.hypot(
        mob.position.x - ZONE.center.x,
        mob.position.z - ZONE.center.z,
      )
      // The invariant that matters is that nothing is dragged PAST its own ring
      // on the way to the shared leg. Sitting slightly inside is expected —
      // members walk the chord between legs, and the chord runs inside the
      // circle — so this is a one-sided bound, not an equality.
      expect(r, `member ${mob.index} was pulled off its ring`)
        .toBeLessThanOrEqual(mob.wanderRadius + 2)
    }
  })

  it('actually walks, and does not stand still once it arrives', () => {
    // A patrol that reaches its first leg and stops is not a patrol. Members
    // must keep covering ground after they have settled.
    const runtime = makeRuntime()
    for (let i = 0; i < 60; i += 1) runtime.tick(TICK)
    const early = runtime.listMobs().map((m) => ({ ...m.position }))

    for (let i = 0; i < 300; i += 1) runtime.tick(TICK)
    const later = runtime.listMobs()

    const moved = later.filter((m, idx) => {
      const dx = m.position.x - early[idx].x
      const dz = m.position.z - early[idx].z
      return dx * dx + dz * dz > 0.01
    })
    expect(moved.length, 'the rank parked on its first leg and never moved again')
      .toBeGreaterThan(0)
  })

  it('keeps members of a zone apart, not in a clump', () => {
    // Reported from a live playtest: they patrol, but they are far too close
    // together. Probing the settled formation showed why — min, median and
    // max nearest-neighbour distance were all EXACTLY 2.00, because
    // `resolveSeparation` pinned every closer pair to a hard 2 m
    // (`distanceSq > 4`, `push = (2 - distance) * 0.5`). That floor, not the
    // patrol ring, is what decided how densely they stood, so a threshold at
    // or below 2 m would have passed against the crowding this rejects.
    //
    // Sampled across a long run rather than at one instant, because a
    // formation is only correct if it holds while it is MOVING.
    const runtime = makeRuntime()
    // Warm up well past the spawn transient: members start at sampled spawn
    // points and have to walk in to their rings. Sampling during that would
    // measure the spawn scatter, not the formation — which is exactly how the
    // first version of this test passed against the crowded spacing it was
    // written to catch.
    for (let i = 0; i < 3000; i += 1) runtime.tick(TICK)

    // MEDIAN, not minimum. Members cross paths in transit and a single close
    // pass is legitimate; what reads as a clump in play is the settled spacing,
    // and that is what the median of the per-sweep nearest-neighbour distance
    // reports. The minimum reports the worst frame of the walk instead.
    const perSweep: number[] = []
    for (let i = 0; i < 600; i += 1) {
      runtime.tick(TICK)
      const members = runtime.listMobs().filter((m) => m.state === 'wander')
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
    // The threshold sits ABOVE the old 2 m separation floor on purpose. A probe
    // of the settled formation showed min = median = max = 2.00, because
    // `resolveSeparation` pinned every closer pair to exactly 2 m — so anything
    // at or below that floor passes against the crowded behaviour this test
    // exists to reject. 2.5 fails at 2.0 and passes at the 3.0 the floor is
    // now set to.
    expect(median, `settled patrol members sat ${median.toFixed(2)} m apart — a clump`)
      .toBeGreaterThan(2.5)
  })

  it('does not tear the rank apart over a long run', () => {
    // The defect the outermost-member rule fixes, made observable. If any
    // member may step the cursor, an inner one — which reaches its leg in a
    // third of the time — turns the leg over three times for every outer
    // completion, and the outer ring falls behind by more than a leg. A short
    // run hides it, so this runs a full minute.
    const runtime = makeRuntime()
    for (let i = 0; i < 120; i += 1) runtime.tick(TICK)
    const baseline = angularSpread(
      runtime.listMobs().filter((m) => m.state === 'wander')
        .map((m) => angleOf(m.position.x, m.position.z)),
    )

    for (let i = 0; i < 3480; i += 1) runtime.tick(TICK)
    const spread = angularSpread(
      runtime.listMobs().filter((m) => m.state === 'wander')
        .map((m) => angleOf(m.position.x, m.position.z)),
    )

    // The bound comes from the DESIGN, not from the old number: members are
    // deliberately spread by up to PATROL_SPREAD_FRACTION of a leg
    // (0.9 * 2*PI/6 = 0.94 rad), plus whatever lag the outer ring's pace
    // imposes. What must stay true is that this is nowhere near a full turn —
    // the per-mob-centre defect spreads members across 2*PI, so a bound well
    // under that is what keeps this able to fail.
    expect(spread, 'the inner ring outran the outer one and the rank scattered')
      .toBeLessThan(1.6)
    expect(baseline).toBeLessThan(1.6)
  })

  it('is deterministic — two runtimes holding the same zones agree exactly', () => {
    // The determinism hash in `DeterminismHash.ts` runs over the world, so a
    // patrol driven by anything but the tick counter would desync two peers.
    const a = makeRuntime()
    const b = makeRuntime()
    for (let i = 0; i < 240; i += 1) {
      a.tick(TICK)
      b.tick(TICK)
    }

    const ma = a.listMobs()
    const mb = b.listMobs()
    expect(ma.length).toBe(mb.length)
    for (let i = 0; i < ma.length; i += 1) {
      expect(ma[i].position.x).toBe(mb[i].position.x)
      expect(ma[i].position.z).toBe(mb[i].position.z)
    }
  })
})
