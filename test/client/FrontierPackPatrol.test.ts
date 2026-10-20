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
 * Pack mobs PATROL. They walk a deliberate circuit around their pack anchor
 * while they are PASSIVE_WANDER, instead of standing for 4-8 s and then
 * shuffling to a hashed target inside a 2 m disc.
 *
 * WHY THIS IS A SEPARATE FEATURE FROM THE LEASH
 * ---------------------------------------------
 * `FRONTIER_PACK.idleStepSeconds`' own docblock ends on the gap this fills:
 *
 *     "so a step now finishes inside its own window ... AND covers real ground.
 *      That is a step, though — a mob still random-walks rather than patrolling,
 *      which is a separate decision from the leash it is bounded by."
 *
 * No leash value fixes a random walk, because the leash was never the binding
 * constraint. A mob that random-walks inside a leash never LEAVES the disc it
 * spawns in, so from the player's side the frontier reads as a static minefield
 * with a heartbeat. Walking an explicit circuit is the difference between a
 * camp and a patrol, and it is the only one of the two a player can read as
 * intent.
 *
 * WHERE IT LIVES
 * --------------
 * The chain is:
 *
 *     DummyEnemySystem.update
 *       -> packAiSurface.resolveWander
 *       -> FrontierPackBridge.resolveWander
 *       -> FrontierPackSystem.getWanderVelocity
 *       -> the PASSIVE_WANDER branch   <-- patrol
 *
 * `FrontierPackSystem` is on the SERVER-side authority path in multiplayer, so
 * these tests drive the real system directly rather than a presenter.
 *
 * THE LOAD-BEARING CLAIMS
 * -----------------------
 * The cursor is owned by the PACK, not by the mob. That is the whole feature:
 * a per-mob cursor would make every member walk its own circuit and the group
 * would fan out, which is exactly the unreadable thing a patrol exists to not
 * be. Most of these tests are written to fail if that ever changes.
 */

import { describe, expect, it } from 'vitest';
import { FrontierPackSystem } from '@engine/gameplay/systems/frontier/FrontierPackSystem';
import { FRONTIER_PACK } from '@engine/gameplay/systems/frontier/FrontierContracts';

const ANCHOR = { x: 100, z: -50 };
const LEASH = FRONTIER_PACK.leashRadiusMeters;
/** The circuit radius every test below is measured against. */
const CIRCUIT = LEASH * FRONTIER_PACK.patrolRadiusScale;

const DT = 1 / 60;

type Vec2 = { x: number; z: number };

function makeSystem(): FrontierPackSystem {
  // No player: nothing can aggro, so a mob stays on PASSIVE_WANDER for as long
  // as a test wants it there. The alternative — moving a player around to
  // avoid an aggro flip — would make these tests depend on the aggro tuning.
  return new FrontierPackSystem({ getPlayer: () => null } as never);
}

/** A system with one pack at the anchor, plus `members` members on it. */
function makePack(members: Array<{ id: string; x: number; z: number }>) {
  const system = makeSystem();
  const packId = system.createPack(ANCHOR.x, ANCHOR.z);
  expect(packId, 'createPack refused a finite anchor').toBeGreaterThanOrEqual(0);
  for (const m of members) {
    const slot = system.syncMob({
      entityId: m.id, x: m.x, z: m.z, chaseSpeed: 4, packMember: true,
    });
    expect(slot, `syncMob refused ${m.id}`).not.toBe(-1);
  }
  return { system, packId };
}

function velocity(system: FrontierPackSystem, id: string): Vec2 {
  const out: Vec2 = { x: 0, z: 0 };
  const answered = system.getWanderVelocity(id, out);
  expect(answered, `${id} fell through to the chase path`).toBe(true);
  return out;
}

/** Unit heading of a velocity. */
function heading(v: Vec2): Vec2 {
  const d = Math.hypot(v.x, v.z);
  expect(d, 'a patrolling mob produced a zero-length velocity').toBeGreaterThan(0);
  return { x: v.x / d, z: v.z / d };
}

/**
 * The circuit leg a mob is currently steering at, as an angle around the
 * anchor. The waypoint itself is private, but it is recoverable: it lies on the
 * circuit circle, and the velocity points straight at it, so intersecting the
 * ray with that circle gives it back. This is what lets a test count legs
 * without a getter.
 */
function legAngle(system: FrontierPackSystem, id: string, pos: Vec2, radius: number): number {
  const u = heading(velocity(system, id));
  const fx = pos.x - ANCHOR.x;
  const fz = pos.z - ANCHOR.z;
  const b = fx * u.x + fz * u.z;
  const c = fx * fx + fz * fz - radius * radius;
  const disc = b * b - c;
  expect(disc, 'the heading never meets the circuit').toBeGreaterThan(0);
  // Forward root only: the backward one is where the ray leaves the circle.
  const t = -b + Math.sqrt(disc);
  const wx = pos.x + u.x * t;
  const wz = pos.z + u.z * t;
  return Math.atan2(wz - ANCHOR.z, wx - ANCHOR.x);
}

/** Angular distance from `a` to `b`, in [0, 2*PI). */
function turn(a: number, b: number): number {
  const full = Math.PI * 2;
  const d = (b - a) % full;
  return d < 0 ? d + full : d;
}

describe('frontier packs patrol', () => {
  it('walks a fresh member instead of standing still', () => {
    // THE baseline. `syncMob` puts a fresh mob in `PHASE_STAND`, and before
    // patrol that made this exact call return EXACTLY zero — not small, zero.
    // So this assertion is the difference between the feature and its absence.
    const { system } = makePack([{ id: 'm', x: ANCHOR.x, z: ANCHOR.z }]);
    const v = velocity(system, 'm');
    expect(Math.hypot(v.x, v.z), 'a patrol mob stood perfectly still').toBeGreaterThan(0);
  });

  it('makes every member of ONE pack walk toward the SAME waypoint', () => {
    // The load-bearing claim, and the reason the cursor lives on the pack. Two
    // members on opposite sides of the anchor must steer at one point: their
    // two rays have to intersect, and that intersection has to sit on the
    // circuit. A per-mob cursor (hash of the slot, a private phase, an
    // accumulator) gives each mob its own destination and this either fails to
    // intersect at the circuit radius or stops intersecting at all.
    const { system } = makePack([
      { id: 'a', x: ANCHOR.x + 8, z: ANCHOR.z },
      { id: 'b', x: ANCHOR.x - 8, z: ANCHOR.z },
    ]);

    const ua = heading(velocity(system, 'a'));
    const ub = heading(velocity(system, 'b'));
    const p0 = { x: ANCHOR.x + 8, z: ANCHOR.z };
    const q0 = { x: ANCHOR.x - 8, z: ANCHOR.z };
    const dx = q0.x - p0.x;
    const dz = q0.z - p0.z;

    // Solve p0 + t*ua === q0 + s*ub for the intersection.
    const den = ua.x * -ub.z - ua.z * -ub.x;
    expect(Math.abs(den), 'the two members walked parallel paths — no shared destination')
      .toBeGreaterThan(1e-3);
    const t = (dx * -ub.z - dz * -ub.x) / den;
    expect(t, 'the two members were walking away from each other').toBeGreaterThan(0);

    const meet = { x: p0.x + ua.x * t, z: p0.z + ua.z * t };
    const fromAnchor = Math.hypot(meet.x - ANCHOR.x, meet.z - ANCHOR.z);
    expect(fromAnchor, 'the shared waypoint is not on the pack circuit')
      .toBeCloseTo(CIRCUIT, 6);
  });

  it('keeps the circuit strictly inside the leash', () => //
    // `applyLeash` clamps a move into the leash circle AND cancels the path when
    // it clamps. A waypoint on or past the boundary would therefore be fought
    // every sweep and the mob would grind on the edge instead of patrolling.
    // The scale is the only thing standing between the circuit and that, so
    // assert the invariant rather than the current number.
    expect(CIRCUIT, 'patrolRadiusScale must stay below 1 — see FRONTIER_PACK')
      .toBeLessThan(LEASH));

  it('never walks a member outside its leash over a full circuit', () => {
    // Integration, not spot-check: drive the real per-frame entry point and
    // integrate the returned velocity, exactly as the movement side does. This
    // is the test that catches a `patrolRadiusScale` raised past 1 — the mob
    // would walk out to the waypoint and keep going, and nothing else in the
    // pack system would stop it because `applyLeash` lives on the movement side.
    const { system } = makePack([{ id: 'm', x: ANCHOR.x, z: ANCHOR.z }]);
    let px = ANCHOR.x;
    let pz = ANCHOR.z;
    let maxRadius = 0;

    // 60 s. At a patrol step of a couple of metres a second that is well over
    // one lap of a ~75 m circuit, so "it stayed inside" is a real statement.
    for (let i = 0; i < 3600; i += 1) {
      const v = velocity(system, 'm');
      px += v.x * DT;
      pz += v.z * DT;
      maxRadius = Math.max(maxRadius, Math.hypot(px - ANCHOR.x, pz - ANCHOR.z));
      system.syncMob({ entityId: 'm', x: px, z: pz, chaseSpeed: 4, packMember: true });
      system.update(DT);
    }

    expect(maxRadius, 'a patrolling mob escaped its leash circle').toBeLessThan(LEASH);
  });

  it('walks AROUND the anchor, not toward one fixed point', () => {
    // The difference between a patrol and a commute. A single destination would
    // leave the mob parked on it; only a circuit visits more than one side of
    // the anchor. Quadrants are used rather than a raw angle so the assertion
    // does not depend on where the circuit's phase happens to start.
    const { system } = makePack([{ id: 'm', x: ANCHOR.x, z: ANCHOR.z }]);
    let px = ANCHOR.x;
    let pz = ANCHOR.z;
    const visited = new Set<number>();

    for (let i = 0; i < 3600; i += 1) {
      const v = velocity(system, 'm');
      px += v.x * DT;
      pz += v.z * DT;
      const rx = px - ANCHOR.x;
      const rz = pz - ANCHOR.z;
      // Near the anchor the angle is noise, so only count legs actually walked.
      if (Math.hypot(rx, rz) > CIRCUIT * 0.5) {
        visited.add(Math.floor(((Math.atan2(rz, rx) + Math.PI) / (Math.PI / 2)) % 4));
      }
      system.syncMob({ entityId: 'm', x: px, z: pz, chaseSpeed: 4, packMember: true });
      system.update(DT);
    }

    expect(visited.size, 'the mob never circled the anchor — it was commuting')
      .toBeGreaterThanOrEqual(3);
  });

  it('advances the shared cursor AT MOST ONCE per sweep, however many arrive', () => {
    // The stamp's entire reason to exist, and the reason it looks like dead
    // code at default tuning. At a 20 m leash the circuit legs are 12 m apart
    // and the arrival radius is 1.8 m, so a second member cannot possibly reach
    // the next leg before the cursor moves — the guard never fires and nobody
    // would notice it missing.
    //
    // A NARROW pack is where it bites: `createPack` takes any positive leash,
    // the spawner hands out narrowed ones, and below `patrolArrivalRadius /
    // patrolRadiusScale` the circuit shrinks inside the arrival radius. Every
    // member is then permanently "arrived" and would advance the cursor once
    // each, every sweep — four members tearing through the whole circuit four
    // legs a tick, which reads as a mob vibrating rather than patrolling.
    const narrow = 2;
    const circuit = narrow * FRONTIER_PACK.patrolRadiusScale;
    expect(circuit, 'this case needs the circuit inside the arrival radius')
      .toBeLessThan(FRONTIER_PACK.patrolArrivalRadius);

    const system = makeSystem();
    system.createPack(ANCHOR.x, ANCHOR.z, narrow);
    const pos = { x: ANCHOR.x, z: ANCHOR.z };
    for (const id of ['a', 'b', 'c', 'd']) {
      system.syncMob({ entityId: id, x: pos.x, z: pos.z, chaseSpeed: 4, packMember: true });
    }

    const before = legAngle(system, 'a', pos, circuit);
    // Four members all within arrival radius of the same waypoint, one sweep.
    for (const id of ['a', 'b', 'c', 'd']) velocity(system, id);
    system.update(DT);
    const after = legAngle(system, 'a', pos, circuit);

    const oneLeg = (Math.PI * 2) / FRONTIER_PACK.patrolPoints;
    expect(turn(before, after), 'four arrivals advanced the cursor by more than one leg')
      .toBeCloseTo(oneLeg, 6);
  });

  it('never hijacks a mob that is not in a pack', () => {
    // Patrol is a pack behaviour, not a mob behaviour. A lone mob has no
    // anchor and no circuit, so `getWanderVelocity` must keep answering
    // `false` — "no opinion" — which is what hands it back to its own chase
    // logic. Returning true here would strand every untracked frontier mob on
    // a circuit anchored to nowhere.
    const { system } = makePack([{ id: 'packed', x: ANCHOR.x, z: ANCHOR.z }]);
    // `packMember` omitted -> NO_PACK, whatever pack exists in the world.
    system.syncMob({ entityId: 'lone', x: ANCHOR.x + 40, z: ANCHOR.z, chaseSpeed: 4 });

    const out: Vec2 = { x: 0, z: 0 };
    expect(system.getWanderVelocity('lone', out), 'a packless mob was made to patrol')
      .toBe(false);
    expect(out.x).toBe(0);
    expect(out.z).toBe(0);
  });

  it('is a pure function of the pack table — no clock, no accumulator', () => {
    // Two independent systems, same anchor, same mob position, same tick. Every
    // waypoint is derived from the anchor, the leash and the index alone, so
    // the two answers must be bit-identical. A `Date.now()`, a frame counter
    // read, or a per-pack accumulator would break this and desync the server
    // from every client holding the same pack.
    const a = makePack([{ id: 'm', x: ANCHOR.x + 5, z: ANCHOR.z + 5 }]);
    const b = makePack([{ id: 'm', x: ANCHOR.x + 5, z: ANCHOR.z + 5 }]);
    const va = velocity(a.system, 'm');
    const vb = velocity(b.system, 'm');

    expect(va.x).toBe(vb.x);
    expect(va.z).toBe(vb.z);
  });

  it('leaves the pack anchor where it was created, circuit included', () => {
    // The recycling hazard the file already names for anchors, one field over.
    // `releasePack` hands the slot to the next `createPack`, so a cursor or a
    // phase left behind would make the successor inherit the predecessor's
    // place in a circuit it has never walked.
    const first = makePack([{ id: 'm', x: ANCHOR.x, z: ANCHOR.z }]);
    // Walk the cursor well past its first leg.
    for (let i = 0; i < 2000; i += 1) {
      velocity(first.system, 'm');
      first.system.update(DT);
    }
    first.system.releasePack(first.packId);

    const far = { x: -900, z: 700 };
    const packId = first.system.createPack(far.x, far.z);
    expect(packId).toBe(first.packId);
    first.system.syncMob({ entityId: 'n', x: far.x, z: far.z, chaseSpeed: 4, packMember: true });

    // The successor's first waypoint must be on ITS OWN circuit, centred on
    // its own anchor — so steering from a position on the anchor's circuit
    // radius must point back at the new anchor's neighbourhood, not away.
    const firstLeg = velocity(first.system, 'n');
    const u = heading(firstLeg);
    const implied = { x: far.x + u.x * CIRCUIT, z: far.z + u.z * CIRCUIT };
    expect(Math.hypot(implied.x - far.x, implied.z - far.z))
      .toBeCloseTo(CIRCUIT, 9);
  });
});
