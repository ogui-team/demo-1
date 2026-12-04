/**
 * FrontierPackSnapshot — cadence and delta gating.
 *
 * The interpolator lives on the client now and is tested in
 * `test/client/FrontierPackInterpolator.test.ts`. The split mirrors the code:
 * this file covers the send side, that one the receive side.
 */

import { describe, expect, it } from 'vitest'
import {
  buildPackSnapshot,
  createInitialPackSnapshotDiagnostics,
  PackSnapshotSender,
  PackStateBits,
} from '../../server/src/actor/FrontierPackSnapshot'
import type { FrontierPackMob } from '../../server/src/actor/FrontierPackRuntime'

function makeMob(overrides: Partial<FrontierPackMob> = {}): FrontierPackMob {
  return {
    index: 0,
    // Matches the generation in the `previousHealthByIndex` baselines below, so
    // the delta-gating assertions exercise the real path instead of falling
    // through to "no baseline" and marking everything dirty.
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
    // The zone tier, replicated as `lv`. Defaulted so every existing case keeps
    // its shape; the level assertions override it per case.
    level: 7,
    skillId: 'none',
    skillCooldownSeconds: 0,
    skillActionSeconds: 0,
    skillHitLanded: false,
    ...overrides,
  }
}

describe('pack snapshot lv gating', () => {
  it('carries the zone tier when the record introduces the slot occupant', () => {
    const snapshot = buildPackSnapshot({
      tick: 1,
      timestamp: 1000,
      mobs: [makeMob({ level: 7 })],
      healthByIndex: new Map([[0, 60]]),
      previousHealthByIndex: new Map(),
      forceFull: false,
    });
    expect(snapshot.mobs[0].lv).toBe(7);
  });

  it('does not resend the level to a client that already has this occupant', () => {
    // The bandwidth half of the contract. A level cannot change for a living
    // mob, so a steady-state frame that carries it is a byte per mob per tick
    // spent on a value that cannot move — and the same omission discipline `h`
    // already has is what keeps the record cheap.
    const snapshot = buildPackSnapshot({
      tick: 2,
      timestamp: 1016,
      mobs: [makeMob({ level: 7, health: 60 })],
      healthByIndex: new Map([[0, 60]]),
      previousHealthByIndex: new Map([[0, { generation: 1, health: 60 }]]),
      forceFull: false,
    });
    expect('lv' in snapshot.mobs[0]).toBe(false);

    // The discriminating half. Health changed for the SAME occupant, so the
    // dirty bit is set — and the level must STILL be omitted. Gating the field
    // on `healthChanged` instead of on the occupant passes the assertion above
    // and fails this one, which is the whole point of writing both.
    const damaged = buildPackSnapshot({
      tick: 3,
      timestamp: 1032,
      mobs: [makeMob({ level: 7, health: 30 })],
      healthByIndex: new Map([[0, 30]]),
      previousHealthByIndex: new Map([[0, { generation: 1, health: 60 }]]),
      forceFull: false,
    });
    expect('lv' in damaged.mobs[0]).toBe(false);
  });

  it('sends the NEW mob level when a slot is recycled', () => {
    // The trap the generation check exists for: without it the replacement
    // inherits its predecessor's level and the readout describes the wrong mob.
    const snapshot = buildPackSnapshot({
      tick: 3,
      timestamp: 1032,
      mobs: [makeMob({ generation: 2, level: 9 })],
      healthByIndex: new Map([[0, 90]]),
      previousHealthByIndex: new Map([[0, { generation: 1, health: 60 }]]),
      forceFull: false,
    });
    expect(snapshot.mobs[0].lv).toBe(9);
  });
});

describe('PackSnapshotSender.forceBuild', () => {
  // The AoI router's global force path. It must ignore the cadence gate, because a
  // zone change has to reach a recipient whose own phase would have skipped this
  // frame — and it must still account and still advance the baseline, or the next
  // scheduled send would be a full again for no reason.
  const sender = new PackSnapshotSender();

  it('builds where the cadence would have skipped', () => {
    sender.maybeBuild({ tick: 1, timestamp: 1000, mobs: [makeMob()], healthByIndex: new Map(), previousHealthByIndex: new Map(), forceFull: true });

    // 10 ms later: `maybeBuild` refuses.
    const skipped = sender.maybeBuild({ tick: 2, timestamp: 1010, mobs: [makeMob()], healthByIndex: new Map(), previousHealthByIndex: new Map(), forceFull: false });
    expect(skipped).toBeNull();

    const forced = sender.forceBuild({ tick: 3, timestamp: 1010, mobs: [makeMob()], healthByIndex: new Map(), previousHealthByIndex: new Map(), forceFull: true });
    expect(forced.full).toBe(true);
    expect(forced.mobs).toHaveLength(1);
  });

  it('counts a forced build as a send, not as a skipped frame', () => {
    const fresh = new PackSnapshotSender();
    fresh.maybeBuild({ tick: 1, timestamp: 1000, mobs: [makeMob()], healthByIndex: new Map(), previousHealthByIndex: new Map(), forceFull: true });
    fresh.forceBuild({ tick: 2, timestamp: 1010, mobs: [makeMob()], healthByIndex: new Map(), previousHealthByIndex: new Map(), forceFull: true });

    expect(fresh.getDiagnostics()).toMatchObject({ sent: 2, skipped: 0 });
  });
});

describe('buildPackSnapshot', () => {
  it('sends health only on a full snapshot', () => {
    const snapshot = buildPackSnapshot({
      tick: 1,
      timestamp: 1000,
      mobs: [makeMob()],
      healthByIndex: new Map([[0, 60]]),
      previousHealthByIndex: new Map(),
      forceFull: true,
    })
    expect(snapshot.full).toBe(true)
    expect(snapshot.mobs[0].h).toBe(60)
    expect(snapshot.mobs[0].s & PackStateBits.Dirty).toBe(PackStateBits.Dirty)
  })

  it('omits health when nothing changed', () => {
    // The whole bandwidth argument. A mob at rest must cost five numbers and a
    // bit, not five numbers, a bit and a health field.
    const snapshot = buildPackSnapshot({
      tick: 2,
      timestamp: 1050,
      mobs: [makeMob()],
      healthByIndex: new Map([[0, 60]]),
      previousHealthByIndex: new Map([[0, { generation: 1, health: 60 }]]),
    })
    expect(snapshot.mobs[0].h).toBeUndefined()
    expect(snapshot.mobs[0].s & PackStateBits.Dirty).toBe(0)
  })

  it('does not inherit a recycled slot previous occupant health baseline', () => {
    // The slot was freed and handed to a new mob, so the baseline belongs to a
    // mob that no longer exists. Reading it would suppress the new mob's first
    // health field, and the client would draw it at the dead mob's HP.
    const snapshot = buildPackSnapshot({
      tick: 6,
      timestamp: 1250,
      mobs: [makeMob({ generation: 2, health: 60 })],
      healthByIndex: new Map([[0, 60]]),
      previousHealthByIndex: new Map([[0, { generation: 1, health: 60 }]]),
    })
    expect(snapshot.mobs[0].h).toBe(60)
    expect(snapshot.mobs[0].s & PackStateBits.Dirty).toBe(PackStateBits.Dirty)
  })

  it('carries the mob generation on the wire', () => {
    const snapshot = buildPackSnapshot({
      tick: 7,
      timestamp: 1300,
      mobs: [makeMob({ generation: 9 })],
      healthByIndex: new Map(),
      previousHealthByIndex: new Map(),
    })
    expect(snapshot.mobs[0].g).toBe(9)
  })

  it('marks a mob dirty when its health changes', () => {
    const snapshot = buildPackSnapshot({
      tick: 3,
      timestamp: 1100,
      mobs: [makeMob({ health: 41 })],
      healthByIndex: new Map([[0, 41]]),
      previousHealthByIndex: new Map([[0, { generation: 1, health: 60 }]]),
    })
    expect(snapshot.mobs[0].h).toBe(41)
  })

  it('encodes state as a bitmask', () => {
    const snapshot = buildPackSnapshot({
      tick: 4,
      timestamp: 1150,
      mobs: [makeMob({ state: 'chase' })],
      healthByIndex: new Map(),
      previousHealthByIndex: new Map(),
    })
    expect(snapshot.mobs[0].s & PackStateBits.Chase).toBe(PackStateBits.Chase)
  })

  it('rounds to millimetre precision', () => {
    // Full float precision would cost ~40% more bytes for a difference nobody
    // can see at any sane camera distance.
    const snapshot = buildPackSnapshot({
      tick: 5,
      timestamp: 1200,
      mobs: [makeMob({ position: { x: 1.23456789, y: 0, z: 0 } })],
      healthByIndex: new Map(),
      previousHealthByIndex: new Map(),
    })
    expect(snapshot.mobs[0].x).toBe(1.235)
  })
})

describe('PackSnapshotSender cadence', () => {
  it('sends the first frame and suppresses until the interval elapses', () => {
    const sender = new PackSnapshotSender(20)  // 50 ms
    const options = {
      tick: 1,
      mobs: [makeMob()],
      healthByIndex: new Map([[0, 60]]),
      // Ignored: the sender owns its own baseline and replaces this argument.
      previousHealthByIndex: new Map(),
    }

    expect(sender.maybeBuild({ ...options, timestamp: 1000 })).not.toBeNull()
    // 16.7 ms later — still inside the 50 ms interval.
    expect(sender.maybeBuild({ ...options, timestamp: 1017 })).toBeNull()
    expect(sender.maybeBuild({ ...options, timestamp: 1025 })).toBeNull()
    // 50 ms later — due.
    expect(sender.maybeBuild({ ...options, timestamp: 1050 })).not.toBeNull()
  })

  it('keeps the delta baseline across skipped frames', () => {
    // A skipped frame must not reset the reference, or every suppressed tick
    // would cause a spurious dirty flag on the next real send.
    const sender = new PackSnapshotSender(20)
    const options = {
      tick: 1,
      mobs: [makeMob()],
      healthByIndex: new Map([[0, 60]]),
      // Ignored: the sender owns its own baseline and replaces this argument.
      previousHealthByIndex: new Map(),
    }

    sender.maybeBuild({ ...options, timestamp: 1000, forceFull: true })
    sender.maybeBuild({ ...options, timestamp: 1017 })
    const second = sender.maybeBuild({ ...options, timestamp: 1050 })
    expect(second?.mobs[0].h).toBeUndefined()
  })

  it('reports a dirty ratio the plan can be measured against', () => {
    // Open question 3 in the plan is bandwidth. This is the number that answers
    // it: if nearly every mob is dirty every frame, the gating buys nothing.
    const sender = new PackSnapshotSender(20)
    const mobs = [makeMob({ index: 0 }), makeMob({ index: 1 }), makeMob({ index: 2, health: 10 })]
    const healthByIndex = new Map([[0, 60], [1, 60], [2, 10]])

    sender.maybeBuild({ tick: 1, timestamp: 1000, mobs, healthByIndex, previousHealthByIndex: new Map(), forceFull: true })
    const second = sender.maybeBuild({ tick: 2, timestamp: 1050, mobs, healthByIndex, previousHealthByIndex: new Map() })

    const dirty = second!.mobs.filter((record) => record.h !== undefined).length
    expect(dirty).toBe(0)

    const diagnostics = sender.getDiagnostics()
    expect(diagnostics.snapshotHz).toBe(20)
    expect(diagnostics.sent).toBe(2)
    expect(diagnostics.skipped).toBe(0)
  })

  it('counts suppressed frames without treating them as errors', () => {
    const sender = new PackSnapshotSender(20)
    const options = {
      tick: 1,
      mobs: [],
      healthByIndex: new Map(),
      previousHealthByIndex: new Map(),
    }
    sender.maybeBuild({ ...options, timestamp: 1000 })
    sender.maybeBuild({ ...options, timestamp: 1010 })
    sender.maybeBuild({ ...options, timestamp: 1020 })
    expect(sender.getDiagnostics().skipped).toBe(2)
  })
})

