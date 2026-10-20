import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { broadcastWorldDelta, createInitialSnapshotDiagnostics } from '../../server/src/snapshot/SnapshotBroadcast'
import { calculatePositionHash } from '../../server/src/snapshot/DeterminismHash'
import { calculateSnapshotPositionHash } from '../../client/src/3-network/network/SnapshotHashValidator'

/**
 * THE SERVER'S FINGERPRINT HAS TO MEAN SOMETHING, AND THE CLIENT HAS TO BE
 * ABLE TO REPRODUCE IT.
 *
 * The server used to compute the hash over the PAYLOAD filtered by
 * `type === 'player'`. The payload is a delta, and a delta does not carry
 * `type`, so the filter matched NOTHING and the hash was the FNV basis — the
 * same constant for every player, on every tick, on a field that no client
 * read. A constant is not a fingerprint.
 *
 * THE FIXTURE HAS TO REACH THE DELTA
 * ----------------------------------
 * `computeDelta` returns the WHOLE record for an entity it has not seen
 * before, so the FIRST frame of every entity carries `type` and the old
 * code produced a real hash on it. The bug only lives in the frames after
 * that, where the payload really is a delta. So these cases WARM THE
 * SNAPSHOT STORE UP first and only then compare — a fixture that never
 * reaches the delta cannot see the defect, and would pass against it.
 *
 * These cases pin the two properties that make the hash a fingerprint:
 *
 *   1. it CHANGES when a player moves, and
 *   2. the client's independent implementation, run over the payload the
 *      server actually sent, produces the SAME answer.
 *
 * The second one is a parity guard between two copies of one algorithm. The
 * right home for the algorithm is `packages/shared-contracts`, which both
 * sides import; that package is lead-owned, so the request is filed, and
 * until it lands the two copies are pinned against each other HERE.
 */

const RELEVANCE_RADIUS = 72

function makeEntity(id: string, type: string, x: number) {
  return {
    id,
    type,
    position: { x, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
  }
}

/**
 * The snapshot store, shared between the broadcasts of one scenario.
 *
 * It is the thing that decides whether a frame is a delta or a first
 * sighting, so it is part of the fixture and not an implementation detail.
 */
type SnapshotStore = Map<string, Map<string, Record<string, unknown>>>

function broadcastOnce(options: {
  tick: number
  entities: ReturnType<typeof makeEntity>[]
  store: SnapshotStore
  playerId?: string
}): any {
  const payloads: any[] = []
  const player = { id: options.playerId ?? 'player-1', position: { x: 0, y: 0, z: 0 } }
  broadcastWorldDelta({
    tick: options.tick,
    timestamp: options.tick * 16,
    round: null,
    events: [],
    players: [player],
    entities: options.entities as never,
    snapshots: options.store,
    snapshotDiagnostics: createInitialSnapshotDiagnostics(),
    relevanceRadius: RELEVANCE_RADIUS,
    canSendToPlayer: () => true,
    sendToPlayer: (_player, payload) => {
      payloads.push(typeof payload === 'string' ? JSON.parse(payload) : payload)
    },
    lastProcessedInputSeqForPlayer: () => 0,
    lastProcessedInputTickForPlayer: () => 0,
    cloneStatusMovementModifier: (modifier) => modifier,
    statusMovementModifiersEqual: () => true,
  })
  expect(payloads).toHaveLength(1)
  return payloads[0]
}

/**
 * One entity seen for the first time, so the store knows about it and the
 * NEXT frame is a real delta.
 */
function warmUp(store: SnapshotStore, entities: ReturnType<typeof makeEntity>[]): void {
  broadcastOnce({ tick: 1, entities, store })
}

describe('the determinism hash', () => {
  beforeEach(() => {
    // JSON payloads so the cases can read them. The DELTA path is left at
    // its default (on) on purpose: the delta is where `type` was missing,
    // and that is the defect these cases exist for.
    process.env.SNAPSHOT_BINARY = '0'
    delete process.env.SNAPSHOT_ENTITY_DELTA
  })

  afterEach(() => {
    delete process.env.SNAPSHOT_BINARY
    delete process.env.SNAPSHOT_ENTITY_DELTA
  })

  it('is sent on the hundredth tick and not on the others', () => {
    const store: SnapshotStore = new Map()

    expect(broadcastOnce({ tick: 100, entities: [makeEntity('player-1', 'player', 0)], store }).positionHash)
      .toMatch(/^[0-9A-F]{8}$/)
    expect(broadcastOnce({ tick: 99, entities: [makeEntity('player-1', 'player', 0)], store }).positionHash)
      .toBeUndefined()
  })

  it('changes when a player moves', () => {
    const store: SnapshotStore = new Map()
    warmUp(store, [makeEntity('player-1', 'player', 0)])

    const before = broadcastOnce({ tick: 100, entities: [makeEntity('player-1', 'player', 0)], store })
    const after = broadcastOnce({ tick: 200, entities: [makeEntity('player-1', 'player', 10)], store })

    expect(before.positionHash).toBeDefined()
    expect(after.positionHash).toBeDefined()
    // THE CONSTANT THAT WAS SHIPPED: the old implementation filtered the
    // DELTA payload by `type === 'player'`, matched nothing, and hashed an
    // empty set — so this was the same string on both ticks.
    expect(after.positionHash).not.toBe(before.positionHash)
  })

  it('is the same on two ticks with the same positions', () => {
    const store: SnapshotStore = new Map()
    warmUp(store, [makeEntity('player-1', 'player', 3)])

    const first = broadcastOnce({ tick: 100, entities: [makeEntity('player-1', 'player', 3)], store })
    const second = broadcastOnce({ tick: 200, entities: [makeEntity('player-1', 'player', 3)], store })

    expect(second.positionHash).toBe(first.positionHash)
  })

  it('covers every entity the frame carries', () => {
    const store: SnapshotStore = new Map()
    warmUp(store, [makeEntity('player-1', 'player', 3), makeEntity('prop-1', 'prop', 3)])

    const withProp = broadcastOnce({
      tick: 100,
      entities: [makeEntity('player-1', 'player', 3), makeEntity('prop-1', 'prop', 3)],
      store,
    })
    const withoutProp = broadcastOnce({
      tick: 200,
      entities: [makeEntity('player-1', 'player', 3)],
      store,
    })

    // The fingerprint covers what the frame carries. A hash over "the
    // players" would need a `type` on every player record to be
    // reproducible on the client — a change to the shape of every delta, for
    // no extra sensitivity, because the one entity whose position the client
    // PREDICTS rather than mirrors cannot be checked by a hash either way.
    expect(withProp.positionHash).not.toBe(withoutProp.positionHash)
  })

  it('the client reproduces the server hash from the payload alone', () => {
    const store: SnapshotStore = new Map()
    warmUp(store, [makeEntity('player-1', 'player', 3), makeEntity('player-2', 'player', 7)])

    const message = broadcastOnce({
      tick: 100,
      entities: [makeEntity('player-1', 'player', 3), makeEntity('player-2', 'player', 7)],
      store,
    })

    // The client hashes the frame's entities, with the positions it has
    // accumulated for them. No `type` is needed, and a delta record does
    // not carry one.
    const participants = message.entities.map((entity: { id: string; position: { x: number; y: number; z: number } }) => ({
      playerId: entity.id,
      x: entity.position.x,
      y: entity.position.y,
      z: entity.position.z,
    }))

    expect(participants).toHaveLength(2)
    expect(calculateSnapshotPositionHash(participants)).toBe(message.positionHash)
  })
})

describe('the determinism hash algorithm, on both sides', () => {
  it('the server and the client agree on every sample', () => {
    const samples = [
      [],
      [{ playerId: 'player-1', x: 0, y: 0, z: 0 }],
      [{ playerId: 'player-1', x: 1.5, y: -2.25, z: 100.125 }],
      [
        { playerId: 'player-2', x: 10, y: 0, z: -10 },
        { playerId: 'player-1', x: -3, y: 4, z: 5 },
      ],
    ]

    for (const sample of samples) {
      expect(calculateSnapshotPositionHash(sample)).toBe(calculatePositionHash(sample))
    }
  })

  it('the two implementations agree on the ORDER the players arrive in', () => {
    const first = { playerId: 'player-1', x: 1, y: 2, z: 3 }
    const second = { playerId: 'player-2', x: 4, y: 5, z: 6 }

    expect(calculateSnapshotPositionHash([first, second])).toBe(
      calculateSnapshotPositionHash([second, first]),
    )
    expect(calculatePositionHash([first, second])).toBe(calculatePositionHash([second, first]))
  })
})
