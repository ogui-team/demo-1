// File: client/src/1-kernel/storage/SaveSchemaValidator.ts
// Phase 4 — Save/Load & World Serialization Core.
//
// Versioned savegame schema validation with `OGUI` header magic-bytes
// verification and backward-compatible migration rules (v1 → v2, …). Every
// save blob carries a 4-byte magic + 2-byte version header; the validator
// checks the magic, reads the version, runs the schema validator for that
// version, and applies migrators until the current version is reached.
//
// Design rules:
//  - Data-driven only: plain objects + typed arrays, no DOM / IndexedDB / UI.
//  - Deterministic: same input → same validation result; no Math.random.
//  - Schemas are registered once at bootstrap and are immutable after freeze.
//  - Migration is a pure function: old raw object → new raw object, never
//    mutates the input.

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

// ─── Magic / version constants ──────────────────────────────────────────────

export const SAVE_MAGIC = 0x4f475549; // 'OGUI'
export const CURRENT_SAVE_VERSION = 2;

// ─── Field types ────────────────────────────────────────────────────────────

export type SchemaFieldType =
  | 'uint8'
  | 'uint16'
  | 'uint32'
  | 'int32'
  | 'float32'
  | 'float64'
  | 'bool'
  | 'string'
  | 'bytes'
  | 'vec3';

export interface SchemaField {
  readonly type: SchemaFieldType;
  /** Whether the field must be present. Default true. */
  readonly required?: boolean;
  /** Default value when absent and not required. */
  readonly default?: unknown;
  /** Minimum numeric value (number types only). */
  readonly min?: number;
  /** Maximum numeric value (number types only). */
  readonly max?: number;
  /** Maximum string/bytes length. */
  readonly maxLength?: number;
}

export interface SchemaVersion {
  readonly version: number;
  readonly fields: ReadonlyMap<string, SchemaField>;
  /** Migrate this version's raw object to version + 1. Undefined = no migration. */
  readonly migrateToNext?: (raw: Record<string, unknown>) => Record<string, unknown>;
}

type ReadFn = (view: DataView, offset: number) => { value: unknown; nextOffset: number };
type WriteFn = (view: DataView, offset: number, value: unknown) => number;

function readUInt8(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  return { value: view.getUint8(offset), nextOffset: offset + 1 };
}
function readUInt16(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  return { value: view.getUint16(offset, true), nextOffset: offset + 2 };
}
function readUInt32(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  return { value: view.getUint32(offset, true), nextOffset: offset + 4 };
}
function readInt32(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  return { value: view.getInt32(offset, true), nextOffset: offset + 4 };
}
function readFloat32(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  return { value: view.getFloat32(offset, true), nextOffset: offset + 4 };
}
function readFloat64(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  return { value: view.getFloat64(offset, true), nextOffset: offset + 8 };
}
function readBool(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  return { value: view.getUint8(offset) !== 0, nextOffset: offset + 1 };
}

const SIZE_BY_TYPE: ReadonlyMap<SchemaFieldType, number> = new Map([
  ['uint8', 1],
  ['uint16', 2],
  ['uint32', 4],
  ['int32', 4],
  ['float32', 4],
  ['float64', 8],
  ['bool', 1],
]);

function readString(view: DataView, offset: number, maxLength: number): { value: unknown; nextOffset: number } {
  const len = view.getUint16(offset, true);
  offset += 2;
  if (len > maxLength) {
    throw new RangeError(`SaveSchemaValidator: string length ${len} exceeds max ${maxLength}.`);
  }
  const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, len);
  const value = new TextDecoder().decode(bytes);
  return { value, nextOffset: offset + len };
}

function readBytes(view: DataView, offset: number, maxLength: number): { value: unknown; nextOffset: number } {
  const len = view.getUint32(offset, true);
  offset += 4;
  if (len > maxLength) {
    throw new RangeError(`SaveSchemaValidator: bytes length ${len} exceeds max ${maxLength}.`);
  }
  const value = new Uint8Array(view.buffer, view.byteOffset + offset, len);
  return { value, nextOffset: offset + len };
}

function readVec3(view: DataView, offset: number): { value: unknown; nextOffset: number } {
  const x = view.getFloat32(offset, true);
  const y = view.getFloat32(offset + 4, true);
  const z = view.getFloat32(offset + 8, true);
  return { value: { x, y, z }, nextOffset: offset + 12 };
}

// ─── Validator ──────────────────────────────────────────────────────────────

export interface ValidationError {
  readonly field: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly errors: ReadonlyArray<ValidationError>;
  readonly version: number;
}

/**
 * Registered schema for a single save format version.
 */
export class SaveSchema {
  readonly version: number;
  private readonly fields: Map<string, SchemaField>;
  readonly migrateToNext?: (raw: Record<string, unknown>) => Record<string, unknown>;
  private _frozen = false;

  constructor(spec: SchemaVersion) {
    this.version = spec.version;
    this.fields = new Map(spec.fields);
    this.migrateToNext = spec.migrateToNext;
  }

  get fieldCount(): number {
    return this.fields.size;
  }

  get frozen(): boolean {
    return this._frozen;
  }

  freeze(): this {
    this._frozen = true;
    return this;
  }

  /** Validate a raw object against this schema. */
  validate(raw: Record<string, unknown>): ValidationResult {
    const errors: ValidationError[] = [];

    for (const [name, field] of this.fields) {
      const value = raw[name];
      if (value === undefined || value === null) {
        if (field.required !== false) {
          errors.push({ field: name, message: `required field '${name}' is missing.` });
        }
        continue;
      }
      const fieldErrors = this._validateField(name, value, field);
      errors.push(...fieldErrors);
    }

    return { valid: errors.length === 0, errors, version: this.version };
  }

  /** Migrate this version's raw object to version + 1, or throw if unsupported. */
  migrate(raw: Record<string, unknown>): Record<string, unknown> {
    if (!this.migrateToNext) {
      throw new Error(`SaveSchemaValidator: no migration from v${this.version} to v${this.version + 1}.`);
    }
    return this.migrateToNext(raw);
  }

  private _validateField(name: string, value: unknown, field: SchemaField): ValidationError[] {
    const errors: ValidationError[] = [];
    const type = field.type;

    const check = (cond: boolean, msg: string) => {
      if (!cond) errors.push({ field: name, message: msg });
    };

    switch (type) {
      case 'uint8':
      case 'uint16':
      case 'uint32': {
        check(typeof value === 'number' && Number.isInteger(value) && value >= 0, `'${name}' must be a non-negative integer.`);
        if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
          const num = value as number;
          const max = type === 'uint8' ? 255 : type === 'uint16' ? 65535 : 4294967295;
          check(num <= max, `'${name}' exceeds ${type} max (${max}).`);
          if (field.min !== undefined) check(num >= field.min, `'${name}' is below min ${field.min}.`);
          if (field.max !== undefined) check(num <= field.max, `'${name}' exceeds max ${field.max}.`);
        }
        break;
      }
      case 'int32': {
        check(typeof value === 'number' && Number.isInteger(value), `'${name}' must be an integer.`);
        if (typeof value === 'number' && Number.isInteger(value)) {
          const num = value as number;
          if (field.min !== undefined) check(num >= field.min, `'${name}' is below min ${field.min}.`);
          if (field.max !== undefined) check(num <= field.max, `'${name}' exceeds max ${field.max}.`);
        }
        break;
      }
      case 'float32':
      case 'float64': {
        check(typeof value === 'number' && Number.isFinite(value), `'${name}' must be a finite number.`);
        if (typeof value === 'number' && Number.isFinite(value)) {
          const num = value as number;
          if (field.min !== undefined) check(num >= field.min, `'${name}' is below min ${field.min}.`);
          if (field.max !== undefined) check(num <= field.max, `'${name}' exceeds max ${field.max}.`);
        }
        break;
      }
      case 'bool': {
        check(typeof value === 'boolean', `'${name}' must be a boolean.`);
        break;
      }
      case 'string': {
        check(typeof value === 'string', `'${name}' must be a string.`);
        if (typeof value === 'string' && field.maxLength !== undefined) {
          check(value.length <= field.maxLength, `'${name}' exceeds max length ${field.maxLength}.`);
        }
        break;
      }
      case 'bytes': {
        check(value instanceof Uint8Array, `'${name}' must be a Uint8Array.`);
        if (value instanceof Uint8Array && field.maxLength !== undefined) {
          check(value.length <= field.maxLength, `'${name}' exceeds max length ${field.maxLength}.`);
        }
        break;
      }
      case 'vec3': {
        check(
          value !== null &&
            typeof value === 'object' &&
            typeof (value as Vec3Like).x === 'number' &&
            typeof (value as Vec3Like).y === 'number' &&
            typeof (value as Vec3Like).z === 'number',
          `'${name}' must be a {x,y,z} object.`,
        );
        break;
      }
    }
    return errors;
  }
}

// ─── Validator registry ─────────────────────────────────────────────────────

/**
 * Registry of save schema versions. Register schemas at bootstrap; call
 * `validateAndMigrate` on every load blob to check magic, validate, and
 * migrate forward to `CURRENT_SAVE_VERSION`.
 */
export class SaveSchemaValidator {
  private readonly schemas = new Map<number, SaveSchema>();
  private _frozen = false;

  /** Register a schema version. Throws if already registered or frozen. */
  register(spec: SchemaVersion): void {
    if (this._frozen) {
      throw new Error('SaveSchemaValidator: cannot register after freeze.');
    }
    if (this.schemas.has(spec.version)) {
      throw new Error(`SaveSchemaValidator: schema v${spec.version} already registered.`);
    }
    this.schemas.set(spec.version, new SaveSchema(spec));
  }

  /** Freeze the registry (no new schemas after this). Returns this. */
  freeze(): this {
    this._frozen = true;
    return this;
  }

  get versionCount(): number {
    return this.schemas.size;
  }

  get currentVersion(): number {
    return CURRENT_SAVE_VERSION;
  }

  /** Look up a registered schema by version (public for tests / tooling). */
  getSchema(version: number): SaveSchema | undefined {
    return this.schemas.get(version);
  }

  /**
   * Validate a raw save object against its declared version and migrate
   * forward to `CURRENT_SAVE_VERSION`.
   *
   * @param raw   Parsed save payload (must include `__version`).
   * @returns The migrated raw object at `CURRENT_SAVE_VERSION`.
   * @throws When no schema exists for the version, validation fails, or a
   *         migration link is missing.
   */
  validateAndMigrate(raw: Record<string, unknown>): Record<string, unknown> {
    const version = typeof raw.__version === 'number' ? raw.__version : CURRENT_SAVE_VERSION;
    const schema = this.schemas.get(version);
    if (!schema) {
      throw new Error(`SaveSchemaValidator: no schema registered for v${version}.`);
    }

    const result = schema.validate(raw);
    if (!result.valid) {
      const msg = result.errors.map((e) => `${e.field}: ${e.message}`).join('; ');
      throw new Error(`SaveSchemaValidator: validation failed for v${version}: ${msg}`);
    }

    let migrated = raw;
    let current = version;
    while (current < CURRENT_SAVE_VERSION) {
      const nextSchema = this.schemas.get(current);
      if (!nextSchema || !nextSchema.migrateToNext) {
        throw new Error(`SaveSchemaValidator: cannot migrate from v${current} to v${current + 1}.`);
      }
      migrated = nextSchema.migrate(migrated);
      current += 1;
    }
    return migrated;
  }

  /** Validate header magic + version bytes from a raw buffer. */
  validateHeader(view: DataView): { magic: number; version: number; valid: boolean; error?: string } {
    const magic = view.getUint32(0, true);
    if (magic !== SAVE_MAGIC) {
      return { magic, version: 0, valid: false, error: `bad magic 0x${magic.toString(16)}, expected 0x${SAVE_MAGIC.toString(16)} ('OGUI')` };
    }
    const version = view.getUint16(4, true);
    if (!this.schemas.has(version) && version !== CURRENT_SAVE_VERSION) {
      return { magic, version, valid: false, error: `unsupported save version v${version}` };
    }
    return { magic, version, valid: true };
  }
}

/** Default validator with no schemas registered (caller must register). */
export const defaultSaveValidator = new SaveSchemaValidator();

// ─── v1 → v2 migration example ──────────────────────────────────────────────

/**
 * Example migration: v1 stored `position` as three separate floats
 * (`posX`, `posY`, `posZ`); v2 uses a single `position` vec3 object.
 * v1 also lacked `inventoryVersion`; v2 defaults it to 0.
 */
export function migrateV1ToV2(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  // v1 stored position as posX/posY/posZ; v2 uses a single position vec3.
  // Always emit position (defaulting to origin) so v2 schema stays valid.
  if (next.posX !== undefined || next.posY !== undefined || next.posZ !== undefined) {
    next.position = {
      x: typeof next.posX === 'number' ? next.posX : 0,
      y: typeof next.posY === 'number' ? next.posY : 0,
      z: typeof next.posZ === 'number' ? next.posZ : 0,
    };
  } else {
    next.position = { x: 0, y: 0, z: 0 };
  }
  delete next.posX;
  delete next.posY;
  delete next.posZ;
  if (next.inventoryVersion === undefined) {
    next.inventoryVersion = 0;
  }
  next.__version = 2;
  return next;
}
