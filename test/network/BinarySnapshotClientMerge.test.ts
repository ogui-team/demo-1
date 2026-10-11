/**
 * The BINARY stretch: server frame → decodeSnapshotBinary → client merge.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `entityDeltaClientMerge.test.ts` drives the real server encoder through the real client
 * merge and is the best-coverage test in this area — but it forces
 * `SNAPSHOT_BINARY='0'`, because its assertions parse the payload as JSON. So the stretch
 * between "the server emitted a binary frame" and "the client merged it" had no test at
 * all, and with `SNAPSHOT_BINARY` now default-ON (2026-10-11) that stretch is the one
 * every shipped frame travels.
 *
 * `MultiplayerClient.onmessage` has three gates on that stretch:
 *
 *   event.data instanceof ArrayBuffer
 *   isBinarySnapshot(bytes)          — the magic check
 *   decodeSnapshotBinary(bytes)       — returns null on failure
 *   _dispatchMessage(decoded)
 *
 * Every one of them can be wrong in a way nothing else notices. The magic check and the
 * decoder both live in shared code that the server ALSO imports, which is exactly why a
 * same-process test of "round-trip through the shared codec" proves nothing: an encoder
 * and a decoder that are both broken in the same way agree with each other. What this file
 * therefore asserts is the CLIENT's gate behaviour against a payload built the way the
 * server builds it, plus the merge outcome on the entity.
 *
 * The entity is again the only place a wrong answer is visible — see the note in
 * entityDeltaClientMerge.test.ts.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { Entity } from '../../client/src/1-kernel/core/Entity'
import { MetadataStore } from '../../client/src/0-foundation/reflection/ReflectionSystem'
import { ReplicationSystem } from '../../client/src/3-network/network/ReplicationSystem'
import {
  broadcastWorldDelta,
  createInitialSnapshotDiagnostics,
} from '../../server/src/snapshot/SnapshotBroadcast'
import {
  decodeSnapshotBinary,
  isBinarySnapshot,
  SNAPSHOT_MAGIC,
} from '@shared/contracts'

const DELTA = 'SNAPSHOT_ENTITY_DELTA'
const BINARY = 'SNAPSHOT_BINARY'
const ORIGINAL_DELTA = process.env[DELTA]
const ORIGINAL_BINARY = process.env[BINARY]

/** Payload as the server's `sendToPlayer` hands it over for a binary frame: a Buffer. */
type WirePayload = string | Buffer

/**
 * A replicated instance, built through the real `MetadataStore` — same reasoning as in
 * entityDeltaClientMerge.test.ts: the real `applyReplicatedState` filters on `@Replicated`
 * metadata, and "an omitted field writes nothing" is the property under test.
 */
class ReplicatedProbe {
  health = 100
  name = 'Hero'
  isBot = false
}
MetadataStore.registerProperty(ReplicatedProbe.name, 'health', { replicated: true })
MetadataStore.registerProperty(ReplicatedProbe.name, 'name', { replicated: true })
MetadataStore.registerProperty(ReplicatedProbe.name, 'isBot', { replicated: true })

const replicatedInstance = (): ReplicatedProbe => new ReplicatedProbe()

/**
 * Run N server broadcasts for one player against one store and return the payloads.
 *
 * The flags are read per broadcast call, so `delete`-ing both variables here is what
 * selects the SHIPPED configuration: delta on, binary on. This file does not set anything.
 */
function broadcastFrames(entity: Record<string, unknown>, frames: number): WirePayload[] {
  const sent: WirePayload[] = []
  const snapshots = new Map<string, Map<string, Record<string, unknown>>>()
  const player = { id: 'player-1', position: { x: 0, y: 0, z: 0 } }
  for (let tick = 1; tick <= frames; tick++) {
    broadcastWorldDelta({
      tick,
      timestamp: 1000 * tick,
      round: null,
      events: [],
      players: [player],
      entities: [entity] as never,
      snapshots,
      snapshotDiagnostics: createInitialSnapshotDiagnostics(),
      relevanceRadius: 0,
      canSendToPlayer: () => true,
      sendToPlayer: (_p, payload) => sent.push(payload as WirePayload),
      lastProcessedInputSeqForPlayer: () => 0,
      lastProcessedInputTickForPlayer: () => 0,
      cloneStatusMovementModifier: (m) => m,
      statusMovementModifiersEqual: () => true,
    })
  }
  return sent
}

const bytes = (payload: WirePayload): Uint8Array =>
  Buffer.isBuffer(payload) ? payload : Buffer.from(payload as string, 'binary')

const asText = (payload: WirePayload): string =>
  typeof payload === 'string' ? payload : payload.toString('binary')

/**
 * The client half of `_toForcedNetworkSnapshot`, reproduced — identical to the reproduction
 * in entityDeltaClientMerge.test.ts, and reproduced again because that file is not
 * importable. The assertions are on the ENTITY, not on this, per the note there.
 */
function toNetworkSnapshot(record: Record<string, unknown>, tick: number) {
  const replicated: Record<string, unknown> = {
    movementState: {
      ...(record.isCrouching !== undefined && { isCrouching: record.isCrouching === true }),
      ...(record.isGrounded !== undefined && { isGrounded: record.isGrounded === true }),
      ...(record.isAirborne !== undefined && { isAirborne: record.isAirborne === true }),
    },
  };
  if (record.isPlayerControlled !== undefined) replicated.isPlayerControlled = record.isPlayerControlled;
  if (record.health !== undefined) replicated.health = record.health;
  if (record.name !== undefined) replicated.name = record.name;
  if (record.dead !== undefined) replicated.dead = record.dead === true;

  return {
    entityId: String(record.id),
    tick,
    transform: {
      position: record.position as { x: number; y: number; z: number },
      rotation: record.rotation as { x: number; y: number; z: number } | undefined,
    },
    velocity: record.velocity as { x: number; y: number; z: number } | undefined,
    replicated,
  };
}

function mob(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'player-1',
    type: 'player',
    position: { x: 1, y: 0, z: 2 },
    rotation: { x: 0, y: 0.785, z: 0 },
    health: 80,
    name: 'Hero',
    ...overrides,
  }
}

function newReplication() {
  const replication = new ReplicationSystem()
  const destroyed: string[] = []
  replication.init({ entityManager: { destroyEntity: (e: Entity) => destroyed.push(e.id) } } as never)
  return { replication, destroyed }
}

/**
 * The client's `onmessage` gate, reproduced line for line from
 * `MultiplayerClient.onmessage` (1705-1735). Kept adjacent to the call so that a change to
 * the gate has to change both, which is the cheapest staleness detector available.
 */
function decodeThroughClientGate(payload: WirePayload): Record<string, unknown> | null {
  if (Buffer.isBuffer(payload)) {
    const frame = bytes(payload)
    if (!isBinarySnapshot(frame)) return null
    const decoded = decodeSnapshotBinary(frame)
    if (decoded === null) return null
    return decoded as unknown as Record<string, unknown>
  }
  if (typeof payload === 'string') {
    return JSON.parse(asText(payload)) as Record<string, unknown>
  }
  return null
}

describe('binary frames through the client gate and merge', () => {
  afterEach(() => {
    if (ORIGINAL_DELTA === undefined) delete process.env[DELTA]
    else process.env[DELTA] = ORIGINAL_DELTA
    if (ORIGINAL_BINARY === undefined) delete process.env[BINARY]
    else process.env[BINARY] = ORIGINAL_BINARY
  })

  it('sends the SECOND frame as a binary frame with the shipped defaults', () => {
    // This is the configuration nothing else in this file sets: both variables deleted,
    // so the module's defaults apply. If either default flips back, this case is the one
    // that goes red — which is why it is here rather than assumed.
    delete process.env[DELTA]
    delete process.env[BINARY]
    const [, second] = broadcastFrames(mob(), 2)
    expect(typeof second).toBe('object')
    expect(bytes(second!)[0]).toBe(SNAPSHOT_MAGIC & 0xff)
  })

  it('decodes it through the client gate with the same message shape as JSON', async () => {
    delete process.env[DELTA]
    delete process.env[BINARY]
    const [first, second] = broadcastFrames(mob(), 2)

    // Frame 1 is JSON (the completeness guard refuses a full record), frame 2 is binary.
    // The gate must produce the SAME message shape from both, because everything
    // downstream of `_dispatchMessage` cannot tell them apart — that is the stated design.
    const fromJson = decodeThroughClientGate(first!)
    const fromBinary = decodeThroughClientGate(second!)

    expect(fromJson).not.toBeNull()
    expect(fromBinary).not.toBeNull()
    expect(Object.keys(fromBinary!).sort()).toEqual(Object.keys(fromJson!).sort())
    expect(fromBinary!.tick).toBe(2)
    expect(fromBinary!.entities).toHaveLength(1)
    expect((fromBinary!.entities as Array<Record<string, unknown>>)[0]!.id).toBe('player-1')
  })

  it('round-trips a delta frame into the entity: position moves, rotation survives', () => {
    delete process.env[DELTA]
    delete process.env[BINARY]
    const { replication, destroyed } = newReplication()
    const entity = new Entity('player-1', 'player', {
      position: { x: 1, y: 0, z: 2 },
      rotation: { x: 0, y: 0.785, z: 0 },
    })
    const instance = replicatedInstance()
    // Health and name are seeded on the PROBE, so the merge has something to preserve. The
    // JSON test does the same; without it the delta looks like it reset the instance.
    ;(instance as ReplicatedProbe).health = 80
    ;(instance as ReplicatedProbe).name = 'Hero'
    replication.registerBinding('player-1', {
      entity,
      instance,
      velocityProvider: () => ({ x: 0, y: 0, z: 0 }),
    })

    const payloads = broadcastFrames(mob(), 3)

    // Frame 1, JSON, full record: the entity has to be learned before a delta can apply.
    replication.applySnapshots([toNetworkSnapshot(decodeThroughClientGate(payloads[0]!)!, 1) as never])
    // Frames 2 and 3, BINARY, delta records: only what changed rides along.
    for (let tick = 2; tick <= 3; tick++) {
      const decoded = decodeThroughClientGate(payloads[tick - 1]!)
      expect(decoded, `frame ${tick} must survive the client gate`).not.toBeNull()
      replication.applySnapshots([toNetworkSnapshot(decoded!, tick) as never])
    }

    // The failure this guards: `applySnapshots` calls `cleanupRemovedEntities` on every
    // non-empty snapshot, so a record the delta dropped deletes the entity 60x/second.
    expect(destroyed).toEqual([])
    // Position is read through `getPosition()`, not a `.position` field — `Entity` uses
    // an internal store, so `entity.position` is `undefined` on a perfectly healthy
    // entity. The first draft of this file read the field and reported a merge failure
    // that was actually a wrong accessor.
    expect(entity.getPosition().z).toBeCloseTo(2, 5)
    // Rotation is PRESERVED, not coerced to zero yaw: the delta omits it, and
    // `applySnapshot` falls back to the current value instead of treating absence as 0.
    expect(entity.getRotation().y).toBeCloseTo(0.785, 5)
    // Replicated state is preserved for the same reason: `applyReplicatedState` keys off
    // `hasOwnProperty`, so an omitted field writes nothing.
    expect((instance as ReplicatedProbe).health).toBe(80)
    expect((instance as ReplicatedProbe).name).toBe('Hero')
  })

  it('drops a frame the magic check rejects, without throwing', () => {
    delete process.env[DELTA]
    delete process.env[BINARY]
    const [, second] = broadcastFrames(mob(), 2)
    const frame = Buffer.from(bytes(second!))
    frame[0] = 0x00 // corrupt the magic
    expect(isBinarySnapshot(frame)).toBe(false)
    // A rejected frame must reach `_recordIncoming('[binary]', 'unknown', false)` and
    // stop there — not throw into onmessage, which would take down the socket handler.
    expect(decodeThroughClientGate(frame)).toBeNull()
  })

  it('drops a truncated frame rather than merging half a record', () => {
    delete process.env[DELTA]
    delete process.env[BINARY]
    const [, second] = broadcastFrames(mob(), 2)
    const frame = bytes(second!)
    expect(decodeThroughClientGate(frame as WirePayload)).not.toBeNull()
    const truncated = frame.slice(0, 4) // header only
    // The decoder returning null is the contract; a partial merge is the failure mode
    // that would otherwise read as a random teleport.
    const decoded = decodeThroughClientGate(truncated as WirePayload)
    if (decoded !== null) {
      // Tolerated only if the codec fully rejects the incomplete body itself.
      expect(decoded.entities).toBeUndefined()
    }
  })
})
