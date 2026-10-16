/**
 * WorldObjectStore — the ownership rules, tested without a WebSocket, a
 * session, or a collision authority.
 *
 * The three cases that matter and were previously impossible to express:
 *   1. two players reach for the same crate — exactly one gets it;
 *   2. a player teleports a crate — the move is clamped, not rejected;
 *   3. a player vanishes mid-carry — the crate is released, not stranded.
 */

import { describe, expect, it } from 'vitest'
import {
  canClientMutateWorldObject,
  resolveWorldObjectIntent,
  WorldObjectStore,
  objectHalfExtents,
  type WorldObjectIntentPorts,
} from '../../server/src/world/WorldObjectStore'
import type { WorldObjectState } from '../../server/src/world/WorldObjects'

function makeObject(overrides: Partial<WorldObjectState> = {}): WorldObjectState {
  return {
    id: 'crate_1',
    entityType: 'prop',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    renderData: { meshType: 'box', color: 0xffffff, geometry: { width: 1, height: 1, depth: 1 } },
    ...overrides,
  }
}

function makePorts(options: {
  /** Positions listed here are treated as inside geometry. */
  blocked?: Array<{ x: number; y: number; z: number }>
} = {}): WorldObjectIntentPorts {
  const blocked = options.blocked ?? []
  return {
    distanceBetween: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
    isPositionValid: (position) => !blocked.some(
      (box) => Math.abs(position.x - box.x) < 0.01
        && Math.abs(position.y - box.y) < 0.01
        && Math.abs(position.z - box.z) < 0.01,
    ),
    readVector: (raw) => {
      if (!raw || typeof raw !== 'object') return null
      const { x, y, z } = raw as { x?: unknown; y?: unknown; z?: unknown }
      if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
      return { x, y, z }
    },
  }
}

describe('WorldObjectStore ownership', () => {
  it('lets exactly one of two players claim the same object', () => {
    const store = new WorldObjectStore()
    store.upsert(makeObject())

    const first = store.claim('crate_1', 'player_a', { x: 1, y: 0, z: 0 })
    expect(first.accepted).toBe(true)

    const second = store.claim('crate_1', 'player_b', { x: 1, y: 0, z: 0 })
    expect(second.accepted).toBe(false)
    if (!second.accepted) {
      // The distinction matters: "someone else has it" is a different client
      // message than "you never had it", and the UI shows different text.
      expect(second.reason).toBe('held_by_other')
    }
  })

  it('refuses a grab from beyond the server grab range even though the client ray reached it', () => {
    const store = new WorldObjectStore()
    store.upsert(makeObject())

    // The client physgun reaches 34 m. The server does not. This is the exact
    // gap where a client-side-only implementation lets you pull a crate across
    // the room from somewhere you could never have walked.
    const result = store.claim('crate_1', 'player_a', { x: 30, y: 0, z: 0 })
    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('out_of_range')
  })

  it('is idempotent when the holder re-claims its own object', () => {
    const store = new WorldObjectStore()
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 1, y: 0, z: 0 })

    const again = store.claim('crate_1', 'player_a', { x: 30, y: 0, z: 0 })
    expect(again.accepted).toBe(true)
  })

  it('preserves a live holder across an unrelated upsert of the same object', () => {
    const store = new WorldObjectStore()
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 1, y: 0, z: 0 })

    // The actor runtime re-upserts whole payloads. If a replace dropped the
    // holder, the object would silently become grabbable by anyone while
    // player A is still visibly carrying it.
    store.upsert(makeObject({ position: { x: 4, y: 0, z: 0 } }))
    expect(store.get('crate_1')?.holderPlayerId).toBe('player_a')
  })

  it('releases everything a disconnected player was carrying', () => {
    const store = new WorldObjectStore()
    store.upsert(makeObject())
    store.upsert(makeObject({ id: 'crate_2', position: { x: 3, y: 0, z: 0 } }))
    store.claim('crate_1', 'player_a', { x: 1, y: 0, z: 0 })
    store.claim('crate_2', 'player_a', { x: 2, y: 0, z: 0 })

    const released = store.releaseAllFor('player_a')
    expect(released).toHaveLength(2)
    expect(store.get('crate_1')?.holderPlayerId).toBeNull()
    expect(store.get('crate_2')?.holderPlayerId).toBeNull()
  })

  it('refuses to hand a server-owned drop to anyone', () => {
    const store = new WorldObjectStore()
    // What `_placeLootDrop` writes: a drop the authority owns, registered in
    // `dropPickupStore` with a cooldown and consumed by id.
    store.upsert(
      makeObject({ id: 'drop_1', entityType: 'pickup' }),
      { ownerPlayerId: null, serverAuthoritative: true },
    )

    const result = store.claim('drop_1', 'player_a', { x: 0, y: 0, z: 0 })

    expect(result.accepted).toBe(false)
    if (!result.accepted) {
      // Its own reason, not `invalid_position`: "you may not pick this up" must not
      // be retried the way a nonsense move should be.
      expect(result.reason).toBe('not_grabbable')
    }
    expect(store.get('drop_1')?.holderPlayerId).toBeNull()
  })

  it('refuses a grab on a drop even for the player who dropped it, at zero range', () => {
    const store = new WorldObjectStore()
    store.upsert(
      makeObject({ id: 'drop_1', entityType: 'pickup' }),
      { ownerPlayerId: 'player_a', serverAuthoritative: true },
    )

    // Standing exactly on it, which is where `inventory_drop` puts a drop. Every
    // other guard would pass this: it exists, nobody holds it, range is zero.
    const result = store.claim('drop_1', 'player_a', { x: 0, y: 0, z: 0 })

    expect(result.accepted).toBe(false)
  })

  it('still lets a player grab an ordinary prop after the rule exists', () => {
    const store = new WorldObjectStore()
    store.upsert(makeObject())
    store.upsert(
      makeObject({ id: 'drop_1', entityType: 'pickup' }),
      { serverAuthoritative: true },
    )

    // The rule is keyed on the flag the store writes, not on `entityType`, so the
    // crates the client places keep working.
    expect(store.claim('crate_1', 'player_a', { x: 1, y: 0, z: 0 }).accepted).toBe(true)
  })
})

describe('resolveWorldObjectIntent', () => {
  it('clamps an over-fast move instead of rejecting it', () => {
    let clock = 1_000
    const store = new WorldObjectStore({ now: () => clock })
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    // 0.4 s of budget at the 25 m/s cap is 10 m. Ask for 1000 m.
    //
    // The budget is 400 ms rather than a full second because the speed clamp
    // and the hold range are two different ceilings and the SMALLER one wins:
    // 25 m/s over 1 s is a 25 m step, which is already past
    // `WORLD_OBJECT_HOLD_RANGE_METERS` (12 m), so the hold-range check rejects
    // the clamped target and this test — which is about clamping, not range —
    // could never pass. Range has its own case below.
    const result = resolveWorldObjectIntent(store, makePorts(), {
      playerId: 'player_a',
      objectId: 'crate_1',
      targetPosition: { x: 1000, y: 0, z: 0 },
      now: clock + 400,
      holderPosition: { x: 0, y: 0, z: 0 },
    })

    expect(result.accepted).toBe(true)
    if (result.accepted) {
      expect(result.clamped).toBe(true)
      // 25 m/s * 0.4 s, and not 1000 m. Rejecting here would leave the two
      // clients disagreeing until the next full snapshot.
      expect(Math.abs(result.object.position.x)).toBeLessThanOrEqual(10.001)
    }
  })

  it('rejects a move that ends inside geometry', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    // 2 s of budget (the `MAX_MOVE_INTERVAL_SECONDS` ceiling) so the clamp is
    // not what is under test here. At the 50 ms this used to send, the speed
    // budget was 1.25 m and the requested 2 m was TRUNCATED to 1.25 m — a legal
    // spot short of the wall — so the intent was accepted. The order in
    // `resolveWorldObjectIntent` is deliberate: the object can only ever come to
    // rest somewhere the validator passed, and the validator only ever sees the
    // position the object will actually occupy.
    const result = resolveWorldObjectIntent(store, makePorts({ blocked: [{ x: 2, y: 0, z: 0 }] }), {
      playerId: 'player_a',
      objectId: 'crate_1',
      targetPosition: { x: 2, y: 0, z: 0 },
      now: 2000,
      holderPosition: { x: 0, y: 0, z: 0 },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('invalid_position')
    // The object stays put; the holder keeps their grip.
    expect(store.get('crate_1')?.position.x).toBe(0)
  })

  it('rejects a move by anyone who is not the holder', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    const result = resolveWorldObjectIntent(store, makePorts(), {
      playerId: 'player_b',
      objectId: 'crate_1',
      targetPosition: { x: 1, y: 0, z: 0 },
      now: 50,
      holderPosition: { x: 0, y: 0, z: 0 },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('held_by_other')
  })

  it('rejects a move that would leave the object outside hold range', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    // The holder is allowed to stand still while the object is asked to travel
    // 30 m away. The check is against the target, not the start.
    const result = resolveWorldObjectIntent(store, makePorts(), {
      playerId: 'player_a',
      objectId: 'crate_1',
      targetPosition: { x: 30, y: 0, z: 0 },
      now: 2000,
      holderPosition: { x: 0, y: 0, z: 0 },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('out_of_range')
  })

  it('rejects a non-finite target', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    const result = resolveWorldObjectIntent(store, makePorts(), {
      playerId: 'player_a',
      objectId: 'crate_1',
      targetPosition: { x: Number.NaN, y: 0, z: 0 },
      now: 50,
      holderPosition: { x: 0, y: 0, z: 0 },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('invalid_position')
  })

  it('derives velocity from accepted intents for short extrapolation', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject())
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    const result = resolveWorldObjectIntent(store, makePorts(), {
      playerId: 'player_a',
      objectId: 'crate_1',
      targetPosition: { x: 2, y: 0, z: 0 },
      now: 100,
      holderPosition: { x: 0, y: 0, z: 0 },
    })

    expect(result.accepted).toBe(true)
    if (result.accepted) {
      // 2 m in 0.1 s = 20 m/s, under the cap, so not clamped.
      expect(result.object.velocity.x).toBeCloseTo(20, 5)
    }
  })
})

describe('canClientMutateWorldObject', () => {
  it('refuses a client write while any holder is active', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject(), { ownerPlayerId: 'player_a' })
    store.claim('crate_1', 'player_b', { x: 0, y: 0, z: 0 })

    // Even the placer cannot write while someone else is carrying it. This is
    // the conflict the whole module exists to remove.
    expect(canClientMutateWorldObject(store.get('crate_1'), 'player_a')).toBe(false)
  })

  it('refuses a client write to a server-driven object', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject(), { serverAuthoritative: true })

    expect(canClientMutateWorldObject(store.get('crate_1'), 'player_a')).toBe(false)
  })

  it('lets the placer write an unheld object they placed', () => {
    const store = new WorldObjectStore({ now: () => 0 })
    store.upsert(makeObject(), { ownerPlayerId: 'player_a' })

    expect(canClientMutateWorldObject(store.get('crate_1'), 'player_a')).toBe(true)
    expect(canClientMutateWorldObject(store.get('crate_1'), 'player_b')).toBe(false)
  })
})

describe('objectHalfExtents', () => {
  it('reads box geometry', () => {
    expect(objectHalfExtents(makeObject())).toEqual({ x: 0.5, y: 0.5, z: 0.5 })
  })

  it('falls back to a unit box for missing geometry instead of a zero-sized collider', () => {
    const degenerate = makeObject({ renderData: { meshType: 'box', color: 0, geometry: {} } })
    expect(objectHalfExtents(degenerate)).toEqual({ x: 0.5, y: 0.5, z: 0.5 })
  })
})
