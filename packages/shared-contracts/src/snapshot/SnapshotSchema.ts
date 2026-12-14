/**
 * SnapshotSchema — the formal, versioned manifest of every entity field
 * the binary WORLD_DELTA codec can carry.
 *
 * WHY
 * ---
 * The codec's encodable field set lived as an unannotated `Set` inside
 * `BinarySnapshotCodec.ts` — correct code, but no documentation of WHEN
 * each field was introduced, WHICH presence bit it owns, or HOW it is
 * encoded. Two readers of one mapping (the encoder and the decoder) each
 * had their own copy of the field list, and nothing forced them to agree.
 *
 * This module is the SINGLE SOURCE OF TRUTH for the field → version →
 * codec-bit mapping. `BinarySnapshotCodec` imports `ENCODABLE_ENTITY_KEYS`
 * from here, so the encoder and the schema manifest can never drift apart.
 *
 * A field added to the manifest but not to the encoder is a compile-time
 * error (the encoder's `UINT16_FIELDS` table and presence-bit logic
 * reference fields by name). A field removed from the manifest stops being
 * encodable, which is the safe direction: unknown data falls back to JSON.
 */
import type { SnapshotBinaryMessage } from './BinarySnapshotCodec';

export type SchemaVersion = number;

export interface FieldCodec {
  /** Entity record key, as it appears in JSON and in decoded records. */
  readonly field: string;
  /** Schema version this field was introduced in. A reader speaking an
   *  older version must not expect this field. */
  readonly version: SchemaVersion;
  /** Presence bit in the record's 24-bit presence word, or `null` for
   *  fields that are always present (`id`, `position`). */
  readonly presenceBit: number | null;
  /** How the field is encoded on the wire. */
  readonly codec: 'string' | 'float32vec3' | 'uint16' | 'uint32' | 'json';
}

/** All presence bits, unique across the 24-bit word. */
export const PRESENCE_DEAD = 0x000001;
export const PRESENCE_CROUCHING = 0x000002;
export const PRESENCE_AIRBORNE = 0x000004;
export const PRESENCE_HAS_TYPE = 0x000008;
export const PRESENCE_HAS_NAME = 0x000010;
export const PRESENCE_HAS_VELOCITY = 0x000020;
export const PRESENCE_HAS_ROTATION = 0x000040;
export const PRESENCE_HAS_HEALTH = 0x000080;

export const PRESENCE_HAS_MAX_HEALTH = 0x000100;
export const PRESENCE_HAS_SHIELD = 0x000200;
export const PRESENCE_HAS_MAX_SHIELD = 0x000400;
export const PRESENCE_HAS_MANA = 0x000800;
export const PRESENCE_HAS_MAX_MANA = 0x001000;
export const PRESENCE_HAS_STATE = 0x002000;
export const PRESENCE_HAS_KILLS = 0x004000;
export const PRESENCE_HAS_DEATHS = 0x008000;

export const PRESENCE_HAS_LEVEL = 0x010000;
export const PRESENCE_HAS_EXP = 0x020000;
export const PRESENCE_HAS_SKILL_CREDITS = 0x040000;
export const PRESENCE_HAS_SKILLS = 0x080000;
export const PRESENCE_HAS_IS_GROUNDED = 0x100000;
export const PRESENCE_HAS_LIFE_STATE = 0x200000;
export const PRESENCE_HAS_REVIVE_PROGRESS = 0x400000;
export const PRESENCE_HAS_DOWNED_REMAINING = 0x800000;

/**
 * The complete field manifest, in the order the binary record writes them.
 * Every field here is encodable; anything not listed makes
 * `encodeSnapshotBinary` return `null` (caller falls back to JSON).
 */
export const SNAPSHOT_SCHEMA_MANIFEST: readonly FieldCodec[] = [
  { field: 'id', version: 1, presenceBit: null, codec: 'string' },
  { field: 'position', version: 1, presenceBit: null, codec: 'float32vec3' },
  { field: 'dead', version: 1, presenceBit: PRESENCE_DEAD, codec: 'uint16' },
  { field: 'isCrouching', version: 1, presenceBit: PRESENCE_CROUCHING, codec: 'uint16' },
  { field: 'isAirborne', version: 1, presenceBit: PRESENCE_AIRBORNE, codec: 'uint16' },
  { field: 'isGrounded', version: 1, presenceBit: PRESENCE_HAS_IS_GROUNDED, codec: 'uint16' },
  { field: 'type', version: 1, presenceBit: PRESENCE_HAS_TYPE, codec: 'string' },
  { field: 'name', version: 1, presenceBit: PRESENCE_HAS_NAME, codec: 'string' },
  { field: 'velocity', version: 1, presenceBit: PRESENCE_HAS_VELOCITY, codec: 'float32vec3' },
  { field: 'rotation', version: 1, presenceBit: PRESENCE_HAS_ROTATION, codec: 'float32vec3' },
  { field: 'health', version: 1, presenceBit: PRESENCE_HAS_HEALTH, codec: 'uint16' },
  { field: 'maxHealth', version: 1, presenceBit: PRESENCE_HAS_MAX_HEALTH, codec: 'uint16' },
  { field: 'shield', version: 1, presenceBit: PRESENCE_HAS_SHIELD, codec: 'uint16' },
  { field: 'maxShield', version: 1, presenceBit: PRESENCE_HAS_MAX_SHIELD, codec: 'uint16' },
  { field: 'mana', version: 1, presenceBit: PRESENCE_HAS_MANA, codec: 'uint16' },
  { field: 'maxMana', version: 1, presenceBit: PRESENCE_HAS_MAX_MANA, codec: 'uint16' },
  { field: 'state', version: 1, presenceBit: PRESENCE_HAS_STATE, codec: 'string' },
  { field: 'kills', version: 1, presenceBit: PRESENCE_HAS_KILLS, codec: 'uint16' },
  { field: 'deaths', version: 1, presenceBit: PRESENCE_HAS_DEATHS, codec: 'uint16' },
  { field: 'level', version: 1, presenceBit: PRESENCE_HAS_LEVEL, codec: 'uint16' },
  { field: 'exp', version: 1, presenceBit: PRESENCE_HAS_EXP, codec: 'uint32' },
  { field: 'skillCredits', version: 1, presenceBit: PRESENCE_HAS_SKILL_CREDITS, codec: 'uint16' },
  { field: 'skills', version: 1, presenceBit: PRESENCE_HAS_SKILLS, codec: 'json' },
  { field: 'lifeState', version: 3, presenceBit: PRESENCE_HAS_LIFE_STATE, codec: 'uint16' },
  { field: 'reviveProgress', version: 3, presenceBit: PRESENCE_HAS_REVIVE_PROGRESS, codec: 'uint16' },
  { field: 'downedRemainingSec', version: 3, presenceBit: PRESENCE_HAS_DOWNED_REMAINING, codec: 'uint16' },
];

/** Every field key the binary format can carry. Re-exported by
 *  `BinarySnapshotCodec` so encoder and manifest share one set. */
export const ENCODABLE_ENTITY_KEYS: ReadonlySet<string> = new Set(
  SNAPSHOT_SCHEMA_MANIFEST.map((entry) => entry.field),
);

/** The fields that are always present in every record (never presence-flagged). */
export const ALWAYS_PRESENT_FIELDS: ReadonlySet<string> = new Set(
  SNAPSHOT_SCHEMA_MANIFEST
    .filter((entry) => entry.presenceBit === null)
    .map((entry) => entry.field),
);

/** Fields introduced at or before `version`. */
export function fieldsForVersion(version: SchemaVersion): string[] {
  return SNAPSHOT_SCHEMA_MANIFEST
    .filter((entry) => entry.version <= version)
    .map((entry) => entry.field);
}

/** Whether `field` is encodable under `version` (introduced at or before it). */
export function isFieldEncodable(field: string, version: SchemaVersion): boolean {
  const entry = SNAPSHOT_SCHEMA_MANIFEST.find((e) => e.field === field);
  return Boolean(entry && entry.version <= version);
}

/** The presence bit for `field`, or `null` when it is always present. */
export function presenceBitFor(field: string): number | null {
  const entry = SNAPSHOT_SCHEMA_MANIFEST.find((e) => e.field === field);
  return entry?.presenceBit ?? null;
}

/** Validate that every key in `keys` is encodable under `version`.
 *  Returns the first unsupported key, or `null` when all are supported. */
export function firstUnsupportedKey(
  keys: readonly string[],
  version: SchemaVersion,
): string | null {
  for (const key of keys) {
    if (!isFieldEncodable(key, version)) return key;
  }
  return null;
}

/** Whether an entity record's entire key set is encodable under `version`. */
export function isEntityEncodable(
  entity: Record<string, unknown>,
  version: SchemaVersion,
): boolean {
  return firstUnsupportedKey(Object.keys(entity), version) === null;
}

export type { SnapshotBinaryMessage };
