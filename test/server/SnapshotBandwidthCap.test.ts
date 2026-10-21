import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { broadcastWorldDelta, createInitialSnapshotDiagnostics } from '../../server/src/snapshot/SnapshotBroadcast'
import {
  MAX_INPUT_COMMANDS_PER_SECOND,
  processPlayerInput,
} from '../../server/src/session/playerInputRuntime'

/**
 * THE BANDWIDTH CAPS, ON THE TWO SIDES OF THE WIRE.
 *
 * OUTBOUND (server -> client): a frame over the cap is DEGRADED, not
 * truncated, and the degradation never touches the SET of entities — the
 * client reaps every entity missing from a snapshot it applies, so a
 * dropped entity would be a DELETED entity on the client, not a hidden one.
 *
 * INBOUND (client -> server): the input channel accepts a bounded number of
 * NEW commands per player per second. Redundant resends are free — they are
 * the recovery mechanism, and charging them would make the recovery fight
 * the cap it exists to survive.
 */
const RELEVANCE_RADIUS = 72

function makeEntity(id: string, type: string, x: number) {
  return {
    id,
    type,
    position: { x, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    health: 100,
    name: id,
  }
}

function runBroadcast(options: { entities: ReturnType<typeof makeEntity>[]; maxBytes?: number }) {
  if (options.maxBytes === undefined) {
    delete process.env.SNAPSHOT_MAX_BYTES;
  } else {
    process.env.SNAPSHOT_MAX_BYTES = String(options.maxBytes);
  }

  const payloads: any[] = [];
  const diagnostics = broadcastWorldDelta({
    tick: 100,
    timestamp: 1000,
    round: null,
    events: [],
    players: [{ id: 'player-1', position: { x: 0, y: 0, z: 0 } }],
    entities: options.entities as never,
    snapshots: new Map(),
    snapshotDiagnostics: createInitialSnapshotDiagnostics(),
    relevanceRadius: RELEVANCE_RADIUS,
    canSendToPlayer: () => true,
    sendToPlayer: (_player, payload) => {
      payloads.push(payload);
    },
    lastProcessedInputSeqForPlayer: () => 0,
    lastProcessedInputTickForPlayer: () => 0,
    cloneStatusMovementModifier: (modifier) => modifier,
    statusMovementModifiersEqual: () => true,
  });

  expect(payloads).toHaveLength(1);
  const payload = payloads[0] as string;
  return {
    diagnostics,
    bytes: Buffer.byteLength(payload, 'utf8'),
    entities: JSON.parse(payload).entities as Array<{ id: string; [key: string]: unknown }>,
  };
}

describe('the outbound bandwidth cap', () => {
  beforeEach(() => {
    process.env.SNAPSHOT_BINARY = '0'
    delete process.env.SNAPSHOT_MAX_BYTES
  })

  afterEach(() => {
    delete process.env.SNAPSHOT_BINARY
    delete process.env.SNAPSHOT_MAX_BYTES
  })

  it('sends the whole frame when it is under the cap', () => {
    const entities = [makeEntity('player-1', 'player', 0), makeEntity('prop-1', 'prop', 5)]
    const result = runBroadcast({ entities, maxBytes: 64 * 1024 })

    expect(result.diagnostics.bandwidthLimitedFrames).toBe(0)
    expect(result.entities).toHaveLength(2)
    // The full record: the optional fields are still there.
    expect(result.entities[0]).toHaveProperty('health', 100)
  })

  it('degrades a frame over the cap and keeps every entity in it', () => {
    const entities = [
      makeEntity('player-1', 'player', 0),
      ...Array.from({ length: 20 }, (_, index) => makeEntity(`prop-${index}`, 'prop', index + 1)),
    ]

    const full = runBroadcast({ entities, maxBytes: 64 * 1024 })
    expect(full.diagnostics.bandwidthLimitedFrames).toBe(0)

    const cap = Math.floor(full.bytes / 2)
    const capped = runBroadcast({ entities, maxBytes: cap })

    // THE CAP HELD.
    expect(capped.bytes).toBeLessThanOrEqual(cap)
    // IT WAS COUNTED. A cap that degrades the world silently is a cap
    // nobody notices.
    expect(capped.diagnostics.bandwidthLimitedFrames).toBe(1)
    expect(capped.diagnostics.bandwidthBytesSaved).toBeGreaterThan(0)
    // THE SET WAS NOT REDUCED. The client reaps every entity missing from a
    // snapshot it applies, so an entity dropped here would be a DELETED
    // entity on the client.
    expect(capped.entities.map((entity) => entity.id)).toEqual(full.entities.map((entity) => entity.id))
    // THE RECORDS WERE. The optional fields are gone, and the client keeps
    // its last known value for a field that is absent.
    expect(capped.entities[0]).not.toHaveProperty('health')
    expect(capped.entities[0]).toHaveProperty('position')
  })
})

describe('the inbound bandwidth cap', () => {
  it('refuses new input commands over the budget and counts the drops', () => {
    const player = {
      dead: false,
      lastInputSeq: 0,
      lastProcessedInputSeq: 0,
      lastProcessedInputTick: 0,
      lastUpdate: 0,
      lastMoveCommandAt: 0,
      rotation: { x: 0, y: 0, z: 0 },
      jumpHeld: false,
      jumpBufferRemaining: 0,
      currentInput: {
        forward: false,
        backward: false,
        left: false,
        right: false,
        jump: false,
        crouch: false,
        sprint: false,
        airControl: true,
        yaw: 0,
        pitch: 0,
      },
    }

    const send = (seq: number, now: number) => processPlayerInput({
      player,
      seq,
      now,
      currentTick: 1,
      tickRate: 60,
      isRoundActive: true,
      jumpBufferSeconds: 0.12,
      sanitizeInput: () => ({ ...player.currentInput }),
    })

    for (let seq = 1; seq <= MAX_INPUT_COMMANDS_PER_SECOND; seq += 1) {
      expect(send(seq, 1000).outcome).toBe('applied')
    }

    // THE CAP: one command over the budget in the same second is refused.
    const refused = send(MAX_INPUT_COMMANDS_PER_SECOND + 1, 1000)
    expect(refused.applied).toBe(false)
    expect(refused.outcome).toBe('rate_limited')

    // The next second starts a new budget.
    expect(send(MAX_INPUT_COMMANDS_PER_SECOND + 2, 2001).outcome).toBe('applied')
  })
})
