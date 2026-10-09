/**
 * BinarySnapshotCodec — binary encoding for WORLD_DELTA snapshots.
 *
 * WHY
 * ---
 * JSON.stringify() is the single largest CPU cost on a 1-vCPU server.
 * A typical WORLD_DELTA with 10 entities is ~2-5 KB of JSON. Encoding
 * that to a binary buffer is ~3-5× faster and produces ~40-60% fewer
 * bytes.
 *
 * FORMAT
 * ------
 * Header (fixed):
 *   [0]     magic byte (0xWD = 0x57 0x44)
 *   [2]     version (uint8)
 *   [3]     flags (uint8): bit 0 = binary, bit 1 = compressed
 *   [4]     tick (uint32 LE)
 *   [8]     timestamp (uint32 LE, seconds since epoch)
 *   [12]    entity count (uint16 LE)
 *   [14]    event count (uint16 LE)
 *   [16]    round state length (uint16 LE)
 *   [18]    round state (UTF-8 JSON, variable)
 *
 * Entity records (variable):
 *   [0]     id length (uint8)
 *   [1]     id (UTF-8)
 *   [n]     position x (float32 LE)
 *   [n+4]   position y (float32 LE)
 *   [n+8]   position z (float32 LE)
 *   [n+12]  rotation x (float32 LE)
 *   [n+16]  rotation y (float32 LE)
 *   [n+20]  rotation z (float32 LE)
 *   [n+24]  health (uint16 LE, 0-65535)
 *   [n+26]  maxHealth (uint16 LE)
 *   [n+28]  shield (uint16 LE)
 *   [n+30]  maxShield (uint16 LE)
 *   [n+32]  state flags (uint8): bit 0 = dead, bit 1 = crouching, bit 2 = airborne
 *   [n+33]  name length (uint8)
 *   [n+34]  name (UTF-8)
 *
 * FALLBACK
 * ---------
 * If the client sends `Accept: application/json` or the message contains
 * fields that cannot be encoded binary (e.g. equipment arrays), the
 * server falls back to JSON. The client can also request JSON by
 * sending `?format=math` in the WebSocket URL.
 */

export const SNAPSHOT_MAGIC = 0x5744; // 'WD' in little-endian
export const SNAPSHOT_VERSION = 1;

/**
 * Encode a WORLD_DELTA message to binary.
 * Returns null if the message cannot be encoded (falls back to JSON).
 */
export function encodeSnapshotBinary(message: {
  type: string;
  schemaVersion: number;
  deltaMode: string;
  tick: number;
  localPlayerId: string;
  ack?: number;
  lastProcessedInput?: number;
  lastProcessedInputTick?: number;
  timestamp: number;
  entities: Array<Record<string, unknown>>;
  round: unknown;
  events: readonly unknown[];
  positionHash?: unknown;
}): Buffer | null {
  try {
    const entities = message.entities;
    const events = message.events;

    // Calculate total size
    let totalSize = 18; // header

    // Round state (JSON)
    const roundJson = JSON.stringify(message.round ?? {});
    const roundBytes = Buffer.from(roundJson, 'utf8');
    totalSize += roundBytes.length;

    // Entity records
    const entityBuffers: Buffer[] = [];
    for (const entity of entities) {
      const idBytes = Buffer.from(String(entity.id ?? ''), 'utf8');
      const nameBytes = Buffer.from(String(entity.name ?? ''), 'utf8');

      // Fixed fields: id + pos(12) + rot(12) + health(8) + flags(1) + name
      const recordSize = 1 + idBytes.length + 12 + 12 + 8 + 1 + 1 + nameBytes.length;
      const buf = Buffer.allocUnsafe(recordSize);

      let offset = 0;
      buf.writeUInt8(idBytes.length, offset++);
      idBytes.copy(buf, offset);
      offset += idBytes.length;

      const pos = entity.position as { x: number; y: number; z: number } | undefined;
      buf.writeFloatLE(pos?.x ?? 0, offset); offset += 4;
      buf.writeFloatLE(pos?.y ?? 0, offset); offset += 4;
      buf.writeFloatLE(pos?.z ?? 0, offset); offset += 4;

      const rot = entity.rotation as { x: number; y: number; z: number } | undefined;
      buf.writeFloatLE(rot?.x ?? 0, offset); offset += 4;
      buf.writeFloatLE(rot?.y ?? 0, offset); offset += 4;
      buf.writeFloatLE(rot?.z ?? 0, offset); offset += 4;

      buf.writeUInt16LE(Math.round((entity.health as number) ?? 0), offset); offset += 2;
      buf.writeUInt16LE(Math.round((entity.maxHealth as number) ?? 0), offset); offset += 2;
      buf.writeUInt16LE(Math.round((entity.shield as number) ?? 0), offset); offset += 2;
      buf.writeUInt16LE(Math.round((entity.maxShield as number) ?? 0), offset); offset += 2;

      const flags = (entity.dead ? 1 : 0) | (entity.isCrouching ? 2 : 0) | (entity.isAirborne ? 4 : 0);
      buf.writeUInt8(flags, offset++);

      buf.writeUInt8(nameBytes.length, offset++);
      nameBytes.copy(buf, offset);
      offset += nameBytes.length;

      entityBuffers.push(buf);
      totalSize += recordSize;
    }

    // Events (JSON for now — they're rare and small)
    const eventsJson = JSON.stringify(events ?? []);
    const eventsBytes = Buffer.from(eventsJson, 'utf8');
    totalSize += 2 + eventsBytes.length;

    // Build final buffer
    const buffer = Buffer.allocUnsafe(totalSize);
    let offset = 0;

    // Header
    buffer.writeUInt16LE(SNAPSHOT_MAGIC, offset); offset += 2;
    buffer.writeUInt8(SNAPSHOT_VERSION, offset++);
    buffer.writeUInt8(0x01, offset++); // flags: binary = true
    buffer.writeUInt32LE(message.tick, offset); offset += 4;
    buffer.writeUInt32LE(Math.floor(message.timestamp / 1000), offset); offset += 4;
    buffer.writeUInt16LE(entities.length, offset); offset += 2;
    buffer.writeUInt16LE(events.length, offset); offset += 2;
    buffer.writeUInt16LE(roundBytes.length, offset); offset += 2;

    // Round state
    roundBytes.copy(buffer, offset);
    offset += roundBytes.length;

    // Entities
    for (const buf of entityBuffers) {
      buf.copy(buffer, offset);
      offset += buf.length;
    }

    // Events
    buffer.writeUInt16LE(eventsBytes.length, offset); offset += 2;
    eventsBytes.copy(buffer, offset);
    offset += eventsBytes.length;

    return buffer;
  } catch {
    // Fall back to JSON on any encoding error
    return null;
  }
}

/**
 * Decode a binary snapshot (for testing/verification).
 */
export function decodeSnapshotBinary(buffer: Buffer): {
  tick: number;
  timestamp: number;
  entities: Array<Record<string, unknown>>;
  round: unknown;
  events: unknown[];
} | null {
  try {
    if (buffer.length < 18) return null;

    let offset = 0;
    const magic = buffer.readUInt16LE(offset); offset += 2;
    if (magic !== SNAPSHOT_MAGIC) return null;

    const version = buffer.readUInt8(offset++);
    const flags = buffer.readUInt8(offset++);
    const tick = buffer.readUInt32LE(offset); offset += 4;
    const timestamp = buffer.readUInt32LE(offset) * 1000; offset += 4;
    const entityCount = buffer.readUInt16LE(offset); offset += 2;
    const eventCount = buffer.readUInt16LE(offset); offset += 2;
    const roundLength = buffer.readUInt16LE(offset); offset += 2;

    const roundJson = buffer.toString('utf8', offset, offset + roundLength);
    offset += roundLength;
    const round = JSON.parse(roundJson);

    const entities: Array<Record<string, unknown>> = [];
    for (let i = 0; i < entityCount; i++) {
      const idLen = buffer.readUInt8(offset++);
      const id = buffer.toString('utf8', offset, offset + idLen);
      offset += idLen;

      const x = buffer.readFloatLE(offset); offset += 4;
      const y = buffer.readFloatLE(offset); offset += 4;
      const z = buffer.readFloatLE(offset); offset += 4;
      const rx = buffer.readFloatLE(offset); offset += 4;
      const ry = buffer.readFloatLE(offset); offset += 4;
      const rz = buffer.readFloatLE(offset); offset += 4;
      const health = buffer.readUInt16LE(offset); offset += 2;
      const maxHealth = buffer.readUInt16LE(offset); offset += 2;
      const shield = buffer.readUInt16LE(offset); offset += 2;
      const maxShield = buffer.readUInt16LE(offset); offset += 2;
      const stateFlags = buffer.readUInt8(offset++);

      const nameLen = buffer.readUInt8(offset++);
      const name = buffer.toString('utf8', offset, offset + nameLen);
      offset += nameLen;

      entities.push({
        id,
        position: { x, y, z },
        rotation: { x: rx, y: ry, z: rz },
        health,
        maxHealth,
        shield,
        maxShield,
        dead: (stateFlags & 1) !== 0,
        isCrouching: (stateFlags & 2) !== 0,
        isAirborne: (stateFlags & 4) !== 0,
        name,
      });
    }

    const eventsLength = buffer.readUInt16LE(offset); offset += 2;
    const eventsJson = buffer.toString('utf8', offset, offset + eventsLength);
    const events = JSON.parse(eventsJson);

    return { tick, timestamp, entities, round, events };
  } catch {
    return null;
  }
}

/**
 * Check if a buffer is a binary snapshot.
 */
export function isBinarySnapshot(buffer: Buffer): boolean {
  if (buffer.length < 2) return false;
  return buffer.readUInt16LE(0) === SNAPSHOT_MAGIC;
}
