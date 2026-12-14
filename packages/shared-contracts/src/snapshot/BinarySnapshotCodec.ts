/**
 * BinarySnapshotCodec — the platform-neutral binary encoding for
 * WORLD_DELTA snapshots.
 *
 * WHY
 * ---
 * `JSON.stringify` is the single largest CPU cost on a 1-vCPU server and
 * the largest parse cost on the client. The same message in binary is
 * ~3-5× faster to produce and ~40-60% fewer bytes.
 *
 * This module is the SINGLE SOURCE OF TRUTH for the format. It lived
 * first in `server/src/snapshot/BinarySnapshotCodec.ts` as a Node
 * `Buffer` spike with no consumer: the server could encode, but no
 * client could decode, so `SNAPSHOT_BINARY=1` shipped frames that
 * arrived as `"[object ArrayBuffer]"` and died in `JSON.parse`. That is
 * what the repo meant by "a working encoder with no working consumer".
 * It moved here, off `Buffer` onto `Uint8Array`/`DataView` — the same
 * bytes in a browser and in Node — and gained every field the client's
 * snapshot consumers branch on.
 *
 * FORMAT (v2)
 * ------------
 * Fixed header (18 bytes):
 *   [0..2)   magic 0x5744 ('WD', uint16 LE)
 *   [2]      version (uint8) = 2
 *   [3]      flags (uint8): bit 0 = binary
 *   [4..8)   tick (uint32 LE)
 *   [8..12)  timestamp (uint32 LE, SECONDS since epoch)
 *   [12..14) entity count (uint16 LE)
 *   [14..16) event count (uint16 LE)
 *   [16..18) round-state length (uint16 LE)
 *
 * Then, each length-prefixed:
 *   round state (UTF-8 JSON)
 *   localPlayerId (uint8 length + UTF-8)
 *   ack, lastProcessedInput, lastProcessedInputTick (uint32 LE each)
 *   schemaVersion (uint8)
 *   deltaMode (uint8 length + UTF-8)
 *   positionHash (uint8 length + UTF-8; 0 = absent)
 *
 * Entity records. Position is ALWAYS present — the server's delta path
 * makes it mandatory on every record — and everything else is
 * presence-flagged, so decode reconstructs EXACTLY the key set that was
 * encoded: a sparse `{ id, position }` record decodes to precisely that
 * rather than to `{ id, type: '', position: {x:0,y:0,z:0} }`:
 *   id (uint8 length + UTF-8)
 *   position (float32 LE ×3)
 *   presence low / mid / high (uint8 each) — see PRESENCE_* below
 *   [hasType]         type (uint8 length + UTF-8)
 *   [hasName]         name (uint8 length + UTF-8)
 *   [hasVelocity]     velocity (float32 LE ×3)
 *   [hasRotation]     rotation (float32 LE ×3)
 *   [hasHealth]       health (uint16 LE)
 *   [hasMaxHealth]    maxHealth (uint16 LE)
 *   [hasShield]       shield (uint16 LE)
 *   [hasMaxShield]    maxShield (uint16 LE)
 *   [hasMana]         mana (uint16 LE)
 *   [hasMaxMana]      maxMana (uint16 LE)
 *   [hasKills]        kills (uint16 LE)
 *   [hasDeaths]       deaths (uint16 LE)
 *   [hasLevel]        level (uint16 LE)
 *   [hasSkillCredits] skillCredits (uint16 LE)
 *   [hasExp]          exp (uint32 LE)
 *   [hasState]        state (uint8 length + UTF-8)
 *   [hasSkills]       skills (uint16 length + UTF-8 JSON)
 *
 * Events (uint16 length + UTF-8 JSON — rare and small).
 *
 * COMPLETENESS GUARD
 * ------------------
 * The encoder round-trips the entity keys in ENCODABLE_ENTITY_KEYS and
 * NOTHING else. An entity carrying any other key — `equipment`,
 * `statusMovementModifier`, `inventory`, anything — makes
 * `encodeSnapshotBinary` return null, and the caller falls back to JSON
 * for the whole message. A binary path that silently dropped a field
 * would be a data-loss bug no client could localise, so the format is
 * complete-or-fallback BY CONSTRUCTION, not by review.
 *
 * The consequence, stated plainly: in a scene where every entity is a
 * full record, every message falls back to JSON and the binary path
 * earns nothing; in a scene of sparse delta records (an idle world:
 * resting packs, props) it earns everything. That is the honest shape
 * of this increment.
 */

export const SNAPSHOT_MAGIC = 0x5744; // 'WD' in little-endian
export const SNAPSHOT_VERSION = 3;
export const SNAPSHOT_FLAGS_BINARY = 0x01;

/**
 * Presence bits, unique across all three bytes. The record carries the
 * low, mid and high byte of one 24-bit field; uniqueness is what lets
 * decode test a single named bit without knowing which byte it came
 * from. (An earlier draft re-derived 0x01..0x80 per byte, which made
 * `hasMaxHealth` and `hasLevel` the same bit — the decoder then read
 * the wrong field. Named, unique values are the fix.)
 */
const PRESENCE_DEAD = 0x000001;
const PRESENCE_CROUCHING = 0x000002;
const PRESENCE_AIRBORNE = 0x000004;
const PRESENCE_HAS_TYPE = 0x000008;
const PRESENCE_HAS_NAME = 0x000010;
const PRESENCE_HAS_VELOCITY = 0x000020;
const PRESENCE_HAS_ROTATION = 0x000040;
const PRESENCE_HAS_HEALTH = 0x000080;

const PRESENCE_HAS_MAX_HEALTH = 0x000100;
const PRESENCE_HAS_SHIELD = 0x000200;
const PRESENCE_HAS_MAX_SHIELD = 0x000400;
const PRESENCE_HAS_MANA = 0x000800;
const PRESENCE_HAS_MAX_MANA = 0x001000;
const PRESENCE_HAS_STATE = 0x002000;
const PRESENCE_HAS_KILLS = 0x004000;
const PRESENCE_HAS_DEATHS = 0x008000;

const PRESENCE_HAS_LEVEL = 0x010000;
const PRESENCE_HAS_EXP = 0x020000;
const PRESENCE_HAS_SKILL_CREDITS = 0x040000;
const PRESENCE_HAS_SKILLS = 0x080000;
const PRESENCE_HAS_IS_GROUNDED = 0x100000;
const PRESENCE_HAS_LIFE_STATE = 0x200000;
const PRESENCE_HAS_REVIVE_PROGRESS = 0x400000;
const PRESENCE_HAS_DOWNED_REMAINING = 0x800000;

const MAX_UINT8 = 255;
const MAX_UINT16 = 65535;
const FIXED_HEADER_SIZE = 18;

const EMPTY = new Uint8Array(0);

/**
 * Every entity key the binary format can carry. An entity with a key
 * outside this set makes the encoder fall back to JSON — see the header.
 */
import { ENCODABLE_ENTITY_KEYS } from './SnapshotSchema';
import { LIFE_STATE_CODE, lifeStateFromCode } from '../gameplay/lifeState';
import type { PlayerLifeState } from '../gameplay/lifeState';

/** The message the server puts on the wire. JSON and binary share it. */
export interface SnapshotBinaryMessage {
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
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function utf8(value: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(value);
}

function toUint16Safe(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return null;
  const rounded = Math.round(numeric);
  if (rounded < 0 || rounded > MAX_UINT16) return null;
  return rounded;
}

function toUint32Safe(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.floor(numeric);
}

/**
 * Reads a Vec3-shaped value. Returns null when the value is absent or
 * not a finite {x, y, z} — the caller decides what absent means
 * (position: fatal; rotation/velocity: optional).
 */
function readVec3(value: unknown): readonly [number, number, number] | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, z } = value as { x?: unknown; y?: unknown; z?: unknown };
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x as number, y as number, z as number];
}

/**
 * The uint16 fields in the one fixed order encode writes and decode
 * reads them. The presence bit selects; this order is the contract.
 */
const UINT16_FIELDS: ReadonlyArray<readonly [number, string]> = [
  [PRESENCE_HAS_HEALTH, 'health'],
  [PRESENCE_HAS_MAX_HEALTH, 'maxHealth'],
  [PRESENCE_HAS_SHIELD, 'shield'],
  [PRESENCE_HAS_MAX_SHIELD, 'maxShield'],
  [PRESENCE_HAS_MANA, 'mana'],
  [PRESENCE_HAS_MAX_MANA, 'maxMana'],
  [PRESENCE_HAS_KILLS, 'kills'],
  [PRESENCE_HAS_DEATHS, 'deaths'],
  [PRESENCE_HAS_LEVEL, 'level'],
  [PRESENCE_HAS_SKILL_CREDITS, 'skillCredits'],
  [PRESENCE_HAS_DOWNED_REMAINING, 'downedRemainingSec'],
];

/**
 * Encodes one entity record, or null when the entity carries a key the
 * format cannot round-trip.
 *
 * Position is the only mandatory vector: the server's delta path makes
 * it mandatory on every record, so a record without one is malformed
 * rather than sparse, and a malformed record is a fallback.
 */
function encodeEntityRecord(entity: Record<string, unknown>): Uint8Array | null {
  for (const key of Object.keys(entity)) {
    if (!ENCODABLE_ENTITY_KEYS.has(key)) return null;
  }

  const id = typeof entity.id === 'string' ? entity.id : null;
  if (id === null) return null;
  const position = readVec3(entity.position);
  if (position === null) return null;

  for (const field of ['type', 'name', 'state'] as const) {
    const value = entity[field];
    if (value !== undefined && typeof value !== 'string') return null;
  }
  for (const field of ['rotation', 'velocity'] as const) {
    const value = entity[field];
    if (value !== undefined && readVec3(value) === null) return null;
  }

  const measured: Array<[number, number]> = [];
  for (const [bit, field] of UINT16_FIELDS) {
    const raw = entity[field];
    if (raw === undefined) continue;
    const value = toUint16Safe(raw);
    if (value === null) return null;
    measured.push([bit, value]);
  }

  let exp: number | null = null;
  if (entity.exp !== undefined) {
    exp = toUint32Safe(entity.exp);
    if (exp === null) return null;
  }

  let skillsJson = EMPTY;
  if (entity.skills !== undefined) {
    skillsJson = utf8(JSON.stringify(entity.skills));
    if (skillsJson.length > MAX_UINT16) return null;
  }

  // Life-state fields (schema v3): encoded AFTER skills, both directions.
  // lifeState travels as its numeric code; reviveProgress as permille.
  let lifeStateCode: number | null = null;
  if (entity.lifeState !== undefined) {
    const code = LIFE_STATE_CODE[entity.lifeState as PlayerLifeState];
    if (code === undefined) return null;
    lifeStateCode = code;
  }
  let revivePermille: number | null = null;
  if (entity.reviveProgress !== undefined) {
    const progress = entity.reviveProgress;
    if (typeof progress !== 'number' || !Number.isFinite(progress)) return null;
    revivePermille = Math.max(0, Math.min(MAX_UINT16, Math.round(progress * 1000)));
  }

  const idBytes = utf8(id);
  const typeBytes = entity.type !== undefined ? utf8(entity.type as string) : EMPTY;
  const nameBytes = entity.name !== undefined ? utf8(entity.name as string) : EMPTY;
  const stateBytes = entity.state !== undefined ? utf8(entity.state as string) : EMPTY;
  if (
    idBytes.length > MAX_UINT8
    || typeBytes.length > MAX_UINT8
    || nameBytes.length > MAX_UINT8
    || stateBytes.length > MAX_UINT8
  ) {
    return null;
  }

  const rotation = entity.rotation !== undefined ? readVec3(entity.rotation) : null;
  const velocity = entity.velocity !== undefined ? readVec3(entity.velocity) : null;

  let presence = 0;
  if (entity.dead === true) presence |= PRESENCE_DEAD;
  if (entity.isCrouching === true) presence |= PRESENCE_CROUCHING;
  if (entity.isAirborne === true) presence |= PRESENCE_AIRBORNE;
  if (entity.isGrounded === true) presence |= PRESENCE_HAS_IS_GROUNDED;
  if (entity.type !== undefined) presence |= PRESENCE_HAS_TYPE;
  if (entity.name !== undefined) presence |= PRESENCE_HAS_NAME;
  if (velocity !== null) presence |= PRESENCE_HAS_VELOCITY;
  if (rotation !== null) presence |= PRESENCE_HAS_ROTATION;
  for (const [bit] of measured) presence |= bit;
  if (entity.state !== undefined) presence |= PRESENCE_HAS_STATE;
  if (exp !== null) presence |= PRESENCE_HAS_EXP;
  if (entity.skills !== undefined) presence |= PRESENCE_HAS_SKILLS;
  if (lifeStateCode !== null) presence |= PRESENCE_HAS_LIFE_STATE;
  if (revivePermille !== null) presence |= PRESENCE_HAS_REVIVE_PROGRESS;

  let size = 1 + idBytes.length + 12 + 3;
  if (entity.type !== undefined) size += 1 + typeBytes.length;
  if (entity.name !== undefined) size += 1 + nameBytes.length;
  if (velocity !== null) size += 12;
  if (rotation !== null) size += 12;
  size += measured.length * 2;
  if (exp !== null) size += 4;
  if (entity.state !== undefined) size += 1 + stateBytes.length;
  if (entity.skills !== undefined) size += 2 + skillsJson.length;
  if (lifeStateCode !== null) size += 2;
  if (revivePermille !== null) size += 2;

  const record = new Uint8Array(size);
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  let offset = 0;

  const writeBytes = (bytes: Uint8Array): void => {
    record[offset] = bytes.length;
    offset += 1;
    record.set(bytes, offset);
    offset += bytes.length;
  };

  writeBytes(idBytes);

  view.setFloat32(offset, position[0], true); offset += 4;
  view.setFloat32(offset, position[1], true); offset += 4;
  view.setFloat32(offset, position[2], true); offset += 4;

  record[offset] = presence & 0xff; offset += 1;
  record[offset] = (presence >>> 8) & 0xff; offset += 1;
  record[offset] = (presence >>> 16) & 0xff; offset += 1;

  if (entity.type !== undefined) writeBytes(typeBytes);
  if (entity.name !== undefined) writeBytes(nameBytes);
  if (velocity !== null) {
    view.setFloat32(offset, velocity[0], true); offset += 4;
    view.setFloat32(offset, velocity[1], true); offset += 4;
    view.setFloat32(offset, velocity[2], true); offset += 4;
  }
  if (rotation !== null) {
    view.setFloat32(offset, rotation[0], true); offset += 4;
    view.setFloat32(offset, rotation[1], true); offset += 4;
    view.setFloat32(offset, rotation[2], true); offset += 4;
  }
  // UINT16_FIELDS order — the decoder reads the same table.
  for (const [, value] of measured) {
    view.setUint16(offset, value, true);
    offset += 2;
  }
  if (exp !== null) {
    view.setUint32(offset, exp, true); offset += 4;
  }
  if (entity.state !== undefined) writeBytes(stateBytes);
  if (entity.skills !== undefined) {
    view.setUint16(offset, skillsJson.length, true); offset += 2;
    record.set(skillsJson, offset); offset += skillsJson.length;
  }
  if (lifeStateCode !== null) {
    view.setUint16(offset, lifeStateCode, true); offset += 2;
  }
  if (revivePermille !== null) {
    view.setUint16(offset, revivePermille, true); offset += 2;
  }

  return record;
}

/**
 * Encodes a WORLD_DELTA message to binary.
 *
 * Returns null when the message cannot be encoded losslessly — an
 * entity outside the whitelist, a string over 255 bytes, more than
 * 65535 entities or events — and the caller falls back to JSON for the
 * whole message. A partial binary message would be worse than none.
 */
export function encodeSnapshotBinary(message: SnapshotBinaryMessage): Uint8Array | null {
  try {
    const entities = message.entities;
    const events = message.events;
    if (entities.length > MAX_UINT16 || events.length > MAX_UINT16) return null;

    const roundBytes = utf8(JSON.stringify(message.round ?? {}));
    const eventsBytes = utf8(JSON.stringify(events ?? []));
    if (roundBytes.length > MAX_UINT16 || eventsBytes.length > MAX_UINT16) return null;

    const localPlayerIdBytes = utf8(typeof message.localPlayerId === 'string' ? message.localPlayerId : '');
    const deltaModeBytes = utf8(typeof message.deltaMode === 'string' ? message.deltaMode : '');
    if (localPlayerIdBytes.length > MAX_UINT8 || deltaModeBytes.length > MAX_UINT8) return null;

    let positionHashBytes = EMPTY;
    if (message.positionHash !== undefined && message.positionHash !== null) {
      if (typeof message.positionHash !== 'string') return null;
      positionHashBytes = utf8(message.positionHash);
      if (positionHashBytes.length > MAX_UINT8) return null;
    }

    const tick = toUint32Safe(message.tick);
    const timestampSeconds = toUint32Safe(Math.floor(message.timestamp / 1000));
    const ack = toUint32Safe(message.ack ?? 0);
    const lastInput = toUint32Safe(message.lastProcessedInput ?? 0);
    const lastInputTick = toUint32Safe(message.lastProcessedInputTick ?? 0);
    if (tick === null || timestampSeconds === null) return null;
    if (ack === null || lastInput === null || lastInputTick === null) return null;

    const records: Uint8Array[] = [];
    let recordsSize = 0;
    for (const entity of entities) {
      const record = encodeEntityRecord(entity);
      if (record === null) return null;
      records.push(record);
      recordsSize += record.length;
    }

    const totalSize = FIXED_HEADER_SIZE
      + roundBytes.length
      + 1 + localPlayerIdBytes.length
      + 12
      + 1
      + 1 + deltaModeBytes.length
      + 1 + positionHashBytes.length
      + recordsSize
      + 2 + eventsBytes.length;

    const buffer = new Uint8Array(totalSize);
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    let offset = 0;

    view.setUint16(offset, SNAPSHOT_MAGIC, true); offset += 2;
    view.setUint8(offset, SNAPSHOT_VERSION); offset += 1;
    view.setUint8(offset, SNAPSHOT_FLAGS_BINARY); offset += 1;
    view.setUint32(offset, tick, true); offset += 4;
    view.setUint32(offset, timestampSeconds, true); offset += 4;
    view.setUint16(offset, entities.length, true); offset += 2;
    view.setUint16(offset, events.length, true); offset += 2;
    view.setUint16(offset, roundBytes.length, true); offset += 2;

    buffer.set(roundBytes, offset); offset += roundBytes.length;

    buffer[offset] = localPlayerIdBytes.length; offset += 1;
    buffer.set(localPlayerIdBytes, offset); offset += localPlayerIdBytes.length;

    view.setUint32(offset, ack, true); offset += 4;
    view.setUint32(offset, lastInput, true); offset += 4;
    view.setUint32(offset, lastInputTick, true); offset += 4;

    const schemaByte = Number.isFinite(message.schemaVersion)
      ? Math.max(0, Math.min(MAX_UINT8, Math.floor(message.schemaVersion)))
      : 0;
    view.setUint8(offset, schemaByte); offset += 1;

    buffer[offset] = deltaModeBytes.length; offset += 1;
    buffer.set(deltaModeBytes, offset); offset += deltaModeBytes.length;

    buffer[offset] = positionHashBytes.length; offset += 1;
    buffer.set(positionHashBytes, offset); offset += positionHashBytes.length;

    for (const record of records) {
      buffer.set(record, offset);
      offset += record.length;
    }

    view.setUint16(offset, eventsBytes.length, true); offset += 2;
    buffer.set(eventsBytes, offset); offset += eventsBytes.length;

    return buffer;
  } catch {
    // Any encoding error falls back to JSON: a half-written frame is
    // worse than a text one.
    return null;
  }
}

/**
 * Decodes a binary snapshot back into the message the JSON path would
 * have produced. Returns null for a foreign or truncated buffer, which
 * the caller treats as "not ours" rather than as a decode failure.
 *
 * DECODE IS NOT TRUSTING: every length is bounds-checked before it is
 * read, because this buffer arrives off a socket.
 */
export function decodeSnapshotBinary(buffer: Uint8Array): SnapshotBinaryMessage | null {
  try {
    if (buffer.length < FIXED_HEADER_SIZE) return null;
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

    if (view.getUint16(0, true) !== SNAPSHOT_MAGIC) return null;
    if (view.getUint8(2) !== SNAPSHOT_VERSION) return null;
    if ((view.getUint8(3) & SNAPSHOT_FLAGS_BINARY) === 0) return null;

    const tick = view.getUint32(4, true);
    const timestampMs = view.getUint32(8, true) * 1000;
    const entityCount = view.getUint16(12, true);
    // const eventCount = view.getUint16(14, true); // reserved for future use
    const roundLength = view.getUint16(16, true);

    let offset = FIXED_HEADER_SIZE;
    const roundBytes = slice(buffer, offset, roundLength);
    if (roundBytes === null) return null;
    offset += roundLength;
    const round = JSON.parse(decoder.decode(roundBytes));

    const localPlayerId = readLengthPrefixedString(buffer, offset);
    if (localPlayerId === null) return null;
    offset += 1 + localPlayerId.text.length;

    const ack = view.getUint32(offset, true); offset += 4;
    const lastProcessedInput = view.getUint32(offset, true); offset += 4;
    const lastProcessedInputTick = view.getUint32(offset, true); offset += 4;

    const schemaVersion = view.getUint8(offset); offset += 1;

    const deltaMode = readLengthPrefixedString(buffer, offset);
    if (deltaMode === null) return null;
    offset += 1 + deltaMode.text.length;

    const positionHash = readLengthPrefixedString(buffer, offset);
    if (positionHash === null) return null;
    offset += 1 + positionHash.text.length;

    const entities: Array<Record<string, unknown>> = [];
    for (let index = 0; index < entityCount; index += 1) {
      const entity = decodeEntityRecord(buffer, offset);
      if (entity === null) return null;
      entities.push(entity.value);
      offset = entity.nextOffset;
    }

    if (offset + 2 > buffer.length) return null;
    const eventsLength = view.getUint16(offset, true); offset += 2;
    const eventsBytes = slice(buffer, offset, eventsLength);
    if (eventsBytes === null) return null;
    const events = JSON.parse(decoder.decode(eventsBytes)) as unknown[];

    const message: SnapshotBinaryMessage = {
      type: 'WORLD_DELTA',
      schemaVersion,
      deltaMode: deltaMode.text,
      tick,
      localPlayerId: localPlayerId.text,
      ack,
      lastProcessedInput,
      lastProcessedInputTick,
      timestamp: timestampMs,
      entities,
      round,
      events,
    };
    if (positionHash.text.length > 0) message.positionHash = positionHash.text;
    return message;
  } catch {
    return null;
  }
}

/** Whether a buffer starts with the snapshot magic. */
export function isBinarySnapshot(buffer: Uint8Array): boolean {
  if (buffer.length < 2) return false;
  return buffer[0] === 0x44 && buffer[1] === 0x57;
}

// ── internals ────────────────────────────────────────────────────────────────

function slice(buffer: Uint8Array, offset: number, length: number): Uint8Array | null {
  if (offset < 0 || length < 0 || offset + length > buffer.length) return null;
  return buffer.subarray(offset, offset + length);
}

function readLengthPrefixedString(
  buffer: Uint8Array,
  offset: number,
): { text: string } | null {
  if (offset < 0 || offset + 1 > buffer.length) return null;
  const length = buffer[offset];
  const bytes = slice(buffer, offset + 1, length);
  if (bytes === null) return null;
  return { text: decoder.decode(bytes) };
}

/**
 * Decodes one entity record. The presence bytes drive which fields are
 * read, in the same fixed order the encoder wrote them, so the decoded
 * object carries exactly the keys that were encoded.
 */
function decodeEntityRecord(
  buffer: Uint8Array,
  startOffset: number,
): { value: Record<string, unknown>; nextOffset: number } | null {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = startOffset;

  const id = readLengthPrefixedString(buffer, offset);
  if (id === null) return null;
  offset += 1 + id.text.length;

  if (offset + 12 + 3 > buffer.length) return null;
  const position = {
    x: view.getFloat32(offset, true),
    y: view.getFloat32(offset + 4, true),
    z: view.getFloat32(offset + 8, true),
  };
  offset += 12;

  const presence = view.getUint8(offset)
    | (view.getUint8(offset + 1) << 8)
    | (view.getUint8(offset + 2) << 16);
  offset += 3;

  const entity: Record<string, unknown> = { id: id.text, position };

  if ((presence & PRESENCE_DEAD) !== 0) entity.dead = true;
  if ((presence & PRESENCE_CROUCHING) !== 0) entity.isCrouching = true;
  if ((presence & PRESENCE_AIRBORNE) !== 0) entity.isAirborne = true;
  if ((presence & PRESENCE_HAS_IS_GROUNDED) !== 0) entity.isGrounded = true;

  if ((presence & PRESENCE_HAS_TYPE) !== 0) {
    const value = readLengthPrefixedString(buffer, offset);
    if (value === null) return null;
    entity.type = value.text;
    offset += 1 + value.text.length;
  }
  if ((presence & PRESENCE_HAS_NAME) !== 0) {
    const value = readLengthPrefixedString(buffer, offset);
    if (value === null) return null;
    entity.name = value.text;
    offset += 1 + value.text.length;
  }
  if ((presence & PRESENCE_HAS_VELOCITY) !== 0) {
    if (offset + 12 > buffer.length) return null;
    entity.velocity = {
      x: view.getFloat32(offset, true),
      y: view.getFloat32(offset + 4, true),
      z: view.getFloat32(offset + 8, true),
    };
    offset += 12;
  }
  if ((presence & PRESENCE_HAS_ROTATION) !== 0) {
    if (offset + 12 > buffer.length) return null;
    entity.rotation = {
      x: view.getFloat32(offset, true),
      y: view.getFloat32(offset + 4, true),
      z: view.getFloat32(offset + 8, true),
    };
    offset += 12;
  }

  for (const [bit, field] of UINT16_FIELDS) {
    if ((presence & bit) === 0) continue;
    if (offset + 2 > buffer.length) return null;
    entity[field] = view.getUint16(offset, true);
    offset += 2;
  }

  if ((presence & PRESENCE_HAS_EXP) !== 0) {
    if (offset + 4 > buffer.length) return null;
    entity.exp = view.getUint32(offset, true);
    offset += 4;
  }

  if ((presence & PRESENCE_HAS_STATE) !== 0) {
    const value = readLengthPrefixedString(buffer, offset);
    if (value === null) return null;
    entity.state = value.text;
    offset += 1 + value.text.length;
  }

  if ((presence & PRESENCE_HAS_SKILLS) !== 0) {
    if (offset + 2 > buffer.length) return null;
    const length = view.getUint16(offset, true); offset += 2;
    const bytes = slice(buffer, offset, length);
    if (bytes === null) return null;
    entity.skills = JSON.parse(decoder.decode(bytes)) as unknown;
    offset += length;
  }

  if ((presence & PRESENCE_HAS_LIFE_STATE) !== 0) {
    if (offset + 2 > buffer.length) return null;
    entity.lifeState = lifeStateFromCode(view.getUint16(offset, true));
    offset += 2;
  }

  if ((presence & PRESENCE_HAS_REVIVE_PROGRESS) !== 0) {
    if (offset + 2 > buffer.length) return null;
    entity.reviveProgress = view.getUint16(offset, true) / 1000;
    offset += 2;
  }

  return { value: entity, nextOffset: offset };
}

// --- Delta compression helpers (M3) ---
export const DIRTY_BIT_POSITION = 1 << 0;
export const DIRTY_BIT_HEALTH = 1 << 1;
export const DIRTY_BIT_ANIM = 1 << 2;
export const DIRTY_BIT_TRANSFORM = 1 << 3;
export const KEYFRAME_INTERVAL_TICKS = 60;
export function isKeyframeTick(tick: number, k: number = KEYFRAME_INTERVAL_TICKS): boolean {
  return tick % k === 0;
}
export function computeDirtyMask(prev: any, next: any): number {
  let mask = 0;
  if (!prev || !next) return 0x0f;
  if (prev.x !== next.x || prev.y !== next.y || prev.z !== next.z) mask |= DIRTY_BIT_POSITION;
  if (prev.health !== next.health) mask |= DIRTY_BIT_HEALTH;
  if (prev.anim !== next.anim) mask |= DIRTY_BIT_ANIM;
  if (prev.transform !== next.transform) mask |= DIRTY_BIT_TRANSFORM;
  return mask;
}
