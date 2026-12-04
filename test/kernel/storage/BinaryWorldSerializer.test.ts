import { describe, expect, it } from 'vitest';
import {
  BinaryWorldWriter,
  BinaryWorldReader,
  serializeWorldSnapshot,
  deserializeWorldSnapshot,
  WORLD_SERIALIZATION_MAGIC,
  WORLD_SERIALIZATION_VERSION,
  type TerrainChunkDelta,
  type EntityStateSnapshot,
  type CharacterDataSnapshot,
} from '../../../client/src/1-kernel/storage/BinaryWorldSerializer';

describe('BinaryWorldWriter / BinaryWorldReader', () => {
  it('writes and reads back a header', () => {
    const writer = new BinaryWorldWriter();
    writer.writeHeader(WORLD_SERIALIZATION_MAGIC, WORLD_SERIALIZATION_VERSION);
    const bytes = writer.finish();

    const reader = new BinaryWorldReader(bytes);
    // readHeader() consumes and validates the magic itself (it throws on a
    // mismatch), then returns the version.
    const version = reader.readHeader();
    expect(version).toBe(WORLD_SERIALIZATION_VERSION);
    reader.assertEnd();
  });

  it('writeHeader magic defaults to OGUI', () => {
    const writer = new BinaryWorldWriter();
    writer.writeHeader();
    const bytes = writer.finish();
    const reader = new BinaryWorldReader(bytes);
    expect(reader.readUint32()).toBe(WORLD_SERIALIZATION_MAGIC);
  });

  it('round-trips Vec3', () => {
    const writer = new BinaryWorldWriter();
    writer.writeVec3({ x: 1.5, y: -2.25, z: 3.125 });
    const bytes = writer.finish();

    const reader = new BinaryWorldReader(bytes);
    const v = reader.readVec3();
    expect(v.x).toBeCloseTo(1.5, 6);
    expect(v.y).toBeCloseTo(-2.25, 6);
    expect(v.z).toBeCloseTo(3.125, 6);
    reader.assertEnd();
  });

  it('round-trips booleans', () => {
    const writer = new BinaryWorldWriter();
    writer.writeBool(true);
    writer.writeBool(false);
    const bytes = writer.finish();

    const reader = new BinaryWorldReader(bytes);
    expect(reader.readBool()).toBe(true);
    expect(reader.readBool()).toBe(false);
    reader.assertEnd();
  });

  it('round-trips packed uints', () => {
    const writer = new BinaryWorldWriter();
    for (const v of [0, 1, 127, 128, 16383, 16384, 2097151, 2097152, 4294967295]) {
      writer.writePackedUint(v);
    }
    const bytes = writer.finish();

    const reader = new BinaryWorldReader(bytes);
    for (const v of [0, 1, 127, 128, 16383, 16384, 2097151, 2097152, 4294967295]) {
      expect(reader.readPackedUint()).toBe(v);
    }
    reader.assertEnd();
  });

  it('round-trips strings', () => {
    const writer = new BinaryWorldWriter();
    writer.writeString('hello world');
    writer.writeString('äöü €');
    const bytes = writer.finish();

    const reader = new BinaryWorldReader(bytes);
    expect(reader.readString()).toBe('hello world');
    expect(reader.readString()).toBe('äöü €');
    reader.assertEnd();
  });

  it('round-trips raw bytes', () => {
    const writer = new BinaryWorldWriter();
    const payload = new Uint8Array([1, 2, 3, 255, 0, 42]);
    writer.writeRaw(payload);
    const bytes = writer.finish();

    const reader = new BinaryWorldReader(bytes);
    const back = reader.readRaw(payload.length);
    expect(Array.from(back)).toEqual(Array.from(payload));
    reader.assertEnd();
  });

  it('resets for reuse (allocation-free after warmup)', () => {
    const writer = new BinaryWorldWriter(64);
    writer.writeUint32(12345);
    const first = writer.finish();
    expect(first.length).toBe(4);

    writer.reset();
    writer.writeInt16(42);
    const second = writer.finish();
    expect(second.length).toBe(2);
    expect(second[0]).toBe(42);
    expect(second[1]).toBe(0);
  });

  it('reader throws on truncated buffer', () => {
    const writer = new BinaryWorldWriter();
    writer.writeVec3({ x: 1, y: 2, z: 3 });
    const bytes = writer.finish();
    const truncated = bytes.subarray(0, bytes.length - 1);
    const reader = new BinaryWorldReader(truncated);
    expect(() => reader.readVec3()).toThrow(/unexpected end of buffer/);
  });

  it('assertEnd catches trailing bytes', () => {
    const writer = new BinaryWorldWriter();
    writer.writeBool(true);
    const bytes = writer.finish();
    const reader = new BinaryWorldReader(bytes);
    reader.readBool();
    expect(() => reader.assertEnd()).not.toThrow();

    const reader2 = new BinaryWorldReader(new Uint8Array([1, 2]));
    reader2.readBool();
    expect(() => reader2.assertEnd()).toThrow(/trailing bytes/);
  });

  it('readHeader rejects bad magic', () => {
    const reader = new BinaryWorldReader(new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0, 0]));
    expect(() => reader.readHeader()).toThrow(/bad magic/);
  });
});

describe('serializeWorldSnapshot / deserializeWorldSnapshot', () => {
  it('round-trips terrain chunks, entities and character', () => {
    const terrainChunks: TerrainChunkDelta[] = [
      {
        chunkX: 0,
        chunkZ: 0,
        modifiedCells: [
          { cx: 1, cz: 2, height: 3.5 },
          { cx: 4, cz: 5, height: 6.25 },
        ],
      },
    ];
    const entities: EntityStateSnapshot[] = [
      {
        entityId: 'ent_1',
        entityType: 'tree',
        position: { x: 1, y: 2, z: 3 },
        rotation: { x: 0, y: 45, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        active: true,
      },
    ];
    const character: CharacterDataSnapshot = {
      characterId: 'hero',
      health: 75.5,
      maxHealth: 100,
      position: { x: 10, y: 1, z: 10 },
      inventoryVersion: 3,
    };

    const blob = serializeWorldSnapshot({ terrainChunks, entities, character });
    const out = deserializeWorldSnapshot(blob);

    expect(out.terrainChunks).toHaveLength(1);
    expect(out.terrainChunks[0].chunkX).toBe(0);
    expect(out.terrainChunks[0].modifiedCells).toHaveLength(2);
    expect(out.terrainChunks[0].modifiedCells[0]).toEqual({
      cx: 1, cz: 2, height: 3.5,
    });

    expect(out.entities).toHaveLength(1);
    expect(out.entities[0].entityId).toBe('ent_1');
    expect(out.entities[0].position).toEqual({ x: 1, y: 2, z: 3 });

    expect(out.character).toBeDefined();
    expect(out.character!.characterId).toBe('hero');
    expect(out.character!.health).toBeCloseTo(75.5, 6);
    expect(out.character!.inventoryVersion).toBe(3);
  });

  it('handles omitted optional sections', () => {
    const blob = serializeWorldSnapshot({ entities: [] });
    const out = deserializeWorldSnapshot(blob);
    expect(out.terrainChunks).toHaveLength(0);
    expect(out.entities).toHaveLength(0);
    expect(out.character).toBeNull();
  });

  it('throws on unknown section tag', () => {
    const writer = new BinaryWorldWriter();
    writer.writeHeader();
    writer.writeSectionTag(0x99 as any); // unknown tag
    writer.writeSectionTag(0xff); // end
    const blob = writer.finish();
    expect(() => deserializeWorldSnapshot(blob)).toThrow(/unknown section tag/);
  });

  it('embeds OGUI magic + version', () => {
    const blob = serializeWorldSnapshot({});
    const view = new DataView(blob.buffer, blob.byteOffset, 6);
    expect(view.getUint32(0, true)).toBe(WORLD_SERIALIZATION_MAGIC);
    expect(view.getUint16(4, true)).toBe(WORLD_SERIALIZATION_VERSION);
  });
});
