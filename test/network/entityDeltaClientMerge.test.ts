import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { Entity } from '../../client/src/1-kernel/core/Entity';
import { MetadataStore } from '../../client/src/0-foundation/reflection/ReflectionSystem';
import { ReplicationSystem } from '../../client/src/3-network/network/ReplicationSystem';
import { broadcastWorldDelta, computeDelta, createInitialSnapshotDiagnostics } from '../../server/src/snapshot/SnapshotBroadcast';

/**
 * Punkt 25 (`SNAPSHOT_ENTITY_DELTA=1`) end to end: server encoding → client merge.
 *
 * WHY THIS FILE EXISTS WHEN `test/server/SnapshotBroadcast.test.ts` ALREADY COVERS THE DELTA
 * ------------------------------------------------------------------------------------
 * That file pins what the server PUTS ON THE WIRE. It does not pin what the client DOES with
 * it, and the delta path's whole premise is that the client MERGES a partial record rather than
 * replacing from it. Three separate consumers have to agree on that, and nothing tested all
 * three together:
 *
 *   1. `MultiplayerClient._toForcedNetworkSnapshot` drops any record without a `position`
 *      (`.filter((entity) => entity.position)`),
 *   2. `ReplicationSystem.applySnapshots` calls `cleanupRemovedEntities` on every non-empty
 *      snapshot, deleting every entity absent from the payload, and
 *   3. `ReplicationSystem.applySnapshot` writes only the fields the record actually carries.
 *
 * Get (1) or (2) wrong and an idle entity is DELETED, 60 times a second. Get (3) wrong and it
 * survives with its health, rotation and replicated state wiped. Every one of those is silent:
 * no throw, no log, and the failure reads as "networking is flaky" rather than as a protocol
 * error. The server-side test cannot see any of them, because the record it produces is
 * correct in isolation — it is only wrong in the hands of the receiver.
 *
 * So these tests drive the real server encoder and the real client merge, and assert on the
 * ENTITY afterwards. The entity is the only place a wrong answer is visible.
 */

/**
 * A replicated instance, built through the real `MetadataStore`.
 *
 * Going through the store rather than stubbing `applyReplicatedState` is the point: the real
 * function filters on `@Replicated` metadata and keys off `hasOwnProperty`, so a hand-rolled
 * double would test a different function than the one that ships — and "an omitted field writes
 * nothing" is precisely the property under test.
 */
class ReplicatedProbe {
  health = 100;
  name = 'Hero';
  isBot = false;
}

MetadataStore.registerProperty(ReplicatedProbe.name, 'health', { replicated: true });
MetadataStore.registerProperty(ReplicatedProbe.name, 'name', { replicated: true });
MetadataStore.registerProperty(ReplicatedProbe.name, 'isBot', { replicated: true });

function replicatedInstance(): ReplicatedProbe {
  return new ReplicatedProbe();
}

/**
 * Run one server broadcast and return the wire payload, exactly as
 * `test/server/SnapshotBroadcast.test.ts` does — so the bytes these tests assert on are the
 * bytes the server really emits.
 */
function broadcastOnce(
  entity: Record<string, unknown>,
  snapshots: Map<string, Map<string, Record<string, unknown>>>,
  relevanceRadius = 0,
): Array<Record<string, unknown>> {
  const sent: Array<{ payload: string }> = [];
  broadcastWorldDelta({
    tick: 1,
    timestamp: 1000,
    round: null,
    events: [],
    players: [{ id: 'player-1', position: { x: 0, y: 0, z: 0 } }],
    entities: [entity] as never,
    snapshots,
    snapshotDiagnostics: createInitialSnapshotDiagnostics(),
    relevanceRadius,
    canSendToPlayer: () => true,
    sendToPlayer: (_player, payload) => { sent.push({ payload: String(payload) }); },
    lastProcessedInputSeqForPlayer: () => 0,
    lastProcessedInputTickForPlayer: () => 0,
    cloneStatusMovementModifier: (modifier) => modifier,
    statusMovementModifiersEqual: () => true,
  });
  return JSON.parse(sent[0].payload).entities;
}

/**
 * The client half of `_toForcedNetworkSnapshot`, reproduced rather than called.
 *
 * `MultiplayerClient` is a 2500-line class whose constructor owns a WebSocket, so calling the
 * private method would mean standing up the whole transport. What is reproduced here is the
 * four lines that actually decide the outcome: the position filter, the transform shape, and the
 * presence-tested `replicated` object. If that method changes shape, this reproduction is the
 * thing that goes stale — which is the honest cost of not standing up a socket, and the reason
 * the assertions below are about the ENTITY rather than about the reproduction.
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
    transform: { position: record.position as { x: number; y: number; z: number }, rotation: record.rotation as { x: number; y: number; z: number } | undefined },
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
  };
}

describe('entity delta, server encoding through to the client merge', () => {
  // Without this the delta path is OFF and every record is full — which makes the assertions
  // below pass, or fail, for entirely the wrong reason. It bit this file once already: an
  // assertion that an unchanged field is omitted reported a full record, which read like a
  // `computeDelta` bug and was actually the flag.
  //
  // 2026-10-11: the SNAPSHOT_BINARY default flipped to ON. Setting the delta flag
  // alone therefore also produces binary payloads, and these assertions parse the
  // message as JSON to reach the entity records. So binary is forced off here:
  // this file is about the delta ENCODING round-tripping through the client merge,
  // not about the wire format. The wire format is pinned in
  // test/server/SnapshotFlagDefaults.test.ts.
  //
  // The flags are read per broadcast call, not at module load, which is what lets a
  // `beforeEach` set them at all. That is deliberate — see the note on
  // `binarySnapshotsOn()` in SnapshotBroadcast.ts.
  beforeEach(() => {
    process.env.SNAPSHOT_ENTITY_DELTA = '1';
    process.env.SNAPSHOT_BINARY = '0';
  });

  afterEach(() => {
    delete process.env.SNAPSHOT_ENTITY_DELTA;
    delete process.env.SNAPSHOT_BINARY;
  });

  it('applies a position-only delta without deleting, zeroing or un-rotating the entity', () => {
    const snapshots = new Map<string, Map<string, Record<string, unknown>>>();
    const replication = new ReplicationSystem();
    const entity = new Entity('player-1', 'player', {
      position: { x: 1, y: 0, z: 2 },
      rotation: { x: 0, y: 0.785, z: 0 },
    });
    const instance = replicatedInstance();
    (instance as { health: number }).health = 80;
    (instance as { name: string }).name = 'Hero';
    const destroyed: string[] = [];
    replication.init({ entityManager: { destroyEntity: (e: Entity) => destroyed.push(e.id) } } as never);
    replication.registerBinding('player-1', { entity, instance, velocityProvider: () => ({ x: 0, y: 0, z: 0 }) });

    // Frame 1 is always full: the client has to learn the entity exists.
    const first = broadcastOnce(mob(), snapshots);
    expect(first[0]).toMatchObject({ health: 80, name: 'Hero' });
    replication.applySnapshots([toNetworkSnapshot(first[0], 1) as never]);

    // Frames 2 and 3 change nothing the delta omits. The entity moved, so position rides along.
    for (const tick of [2, 3]) {
      const record = broadcastOnce(mob({ position: { x: 4 + tick, y: 0, z: 2 } }), snapshots)[0];
      replication.applySnapshots([toNetworkSnapshot(record, tick) as never]);
    }

    // 1. NOT DELETED. This is the whole reason position is mandatory on every record: a record
    //    without one is filtered out and then read as absent by `cleanupRemovedEntities`.
    expect(destroyed).toEqual([]);
    expect(replication.hasBinding('player-1')).toBe(true);

    // 2. POSITION UPDATED — the one field the delta is required to carry.
    expect(entity.getPosition().x).toBe(7);

    // 3. ROTATION PRESERVED, not coerced to zero yaw. The record omits rotation, and
    //    `applySnapshot` falls back to the current value instead of treating absence as zero.
    expect(entity.getRotation().y).toBe(0.785);

    // 4. REPLICATED STATE PRESERVED. `applyReplicatedState` keys off `hasOwnProperty`, and the
    //    client forwards scalars by presence test, so an omitted field writes nothing. A
    //    forwarded default here would reset health to full 60 times a second.
    expect((instance as { health: number }).health).toBe(80);
    expect((instance as { name: string }).name).toBe('Hero');
  });

  it('still applies the fields a delta does carry', () => {
    const snapshots = new Map<string, Map<string, Record<string, unknown>>>();
    const replication = new ReplicationSystem();
    const entity = new Entity('player-1', 'player', {
      position: { x: 1, y: 0, z: 2 },
      rotation: { x: 0, y: 0.785, z: 0 },
    });
    const instance = replicatedInstance();
    (instance as { health: number }).health = 80;
    replication.init({ entityManager: { destroyEntity: () => {} } } as never);
    replication.registerBinding('player-1', { entity, instance, velocityProvider: () => ({ x: 0, y: 0, z: 0 }) });

    broadcastOnce(mob(), snapshots);
    replication.applySnapshots([toNetworkSnapshot(broadcastOnce(mob(), snapshots)[0], 1) as never]);

    // Health falls and the entity turns: the two fields the delta is allowed to omit are the
    // ones that did NOT change, so a correct delta carries exactly these and nothing else.
    const changed = broadcastOnce(mob({ health: 12, position: { x: 9, y: 0, z: 2 } }), snapshots)[0];
    expect(changed.health).toBe(12);
    expect(changed.name).toBeUndefined();

    replication.applySnapshots([toNetworkSnapshot(changed, 2) as never]);

    expect((instance as { health: number }).health).toBe(12);
    expect(entity.getPosition().x).toBe(9);
    // Rotation did not change, so it is absent from the record and must survive.
    expect(entity.getRotation().y).toBe(0.785);
  });

  it('keeps a completely idle, stationary entity alive across frames', () => {
    // THE case the mandatory position exists for, and the one a moving entity hides.
    //
    // If the entity moves, `computeDelta` puts a position in the record by itself, so dropping
    // the mandatory one still looks fine. The bug only bites when NOTHING changed: the delta is
    // empty, the record carries a bare `{ id }`, the client filter drops it, and
    // `cleanupRemovedEntities` reads the absence as a despawn — an idle mob or a stationary
    // prop blinking out of existence 60 times a second.
    //
    // Sabotaging the server's `position:` proved this: the tests below that move the entity kept
    // passing, and only this one went red.
    const snapshots = new Map<string, Map<string, Record<string, unknown>>>();
    const replication = new ReplicationSystem();
    const entity = new Entity('prop-1', 'prop', { position: { x: 5, y: 0, z: 5 }, rotation: { x: 0, y: 1.2, z: 0 } });
    const instance = replicatedInstance();
    const destroyed: string[] = [];
    replication.init({ entityManager: { destroyEntity: (e: Entity) => destroyed.push(e.id) } } as never);
    replication.registerBinding('prop-1', { entity, instance });

    const prop = { id: 'prop-1', type: 'prop', position: { x: 5, y: 0, z: 5 }, rotation: { x: 0, y: 1.2, z: 0 }, health: 100, name: 'Crate' };
    // A generous relevance radius, because a non-player entity is distance-culled and the
    // player sits at the origin. With the default of 0 the prop is filtered out and the test
    // would assert on an empty snapshot — which is a different bug, and a silent one.
    broadcastOnce(prop, snapshots, 100);
    replication.applySnapshots([toNetworkSnapshot(broadcastOnce(prop, snapshots, 100)[0], 1) as never]);

    for (let tick = 2; tick <= 6; tick += 1) {
      // Byte-identical to the previous frame: nothing moved, nothing changed.
      const record = broadcastOnce(prop, snapshots, 100)[0];

      // The wire record is nearly empty AND still carries a position.
      expect(Object.keys(record).length).toBeLessThanOrEqual(2);
      expect(record).toHaveProperty('position');

      replication.applySnapshots([toNetworkSnapshot(record, tick) as never]);

      expect(destroyed, `tick ${tick} despawned an idle entity`).toEqual([]);
      expect(replication.hasBinding('prop-1')).toBe(true);
    }

    expect(entity.getRotation().y).toBe(1.2);
    expect((instance as { health: number }).health).toBe(100);
  });

  it('deletes an entity the server genuinely stopped sending', () => {
    // The control case. Without it, "no entities were destroyed" above would also be satisfied
    // by a `cleanupRemovedEntities` that never deletes anything — which is the opposite failure.
    const snapshots = new Map<string, Map<string, Record<string, unknown>>>();
    const replication = new ReplicationSystem();
    const gone = new Entity('player-1', 'player', { position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 } });
    const kept = new Entity('player-2', 'player', { position: { x: 3, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 } });
    const destroyed: string[] = [];
    replication.init({ entityManager: { destroyEntity: (e: Entity) => destroyed.push(e.id) } } as never);
    replication.registerBinding('player-1', { entity: gone, instance: replicatedInstance() });
    replication.registerBinding('player-2', { entity: kept, instance: replicatedInstance() });

    replication.applySnapshots([
      toNetworkSnapshot({ id: 'player-1', position: { x: 1, y: 0, z: 2 } }, 1) as never,
      toNetworkSnapshot({ id: 'player-2', position: { x: 3, y: 0, z: 2 } }, 1) as never,
    ]);
    expect(destroyed).toEqual([]);

    // Only player-2 this time. player-1 is absent, so it must go — that is what makes the
    // "present but nearly empty" record in the first test meaningful rather than vacuous.
    replication.applySnapshots([toNetworkSnapshot({ id: 'player-2', position: { x: 3, y: 0, z: 2 } }, 2) as never]);

    expect(destroyed).toEqual(['player-1']);
    expect(replication.hasBinding('player-2')).toBe(true);
  });

  it('drops a record with no position before it can be read as a deletion', () => {
    // The client filter, isolated. A record without a position must not survive the filter,
    // because surviving it would carry an undefined transform into `setTransform`.
    const record: { id: string; health: number; position?: unknown } = { id: 'player-1', health: 80 };
    const filtered = [record].filter((entity) => entity.position);
    expect(filtered).toHaveLength(0);
  });

  it('treats a first-seen entity as unchanged-but-present rather than as new state', () => {
    // `computeDelta` with no baseline returns the whole record, which is what makes frame 1 a
    // genuine full. If that ever became `{...curr}` minus the unchanged fields, frame 1 would
    // teach the client an entity with no health and the merge would have nothing to apply.
    const full = computeDelta(mob() as never, undefined, () => true);
    expect(full).toMatchObject({ health: 80, name: 'Hero' });
  });
});