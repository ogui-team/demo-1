import { describe, expect, it } from 'vitest';
import {
  SNAPSHOT_MAGIC,
  SNAPSHOT_VERSION,
  decodeSnapshotBinary,
  encodeSnapshotBinary,
  isBinarySnapshot,
  type SnapshotBinaryMessage,
} from '@shared/contracts';

/**
 * The binary WORLD_DELTA codec — the server half lived as a
 * Node-`Buffer` spike with no consumer (`SNAPSHOT_BINARY=1` shipped
 * frames that arrived as "[object ArrayBuffer]" and died in
 * `JSON.parse`), the client half did not exist, and the gate docblock
 * said as much. This suite is the proof that both halves now speak one
 * format: encode on the server side, decode on the client side, same
 * message object.
 *
 * The properties that matter, in the order they can break:
 *
 *   1. ROUND-TRIP — a decoded message equals the message the JSON path
 *      would have produced, field for field. "Binary is smaller" is
 *      worthless if the decoded object differs by one field.
 *   2. COMPLETENESS — an entity the format cannot carry losslessly
 *      makes the WHOLE message fall back to JSON. A format that
 *      silently dropped a field would be a data-loss bug no client
 *      could localise, which is the failure class this repo has
 *      already paid for repeatedly.
 *   3. PRESENCE PER FIELD — every optional field round-trips
 *      independently, and a sparse record decodes to exactly itself.
 *      The first draft of this codec re-derived 0x01..0x80 per
 *      presence byte, which made `hasMaxHealth` and `hasLevel` the
 *      same bit and the decoder read the wrong field; the per-field
 *      loop below is the canary for that class of bug.
 *   4. HOSTILE INPUT — decode is bounds-checked: a truncated frame, a
 *      foreign buffer and a wrong version all return null rather
 *      than throwing or returning garbage, because this buffer
 *      arrives off a socket.
 */

function makeMessage(overrides: Partial<SnapshotBinaryMessage> = {}): SnapshotBinaryMessage {
  return {
    type: 'WORLD_DELTA',
    schemaVersion: 2,
    deltaMode: 'sparse-entity-delta-v1',
    tick: 1234,
    localPlayerId: 'usr_local_player',
    ack: 42,
    lastProcessedInput: 43,
    lastProcessedInputTick: 44,
    timestamp: 1_700_000_123_000,
    entities: [
      {
        id: 'usr_local_player',
        type: 'player',
        name: 'Kestrel',
        position: { x: 12.5, y: 1.75, z: -8.25 },
        rotation: { x: 0, y: 1.5, z: 0 },
        velocity: { x: 3.5, y: 0, z: -0.25 },
        health: 87,
        maxHealth: 100,
        shield: 5,
        maxShield: 50,
        mana: 12,
        maxMana: 20,
        dead: false,
        isCrouching: true,
        isAirborne: false,
        isGrounded: true,
        state: 'chasing',
        kills: 3,
        deaths: 1,
        level: 7,
        exp: 123456,
        skillCredits: 2,
        skills: { fire: 1, frost: 0 },
      },
    ],
    round: { status: 'active', score: [1, 2] },
    events: [{ type: 'explosion', x: 1 }],
    positionHash: 'abc123def456',
    ...overrides,
  };
}

describe('SnapshotBinaryCodec', () => {
  it('round-trips a full message through both halves', () => {
    const encoded = encodeSnapshotBinary(makeMessage());
    expect(encoded).not.toBeNull();
    const decoded = decodeSnapshotBinary(encoded!);

    expect(decoded).not.toBeNull();
    expect(decoded!.type).toBe('WORLD_DELTA');
    expect(decoded!.schemaVersion).toBe(2);
    expect(decoded!.deltaMode).toBe('sparse-entity-delta-v1');
    expect(decoded!.tick).toBe(1234);
    expect(decoded!.localPlayerId).toBe('usr_local_player');
    expect(decoded!.ack).toBe(42);
    expect(decoded!.lastProcessedInput).toBe(43);
    expect(decoded!.lastProcessedInputTick).toBe(44);
    // Seconds on the wire, milliseconds out — uint32 cannot hold epoch ms.
    expect(decoded!.timestamp).toBe(1_700_000_123_000);
    expect(decoded!.round).toEqual({ status: 'active', score: [1, 2] });
    expect(decoded!.events).toEqual([{ type: 'explosion', x: 1 }]);
    expect(decoded!.positionHash).toBe('abc123def456');

    const entity = decoded!.entities[0];
    // The false booleans come back ABSENT, not as `false`: a presence bit
    // set means true, and absent/false are equivalent to every consumer
    // that reads them (`entity.dead ? …`). Everything else round-trips
    // bit for bit, which is why the fixture uses float32-exact values.
    expect(entity).toEqual({
      id: 'usr_local_player',
      type: 'player',
      name: 'Kestrel',
      position: { x: 12.5, y: 1.75, z: -8.25 },
      rotation: { x: 0, y: 1.5, z: 0 },
      velocity: { x: 3.5, y: 0, z: -0.25 },
      health: 87,
      maxHealth: 100,
      shield: 5,
      maxShield: 50,
      mana: 12,
      maxMana: 20,
      isCrouching: true,
      isGrounded: true,
      state: 'chasing',
      kills: 3,
      deaths: 1,
      level: 7,
      exp: 123456,
      skillCredits: 2,
      skills: { fire: 1, frost: 0 },
    });
  });

  it('omits positionHash from the decoded message when it is absent', () => {
    const encoded = encodeSnapshotBinary(makeMessage({ positionHash: undefined }));
    const decoded = decodeSnapshotBinary(encoded!);
    expect(decoded).not.toBeNull();
    expect('positionHash' in decoded!).toBe(false);
  });

  it('round-trips a sparse delta record to exactly itself', () => {
    // The Punkt-25 encoding for an unchanged entity. The decoded record
    // must not grow phantom keys: a `type: ''` or a zero rotation would
    // change how consumers branch on it.
    const encoded = encodeSnapshotBinary(
      makeMessage({
        entities: [
          { id: 'prop_001', position: { x: 1, y: 2, z: 3 } },
          { id: 'prop_002', position: { x: -4, y: 5.5, z: 6 } },
        ],
      }),
    );
    const decoded = decodeSnapshotBinary(encoded!);
    expect(decoded).not.toBeNull();
    expect(decoded!.entities).toEqual([
      { id: 'prop_001', position: { x: 1, y: 2, z: 3 } },
      { id: 'prop_002', position: { x: -4, y: 5.5, z: 6 } },
    ]);
    expect(Object.keys(decoded!.entities[0]).sort()).toEqual(['id', 'position']);
  });

  it('round-trips every optional field independently', () => {
    // One field at a time: a presence bit that collides with another
    // field's bit shows up here as a field appearing when it was never
    // sent, or as the sent field coming back wrong.
    const cases: Array<Record<string, unknown>> = [
      { type: 'player' },
      { name: 'Kestrel' },
      { velocity: { x: 1, y: 2, z: 3 } },
      { rotation: { x: 4, y: 5, z: 6 } },
      { health: 87 },
      { maxHealth: 100 },
      { shield: 5 },
      { maxShield: 50 },
      { mana: 12 },
      { maxMana: 20 },
      { state: 'chasing' },
      { kills: 3 },
      { deaths: 1 },
      { level: 7 },
      { exp: 123456 },
      { skillCredits: 2 },
      { skills: { fire: 1, frost: 0 } },
      { dead: true },
      { isCrouching: true },
      { isAirborne: true },
      { isGrounded: true },
    ];

    for (const field of cases) {
      const entity = { id: 'e1', position: { x: 0, y: 0, z: 0 }, ...field };
      const encoded = encodeSnapshotBinary(makeMessage({ entities: [entity] }));
      expect(encoded, `encode failed for ${JSON.stringify(field)}`).not.toBeNull();
      const decoded = decodeSnapshotBinary(encoded!);
      expect(decoded, `decode failed for ${JSON.stringify(field)}`).not.toBeNull();
      expect(decoded!.entities[0], `field mismatch for ${JSON.stringify(field)}`).toEqual(entity);
    }
  });

  it('boolean presence flags decode as true only when set', () => {
    const encoded = encodeSnapshotBinary(
      makeMessage({ entities: [{ id: 'e1', position: { x: 0, y: 0, z: 0 } }] }),
    );
    const decoded = decodeSnapshotBinary(encoded!);
    const entity = decoded!.entities[0];
    expect('dead' in entity).toBe(false);
    expect('isCrouching' in entity).toBe(false);
    expect('isAirborne' in entity).toBe(false);
    expect('isGrounded' in entity).toBe(false);
  });

  it('falls back to JSON when an entity carries a key the format cannot carry', () => {
    const encoded = encodeSnapshotBinary(
      makeMessage({
        entities: [
          {
            id: 'e1',
            position: { x: 0, y: 0, z: 0 },
            // Two real fields the wire entity carries (see the server's
            // `SnapshotEntity`): both make the record unencodable.
            equipment: ['pistol'],
            statusMovementModifier: { kind: 'stunned' },
          },
        ],
      }),
    );
    expect(encoded).toBeNull();
  });

  it('falls back to JSON for a malformed record rather than encoding it partially', () => {
    expect(
      encodeSnapshotBinary(
        makeMessage({ entities: [{ id: 'e1', position: { x: Number.NaN, y: 0, z: 0 } }] }),
      ),
    ).toBeNull();
    expect(
      encodeSnapshotBinary(
        makeMessage({ entities: [{ id: 'e1', position: { x: 0, y: 0, z: 0 }, health: -5 }] }),
      ),
    ).toBeNull();
    expect(
      encodeSnapshotBinary(
        makeMessage({ entities: [{ id: 'e1', position: { x: 0, y: 0, z: 0 }, type: 42 as unknown as string }] }),
      ),
    ).toBeNull();
    const withoutId = [{ position: { x: 0, y: 0, z: 0 } }] as unknown as Array<Record<string, unknown>>;
    expect(encodeSnapshotBinary(makeMessage({ entities: withoutId }))).toBeNull();
  });

  it('recognises its own frames and nothing else', () => {
    const encoded = encodeSnapshotBinary(makeMessage())!;
    expect(isBinarySnapshot(encoded)).toBe(true);
    expect(isBinarySnapshot(new Uint8Array([0x7b, 0x22]))).toBe(false); // '{'
    expect(isBinarySnapshot(new Uint8Array([0x44]))).toBe(false); // too short
  });

  it('lays out the header exactly as documented', () => {
    const encoded = encodeSnapshotBinary(makeMessage({ tick: 0x01020304 }))!;
    expect(encoded[0]).toBe(0x44); // magic low byte, 'D'
    expect(encoded[1]).toBe(0x57); // magic high byte, 'W'
    expect(encoded[2]).toBe(SNAPSHOT_VERSION);
    expect(encoded[3]).toBe(0x01);
    const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    expect(view.getUint32(4, true)).toBe(0x01020304);
  });

  it('rejects foreign, version-mismatched and truncated buffers', () => {
    const encoded = encodeSnapshotBinary(makeMessage())!;

    const wrongVersion = encoded.slice();
    wrongVersion[2] = 99;
    expect(decodeSnapshotBinary(wrongVersion)).toBeNull();

    const wrongMagic = encoded.slice();
    wrongMagic[0] = 0x00;
    expect(decodeSnapshotBinary(wrongMagic)).toBeNull();

    expect(decodeSnapshotBinary(encoded.slice(0, 11))).toBeNull();
    expect(decodeSnapshotBinary(encoded.slice(0, encoded.length - 5))).toBeNull();
    expect(decodeSnapshotBinary(new Uint8Array([0x44, 0x57]))).toBeNull();

    // Plain JSON text — what a JSON-path frame looks like.
    const json = new TextEncoder().encode('{"type":"WORLD_DELTA","entities":[]}');
    expect(decodeSnapshotBinary(json)).toBeNull();
  });

  it('is deterministic: identical inputs produce identical bytes', () => {
    const first = encodeSnapshotBinary(makeMessage());
    const second = encodeSnapshotBinary(makeMessage());
    expect(first).not.toBeNull();
    expect(Array.from(first!)).toEqual(Array.from(second!));
  });

  it('is smaller than JSON for a sparse-delta scene', () => {
    // The format's stated value: ~40-60% fewer bytes on the records it
    // CAN carry. A scene where every entity is a full record falls back
    // to JSON by the completeness guard, and earns nothing — which is
    // the honest shape of this increment, not a defect.
    const entities = Array.from({ length: 64 }, (_, index) => ({
      id: `prop_${index}`,
      position: { x: index * 2.5, y: 0, z: -index },
    }));
    const message = makeMessage({ entities });
    const binary = encodeSnapshotBinary(message)!;
    const json = new TextEncoder().encode(JSON.stringify(message));

    expect(binary.length).toBeLessThan(json.length);
  });

  it('round-trips an empty-world heartbeat', () => {
    const encoded = encodeSnapshotBinary(
      makeMessage({ entities: [], events: [], round: {} }),
    );
    const decoded = decodeSnapshotBinary(encoded!);
    expect(decoded).not.toBeNull();
    expect(decoded!.entities).toEqual([]);
    expect(decoded!.events).toEqual([]);
    expect(decoded!.round).toEqual({});
  });
});
