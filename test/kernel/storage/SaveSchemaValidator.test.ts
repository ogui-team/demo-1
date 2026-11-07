import { describe, expect, it } from 'vitest';
import {
  SaveSchemaValidator,
  defaultSaveValidator,
  migrateV1ToV2,
  SAVE_MAGIC,
  CURRENT_SAVE_VERSION,
  type SchemaVersion,
} from '../../../client/src/1-kernel/storage/SaveSchemaValidator';

function makeValidator(): SaveSchemaValidator {
  const v = new SaveSchemaValidator();
  // v1 schema: posX/posY/posZ floats, health float, name string
  v.register({
    version: 1,
    fields: new Map([
      ['__version', { type: 'uint32', required: true }],
      ['posX', { type: 'float32', required: true }],
      ['posY', { type: 'float32', required: true }],
      ['posZ', { type: 'float32', required: true }],
      ['health', { type: 'float32', required: true, min: 0, max: 100 }],
      ['name', { type: 'string', required: true, maxLength: 64 }],
    ]),
    migrateToNext: migrateV1ToV2,
  });
  // v2 schema: position vec3, health, name, inventoryVersion
  v.register({
    version: 2,
    fields: new Map([
      ['__version', { type: 'uint32', required: true }],
      ['position', { type: 'vec3', required: true }],
      ['health', { type: 'float32', required: true, min: 0, max: 100 }],
      ['name', { type: 'string', required: true, maxLength: 64 }],
      ['inventoryVersion', { type: 'uint32', required: true }],
    ]),
  });
  v.freeze();
  return v;
}

describe('SAVE_MAGIC / CURRENT_SAVE_VERSION', () => {
  it('magic is OGUI', () => {
    expect(SAVE_MAGIC).toBe(0x4f475549);
  });
  it('current version is 2', () => {
    expect(CURRENT_SAVE_VERSION).toBe(2);
  });
});

describe('migrateV1ToV2', () => {
  it('merges posX/posY/posZ into position vec3', () => {
    const out = migrateV1ToV2({
      __version: 1,
      posX: 1,
      posY: 2,
      posZ: 3,
      health: 50,
      name: 'hero',
    });
    expect(out.__version).toBe(2);
    expect(out.position).toEqual({ x: 1, y: 2, z: 3 });
    expect(out.posX).toBeUndefined();
    expect(out.posY).toBeUndefined();
    expect(out.posZ).toBeUndefined();
    expect(out.inventoryVersion).toBe(0);
  });

  it('defaults missing position components to 0', () => {
    const out = migrateV1ToV2({ __version: 1, health: 50, name: 'hero' });
    expect(out.position).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe('SaveSchemaValidator', () => {
  const validator = makeValidator();

  it('validates a v2 save object', () => {
    const raw = {
      __version: 2,
      position: { x: 1, y: 2, z: 3 },
      health: 50,
      name: 'hero',
      inventoryVersion: 3,
    };
    const schema = validator.getSchema(2)!;
    const result = schema.validate(raw);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('rejects missing required field', () => {
    const schema = validator.getSchema(2)!;
    const result = schema.validate({
      __version: 2,
      position: { x: 1, y: 2, z: 3 },
      health: 50,
      // name missing
      inventoryVersion: 3,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.field === 'name')).toBe(true);
  });

  it('rejects wrong type', () => {
    const schema = validator.getSchema(2)!;
    const result = schema.validate({
      __version: 2,
      position: { x: 1, y: 2, z: 3 },
      health: 'fifty', // not a number
      name: 'hero',
      inventoryVersion: 3,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.field === 'health')).toBe(true);
  });

  it('rejects out-of-range number', () => {
    const schema = validator.getSchema(2)!;
    const result = schema.validate({
      __version: 2,
      position: { x: 1, y: 2, z: 3 },
      health: 150, // above max 100
      name: 'hero',
      inventoryVersion: 3,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.field === 'health')).toBe(true);
  });

  it('rejects over-long string', () => {
    const schema = validator.getSchema(2)!;
    const result = schema.validate({
      __version: 2,
      position: { x: 1, y: 2, z: 3 },
      health: 50,
      name: 'a'.repeat(100), // above maxLength 64
      inventoryVersion: 3,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.field === 'name')).toBe(true);
  });

  it('validatesAndMigrate v1 → v2', () => {
    const raw = {
      __version: 1,
      posX: 1,
      posY: 2,
      posZ: 3,
      health: 50,
      name: 'hero',
    };
    const migrated = validator.validateAndMigrate(raw);
    expect(migrated.__version).toBe(2);
    expect(migrated.position).toEqual({ x: 1, y: 2, z: 3 });
    expect(migrated.inventoryVersion).toBe(0);
    expect(migrated.posX).toBeUndefined();
  });

  it('validatesAndMigrate v2 passes through unchanged', () => {
    const raw = {
      __version: 2,
      position: { x: 1, y: 2, z: 3 },
      health: 50,
      name: 'hero',
      inventoryVersion: 3,
    };
    const migrated = validator.validateAndMigrate(raw);
    expect(migrated.__version).toBe(2);
    expect(migrated.position).toEqual({ x: 1, y: 2, z: 3 });
    expect(migrated.inventoryVersion).toBe(3);
  });

  it('validateAndMigrate throws on validation failure', () => {
    expect(() =>
      validator.validateAndMigrate({
        __version: 2,
        position: { x: 1, y: 2, z: 3 },
        health: -5, // below min
        name: 'hero',
        inventoryVersion: 3,
      }),
    ).toThrow(/validation failed/);
  });

  it('validateAndMigrate throws on unknown version', () => {
    expect(() =>
      validator.validateAndMigrate({ __version: 99, position: { x: 0, y: 0, z: 0 } }),
    ).toThrow(/no schema registered/);
  });

  it('validateAndMigrate throws when migration link missing', () => {
    const v = new SaveSchemaValidator();
    v.register({
      version: 1,
      fields: new Map([['__version', { type: 'uint32', required: true }]]),
      // no migrateToNext
    });
    v.freeze();
    expect(() =>
      v.validateAndMigrate({ __version: 1 }),
    ).toThrow(/cannot migrate from v1 to v2/);
  });

  it('validateHeader accepts OGUI magic', () => {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, SAVE_MAGIC, true);
    view.setUint16(4, CURRENT_SAVE_VERSION, true);
    const res = validator.validateHeader(view);
    expect(res.valid).toBe(true);
    expect(res.magic).toBe(SAVE_MAGIC);
    expect(res.version).toBe(CURRENT_SAVE_VERSION);
  });

  it('validateHeader rejects bad magic', () => {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, 0xdeadbeef, true);
    view.setUint16(4, 2, true);
    const res = validator.validateHeader(view);
    expect(res.valid).toBe(false);
    expect(res.error).toContain('bad magic');
  });

  it('validateHeader rejects unsupported version', () => {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint32(0, SAVE_MAGIC, true);
    view.setUint16(4, 99, true);
    const res = validator.validateHeader(view);
    expect(res.valid).toBe(false);
    expect(res.error).toContain('unsupported save version');
  });

  it('rejects registration after freeze', () => {
    expect(() =>
      validator.register({
        version: 3,
        fields: new Map([['__version', { type: 'uint32', required: true }]]),
      }),
    ).toThrow(/cannot register after freeze/);
  });

  it('defaultSaveValidator has no schemas', () => {
    expect(defaultSaveValidator.versionCount).toBe(0);
  });
});
