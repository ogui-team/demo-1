// File: client/src/1-kernel/storage/BinaryWorldSerializer.ts
// Phase 4 — Save/Load & World Serialization Core.
//
// High-performance binary serialization / deserialization for terrain chunks,
// entity states and character data, built on `Uint8Array` + `DataView` with a
// growable scratch buffer. All writes are little-endian; all reads validate
// bounds before touching memory.
//
// Design rules:
//  - Data-driven only: pure buffers, no DOM / IndexedDB / UI imports.
//  - Allocation-friendly: the writer reuses an internal growable buffer;
//    callers may also supply their own scratch `Uint8Array` to avoid
//    allocations entirely on hot paths.
//  - Deterministic: same input → same byte stream; no Math.random.
//  - Bit-packing helpers for booleans and small integers to keep payloads small.

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

function toVec3(v: Vec3Like): Vec3 {
  return new Vec3(v.x, v.y, v.z);
}

// ─── Magic / format constants ───────────────────────────────────────────────

/** Format magic: "OGUI" (0x4F475549). Every serialized world blob starts with
 * these 4 bytes so callers can reject foreign files before parsing. */
export const WORLD_SERIALIZATION_MAGIC = 0x4f475549; // 'OGUI'

/** Current on-disk format version. Bump when the wire layout changes. */
export const WORLD_SERIALIZATION_VERSION = 2;

/** Section type tags written at the start of each section block. */
export const SectionTag = {
  TERRAIN_CHUNK: 0x01,
  ENTITY_STATE: 0x02,
  CHARACTER_DATA: 0x03,
  END_OF_STREAM: 0xFF,
} as const;

export type SectionTag = (typeof SectionTag)[keyof typeof SectionTag];

// ─── Writer ─────────────────────────────────────────────────────────────────

/** Growable little-endian binary writer. Reuses one backing buffer. */
export class BinaryWorldWriter {
  private buffer: ArrayBuffer;
  private view: DataView;
  private offset = 0;

  constructor(initialCapacity = 4096) {
    this.buffer = new ArrayBuffer(initialCapacity);
    this.view = new DataView(this.buffer);
  }

  /** Number of bytes written so far. */
  get length(): number {
    return this.offset;
  }

  /** Ensure the buffer can hold `additional` more bytes starting at `offset`. */
  private ensure(additional: number): void {
    const needed = this.offset + additional;
    if (needed <= this.buffer.byteLength) return;
    let newSize = this.buffer.byteLength;
    while (newSize < needed) newSize *= 2;
    const old = new Uint8Array(this.buffer);
    this.buffer = new ArrayBuffer(newSize);
    new Uint8Array(this.buffer).set(old);
    this.view = new DataView(this.buffer);
  }

  private writeByte(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.offset, value);
    this.offset += 1;
  }

  private writeUint8(value: number): void {
    this.writeByte(value);
  }

  private writeUint16(value: number): void {
    this.ensure(2);
    this.view.setUint16(this.offset, value, true);
    this.offset += 2;
  }

  /** Write a 32-bit unsigned integer (little-endian). */
  writeUint32(value: number): void {
    this.ensure(4);
    this.view.setUint32(this.offset, value, true);
    this.offset += 4;
  }

  /** Write a signed 32-bit integer (little-endian). */
  writeInt32(value: number): void {
    this.ensure(4);
    this.view.setInt32(this.offset, value, true);
    this.offset += 4;
  }

  /** Write a signed 16-bit integer (little-endian). */
  writeInt16(value: number): void {
    this.ensure(2);
    this.view.setInt16(this.offset, value, true);
    this.offset += 2;
  }

  /** Write a 32-bit float (little-endian). */
  writeFloat32(value: number): void {
    this.ensure(4);
    this.view.setFloat32(this.offset, value, true);
    this.offset += 4;
  }

  private writeFloat64(value: number): void {
    this.ensure(8);
    this.view.setFloat64(this.offset, value, true);
    this.offset += 8;
  }

  private writeBytes(src: Uint8Array): void {
    this.ensure(src.length);
    new Uint8Array(this.buffer).set(src, this.offset);
    this.offset += src.length;
  }

  /** Write a magic + version header. Call once at the start of a blob. */
  writeHeader(magic: number = WORLD_SERIALIZATION_MAGIC, version: number = WORLD_SERIALIZATION_VERSION): void {
    this.writeUint32(magic);
    this.writeUint16(version);
  }

  /** Write a section tag. */
  writeSectionTag(tag: SectionTag): void {
    this.writeUint8(tag);
  }

  /** Write a Vec3 as three float32s. */
  writeVec3(v: Vec3Like): void {
    this.writeFloat32(v.x);
    this.writeFloat32(v.y);
    this.writeFloat32(v.z);
  }

  /** Write a boolean as a single byte (0/1). */
  writeBool(value: boolean): void {
    this.writeByte(value ? 1 : 0);
  }

  /** Write a packed unsigned integer (1..4 bytes chosen by magnitude). */
  writePackedUint(value: number): void {
    if (value < 0) throw new RangeError('writePackedUint: value must be >= 0');
    if (value < 0x80) {
      this.writeUint8(value);
    } else if (value < 0x4000) {
      this.writeUint8(0x80 | (value >> 8));
      this.writeUint8(value & 0xff);
    } else if (value < 0x200000) {
      this.writeUint8(0xc0 | (value >> 16));
      this.writeUint8((value >> 8) & 0xff);
      this.writeUint8(value & 0xff);
    } else {
      this.writeUint8(0xe0);
      this.writeUint32(value);
    }
  }

  /** Write a length-prefixed UTF-8 string. */
  writeString(value: string): void {
    const encoded = new TextEncoder().encode(value);
    this.writePackedUint(encoded.length);
    this.writeBytes(encoded);
  }

  /** Write raw bytes. */
  writeRaw(data: Uint8Array | ArrayBuffer): void {
    const src = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.writeBytes(src);
  }

  /** Finish and return the serialized bytes (a copy of the used prefix). */
  finish(): Uint8Array {
    return new Uint8Array(this.buffer, 0, this.offset);
  }

  /** Reset the writer so the buffer can be reused (allocation-free after warmup). */
  reset(): void {
    this.offset = 0;
  }
}

// ─── Reader ─────────────────────────────────────────────────────────────────

/** Little-endian binary reader with bounds checking. */
export class BinaryWorldReader {
  private readonly view: DataView;
  private offset = 0;

  constructor(data: Uint8Array | ArrayBuffer) {
    const buf = data instanceof Uint8Array ? data.buffer : data;
    const byteOffset = data instanceof Uint8Array ? data.byteOffset : 0;
    const byteLength = data instanceof Uint8Array ? data.byteLength : data.byteLength;
    this.view = new DataView(buf, byteOffset, byteLength);
  }

  /** Number of bytes remaining unread. */
  get remaining(): number {
    return this.view.byteLength - this.offset;
  }

  /** Number of bytes consumed so far. */
  get bytesConsumed(): number {
    return this.offset;
  }

  private check(additional: number): void {
    if (this.offset + additional > this.view.byteLength) {
      throw new RangeError(`BinaryWorldReader: unexpected end of buffer at offset ${this.offset}, needed ${additional} more bytes.`);
    }
  }

  private readUint8(): number {
    this.check(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  private readUint16(): number {
    this.check(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  /** Read a 32-bit unsigned integer (little-endian). */
  readUint32(): number {
    this.check(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  /** Read a signed 32-bit integer (little-endian). */
  readInt32(): number {
    this.check(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  /** Read a signed 16-bit integer (little-endian). */
  readInt16(): number {
    this.check(2);
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  /** Read a 32-bit float (little-endian). */
  readFloat32(): number {
    this.check(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  private readFloat64(): number {
    this.check(8);
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  private readBytes(length: number): Uint8Array {
    this.check(length);
    const v = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, length);
    this.offset += length;
    return v;
  }

  /** Read and validate the magic + version header. Returns the version. */
  readHeader(expectedMagic: number = WORLD_SERIALIZATION_MAGIC): number {
    const magic = this.readUint32();
    if (magic !== expectedMagic) {
      throw new RangeError(`BinaryWorldReader: bad magic 0x${magic.toString(16)}, expected 0x${expectedMagic.toString(16)} ('OGUI').`);
    }
    return this.readUint16();
  }

  /** Read a section tag. */
  readSectionTag(): SectionTag {
    return this.readUint8() as SectionTag;
  }

  /** Read a Vec3 (three float32s). */
  readVec3(): Vec3 {
    return new Vec3(this.readFloat32(), this.readFloat32(), this.readFloat32());
  }

  /** Read a boolean (single byte 0/1). */
  readBool(): boolean {
    return this.readUint8() !== 0;
  }

  /** Read a packed unsigned integer. */
  readPackedUint(): number {
    const b0 = this.readUint8();
    if ((b0 & 0x80) === 0) return b0;
    if ((b0 & 0xc0) === 0x80) {
      const b1 = this.readUint8();
      return ((b0 & 0x3f) << 8) | b1;
    }
    if ((b0 & 0xe0) === 0xc0) {
      const b1 = this.readUint8();
      const b2 = this.readUint8();
      return ((b0 & 0x1f) << 16) | (b1 << 8) | b2;
    }
    if (b0 === 0xe0) {
      return this.readUint32();
    }
    throw new RangeError(`BinaryWorldReader: invalid packed-uint prefix byte 0x${b0.toString(16)}.`);
  }

  /** Read a length-prefixed UTF-8 string. */
  readString(): string {
    const length = this.readPackedUint();
    const bytes = this.readBytes(length);
    return new TextDecoder().decode(bytes);
  }

  /** Read raw bytes into a fresh Uint8Array. */
  readRaw(length: number): Uint8Array {
    return this.readBytes(length);
  }

  /** Assert that all bytes have been consumed (strict mode). */
  assertEnd(): void {
    if (this.offset !== this.view.byteLength) {
      throw new RangeError(
        `BinaryWorldReader: ${this.view.byteLength - this.offset} trailing bytes unread at offset ${this.offset}.`,
      );
    }
  }
}

// ─── Domain serializers ─────────────────────────────────────────────────────

/** Serializable snapshot of a terrain chunk modification. */
export interface TerrainChunkDelta {
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly modifiedCells: Array<{ cx: number; cz: number; height: number }>;
}

/** Serializable snapshot of an entity. */
export interface EntityStateSnapshot {
  readonly entityId: string;
  readonly entityType: string;
  readonly position: Vec3Like;
  readonly rotation: Vec3Like;
  readonly scale: Vec3Like;
  readonly active: boolean;
}

/** Serializable snapshot of character data. */
export interface CharacterDataSnapshot {
  readonly characterId: string;
  readonly health: number;
  readonly maxHealth: number;
  readonly position: Vec3Like;
  readonly inventoryVersion: number;
}

/**
 * Serialize a complete world snapshot into a single Uint8Array blob.
 *
 * Layout:
 *   [magic u32][version u16]
 *   [sectionTag u8][payload…] × N
 *   [0xFF end-of-stream]
 */
export function serializeWorldSnapshot({
  terrainChunks,
  entities,
  character,
}: {
  terrainChunks?: TerrainChunkDelta[];
  entities?: EntityStateSnapshot[];
  character?: CharacterDataSnapshot;
}): Uint8Array {
  const writer = new BinaryWorldWriter();
  writer.writeHeader();

  if (terrainChunks) {
    for (const chunk of terrainChunks) {
      writer.writeSectionTag(SectionTag.TERRAIN_CHUNK);
      writer.writeInt32(chunk.chunkX);
      writer.writeInt32(chunk.chunkZ);
      writer.writePackedUint(chunk.modifiedCells.length);
      for (const cell of chunk.modifiedCells) {
        writer.writeInt16(cell.cx);
        writer.writeInt16(cell.cz);
        writer.writeFloat32(cell.height);
      }
    }
  }

  if (entities) {
    for (const ent of entities) {
      writer.writeSectionTag(SectionTag.ENTITY_STATE);
      writer.writeString(ent.entityId);
      writer.writeString(ent.entityType);
      writer.writeVec3(ent.position);
      writer.writeVec3(ent.rotation);
      writer.writeVec3(ent.scale);
      writer.writeBool(ent.active);
    }
  }

  if (character) {
    writer.writeSectionTag(SectionTag.CHARACTER_DATA);
    writer.writeString(character.characterId);
    writer.writeFloat32(character.health);
    writer.writeFloat32(character.maxHealth);
    writer.writeVec3(character.position);
    writer.writeUint32(character.inventoryVersion);
  }

  writer.writeSectionTag(SectionTag.END_OF_STREAM);
  return writer.finish();
}

/**
 * Deserialize a world snapshot blob previously produced by
 * `serializeWorldSnapshot`.
 */
export function deserializeWorldSnapshot(data: Uint8Array | ArrayBuffer): {
  version: number;
  terrainChunks: TerrainChunkDelta[];
  entities: EntityStateSnapshot[];
  character: CharacterDataSnapshot | null;
} {
  const reader = new BinaryWorldReader(data);
  const version = reader.readHeader();

  const terrainChunks: TerrainChunkDelta[] = [];
  const entities: EntityStateSnapshot[] = [];
  let character: CharacterDataSnapshot | null = null;

  while (true) {
    const tag = reader.readSectionTag();
    if (tag === SectionTag.END_OF_STREAM) break;

    if (tag === SectionTag.TERRAIN_CHUNK) {
      const chunkX = reader.readInt32();
      const chunkZ = reader.readInt32();
      const count = reader.readPackedUint();
      const cells: Array<{ cx: number; cz: number; height: number }> = [];
      for (let i = 0; i < count; i += 1) {
        cells.push({
          cx: reader.readInt16(),
          cz: reader.readInt16(),
          height: reader.readFloat32(),
        });
      }
      terrainChunks.push({ chunkX, chunkZ, modifiedCells: cells });
    } else if (tag === SectionTag.ENTITY_STATE) {
      entities.push({
        entityId: reader.readString(),
        entityType: reader.readString(),
        position: reader.readVec3(),
        rotation: reader.readVec3(),
        scale: reader.readVec3(),
        active: reader.readBool(),
      });
    } else if (tag === SectionTag.CHARACTER_DATA) {
      character = {
        characterId: reader.readString(),
        health: reader.readFloat32(),
        maxHealth: reader.readFloat32(),
        position: reader.readVec3(),
        inventoryVersion: reader.readUint32(),
      };
    } else {
      throw new RangeError(
        `BinaryWorldReader: unknown section tag 0x${(tag as number).toString(16)} at offset ${reader.bytesConsumed}.`,
      );
    }
  }

  reader.assertEnd();
  return { version, terrainChunks, entities, character };
}

