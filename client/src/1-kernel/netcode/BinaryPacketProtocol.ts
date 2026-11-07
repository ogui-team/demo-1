// File: client/src/1-kernel/netcode/BinaryPacketProtocol.ts
// Phase 4 — Deterministic Time & Task Scheduler Core (netcode layer).
//
// High-performance binary (de)serialization for player-input packets,
// move commands and server snapshot diffs, built on `Uint8Array` + `DataView`
// with little-endian writes and bounds-checked reads. Position/rotation
// coordinates are quantized to 16-bit half-float-style packed integers to
// shrink wire bandwidth; the same quantization constant must be used by client
// and server (the value is part of the protocol and never assumed).
//
// Design rules:
//  - Data-driven only: pure buffers, no DOM / WebRTC / Socket imports.
//  - Deterministic: same input → same byte stream; no Math.random.
//  - Bounds-checked reader; throws on truncated or corrupt packets.
//  - One quantization constant per axis range, shared client↔server.

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

function toVec3(v: Vec3Like): Vec3 {
  return new Vec3(v.x, v.y, v.z);
}

// ─── Protocol constants ─────────────────────────────────────────────────────

/** Packet magic: 'OGUI' (0x4F475549), first 4 bytes of every packet. */
export const PACKET_MAGIC = 0x4f475549;

/** Current wire protocol version. Bump when the packet layout changes. */
export const PACKET_PROTOCOL_VERSION = 1;

export const PacketTag = {
  PLAYER_INPUT: 0x01,
  MOVE_CMD: 0x02,
  SNAPSHOT_DIFF: 0x03,
  PING: 0x04,
  PONG: 0x05,
  END_OF_STREAM: 0xFF,
} as const;

export type PacketTag = typeof PacketTag[keyof typeof PacketTag];

/** Quantization: world range [-RANGE, RANGE] mapped to uint16 [0, 65535]. */
export const COORD_QUANT_RANGE = 1024; // metres
export const COORD_QUANT_MAX = 0xffff;

/** Quantize a coordinate into [0, 65535]. */
export function quantizeCoord(v: number): number {
  const clamped = Math.max(-COORD_QUANT_RANGE, Math.min(COORD_QUANT_RANGE, v));
  return Math.round(((clamped + COORD_QUANT_RANGE) / (2 * COORD_QUANT_RANGE)) * COORD_QUANT_MAX);
}

/** Dequantize a uint16 back into a coordinate. */
export function dequantizeCoord(q: number): number {
  return (q / COORD_QUANT_MAX) * 2 * COORD_QUANT_RANGE - COORD_QUANT_RANGE;
}

/** Quantize a rotation angle [0, 2π) into [0, 65535]. */
export function quantizeAngle(rad: number): number {
  const a = ((rad % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return Math.round((a / (2 * Math.PI)) * COORD_QUANT_MAX);
}

/** Dequantize a uint16 back into a rotation angle [0, 2π). */
export function dequantizeAngle(q: number): number {
  return (q / COORD_QUANT_MAX) * 2 * Math.PI;
}

// ─── Writer ─────────────────────────────────────────────────────────────────

/** Growable little-endian binary packet writer. */
export class BinaryPacketWriter {
  private buffer: ArrayBuffer;
  private view: DataView;
  private offset = 0;

  constructor(initialCapacity = 1024) {
    this.buffer = new ArrayBuffer(initialCapacity);
    this.view = new DataView(this.buffer);
  }

  get length(): number {
    return this.offset;
  }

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

  writeUint8(value: number): void {
    this.writeByte(value);
  }

  writeUint16(value: number): void {
    this.ensure(2);
    this.view.setUint16(this.offset, value, true);
    this.offset += 2;
  }

  writeUint32(value: number): void {
    this.ensure(4);
    this.view.setUint32(this.offset, value, true);
    this.offset += 4;
  }

  writeFloat32(value: number): void {
    this.ensure(4);
    this.view.setFloat32(this.offset, value, true);
    this.offset += 4;
  }

  private writeBytes(src: Uint8Array): void {
    this.ensure(src.length);
    new Uint8Array(this.buffer).set(src, this.offset);
    this.offset += src.length;
  }

  /** Write magic + protocol version header. */
  writeHeader(magic: number = PACKET_MAGIC, version: number = PACKET_PROTOCOL_VERSION): void {
    this.writeUint32(magic);
    this.writeUint16(version);
  }

  /** Write a packet type tag. */
  writeTag(tag: PacketTag): void {
    this.writeUint8(tag);
  }

  /** Write a Vec3 as quantized uint16 x/y/z (6 bytes). */
  writeVec3Quantized(v: Vec3Like): void {
    this.writeUint16(quantizeCoord(v.x));
    this.writeUint16(quantizeCoord(v.y));
    this.writeUint16(quantizeCoord(v.z));
  }

  /** Write a rotation angle as quantized uint16 (2 bytes). */
  writeAngleQuantized(rad: number): void {
    this.writeUint16(quantizeAngle(rad));
  }

  /** Write a boolean as a single byte. */
  writeBool(value: boolean): void {
    this.writeByte(value ? 1 : 0);
  }

  /** Write a packed variable-length unsigned integer. */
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

  /** Finish and return the serialized bytes (copy of the used prefix). */
  finish(): Uint8Array {
    return new Uint8Array(this.buffer, 0, this.offset);
  }

  /** Reset for reuse (allocation-free after warmup). */
  reset(): void {
    this.offset = 0;
  }
}

// ─── Reader ─────────────────────────────────────────────────────────────────

/** Little-endian binary packet reader with bounds checking. */
export class BinaryPacketReader {
  private readonly view: DataView;
  private offset = 0;

  constructor(data: Uint8Array | ArrayBuffer) {
    const buf = data instanceof Uint8Array ? data.buffer : data;
    const byteOffset = data instanceof Uint8Array ? data.byteOffset : 0;
    const byteLength = data instanceof Uint8Array ? data.byteLength : data.byteLength;
    this.view = new DataView(buf, byteOffset, byteLength);
  }

  get remaining(): number {
    return this.view.byteLength - this.offset;
  }

  private check(additional: number): void {
    if (this.offset + additional > this.view.byteLength) {
      throw new RangeError(
        `BinaryPacketReader: unexpected end of buffer at offset ${this.offset}, needed ${additional} more bytes.`,
      );
    }
  }

  readUint8(): number {
    this.check(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  readUint16(): number {
    this.check(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readUint32(): number {
    this.check(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readFloat32(): number {
    this.check(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  private readBytes(length: number): Uint8Array {
    this.check(length);
    const v = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, length);
    this.offset += length;
    return v;
  }

  /** Read and validate magic + version. Returns the version. */
  readHeader(expectedMagic: number = PACKET_MAGIC): number {
    const magic = this.readUint32();
    if (magic !== expectedMagic) {
      throw new RangeError(`BinaryPacketReader: bad magic 0x${magic.toString(16)}, expected 0x${expectedMagic.toString(16)} ('OGUI').`);
    }
    return this.readUint16();
  }

  /** Read a packet type tag. */
  readTag(): PacketTag {
    return this.readUint8() as PacketTag;
  }

  /** Read a quantized Vec3 (6 bytes). */
  readVec3Quantized(): Vec3 {
    return new Vec3(
      dequantizeCoord(this.readUint16()),
      dequantizeCoord(this.readUint16()),
      dequantizeCoord(this.readUint16()),
    );
  }

  /** Read a quantized rotation angle (2 bytes). */
  readAngleQuantized(): number {
    return dequantizeAngle(this.readUint16());
  }

  /** Read a boolean (single byte). */
  readBool(): boolean {
    return this.readUint8() !== 0;
  }

  /** Read a packed variable-length unsigned integer. */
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
    if (b0 === 0xe0) return this.readUint32();
    throw new RangeError(`BinaryPacketReader: invalid packed-uint prefix 0x${b0.toString(16)}.`);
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

  /** Assert all bytes consumed (strict mode). */
  assertEnd(): void {
    if (this.offset !== this.view.byteLength) {
      throw new RangeError(
        `BinaryPacketReader: ${this.view.byteLength - this.offset} trailing bytes unread at offset ${this.offset}.`,
      );
    }
  }

  /** Bytes consumed so far. */
  get bytesConsumed(): number {
    return this.offset;
  }
}

// ─── Domain packet shapes ───────────────────────────────────────────────────

/** Client → server player input. */
export interface PlayerInputPacket {
  readonly seq: number;
  readonly tick: number;
  readonly timestampSeconds: number;
  readonly forward: number; // [-1, 1]
  readonly right: number; // [-1, 1]
  readonly yaw: number; // radians [0, 2π)
  readonly pitch: number; // radians [-π/2, π/2]
  readonly jump: boolean;
  readonly fire: boolean;
}

/** Client → server move command (quantized, bandwidth-friendly). */
export interface MoveCmdPacket {
  readonly seq: number;
  readonly tick: number;
  readonly positionX: number; // quantized
  readonly positionY: number;
  readonly positionZ: number;
  readonly yaw: number; // quantized angle
}

/** Server → client snapshot diff (sparse entity delta). */
export interface SnapshotDiffPacket {
  readonly tick: number;
  readonly ack: number; // last processed client input seq
  readonly entityCount: number;
  /** Per entity: [entityIdString, x, y, z, yaw] (quantized). */
  readonly entities: Array<{ entityId: string; x: number; y: number; z: number; yaw: number }>;
}

/** Client ↔ server ping/pong. */
export interface PingPongPacket {
  readonly ts: number; // client clock reading (echoed back in pong)
  readonly rttMs?: number; // client-measured RTT from previous pong (ping only)
}

// ─── Serializers ────────────────────────────────────────────────────────────

/** Serialize a PlayerInputPacket into a Uint8Array blob. */
export function encodePlayerInput(pkt: PlayerInputPacket): Uint8Array {
  const w = new BinaryPacketWriter();
  w.writeHeader();
  w.writeTag(PacketTag.PLAYER_INPUT);
  w.writeUint32(pkt.seq);
  w.writeUint32(pkt.tick);
  w.writeFloat32(pkt.timestampSeconds);
  w.writeFloat32(clampUnit(pkt.forward));
  w.writeFloat32(clampUnit(pkt.right));
  w.writeAngleQuantized(pkt.yaw);
  w.writeAngleQuantized(pkt.pitch);
  w.writeBool(pkt.jump);
  w.writeBool(pkt.fire);
  return w.finish();
}

/** Serialize a MoveCmdPacket into a Uint8Array blob. */
export function encodeMoveCmd(pkt: MoveCmdPacket): Uint8Array {
  const w = new BinaryPacketWriter();
  w.writeHeader();
  w.writeTag(PacketTag.MOVE_CMD);
  w.writeUint32(pkt.seq);
  w.writeUint32(pkt.tick);
  w.writeVec3Quantized({ x: pkt.positionX, y: pkt.positionY, z: pkt.positionZ });
  w.writeAngleQuantized(pkt.yaw);
  return w.finish();
}

/** Serialize a SnapshotDiffPacket into a Uint8Array blob. */
export function encodeSnapshotDiff(pkt: SnapshotDiffPacket): Uint8Array {
  const w = new BinaryPacketWriter();
  w.writeHeader();
  w.writeTag(PacketTag.SNAPSHOT_DIFF);
  w.writeUint32(pkt.tick);
  w.writeUint32(pkt.ack);
  w.writePackedUint(pkt.entityCount);
  for (const e of pkt.entities) {
    w.writeString(e.entityId);
    w.writeVec3Quantized({ x: e.x, y: e.y, z: e.z });
    w.writeAngleQuantized(e.yaw);
  }
  return w.finish();
}

/** Serialize a PingPongPacket into a Uint8Array blob. */
export function encodePingPong(pkt: PingPongPacket, isPong: boolean): Uint8Array {
  const w = new BinaryPacketWriter();
  w.writeHeader();
  w.writeTag(isPong ? PacketTag.PONG : PacketTag.PING);
  w.writeUint32(pkt.ts);
  if (!isPong && pkt.rttMs !== undefined) {
    w.writeBool(true);
    w.writeUint16(pkt.rttMs);
  } else {
    w.writeBool(false);
  }
  return w.finish();
}

/** Deserialize a packet blob into a typed packet object. */
export function decodePacket(data: Uint8Array | ArrayBuffer):
  | { tag: typeof PacketTag.PLAYER_INPUT; packet: PlayerInputPacket }
  | { tag: typeof PacketTag.MOVE_CMD; packet: MoveCmdPacket }
  | { tag: typeof PacketTag.SNAPSHOT_DIFF; packet: SnapshotDiffPacket }
  | { tag: typeof PacketTag.PING | typeof PacketTag.PONG; packet: PingPongPacket } {
  const r = new BinaryPacketReader(data);
  const version = r.readHeader();
  const tag = r.readTag();

  switch (tag) {
    case PacketTag.PLAYER_INPUT: {
      const seq = r.readUint32();
      const tick = r.readUint32();
      const timestampSeconds = r.readFloat32();
      const forward = r.readFloat32();
      const right = r.readFloat32();
      const yaw = r.readAngleQuantized();
      const pitch = r.readAngleQuantized();
      const jump = r.readBool();
      const fire = r.readBool();
      r.assertEnd();
      return {
        tag: PacketTag.PLAYER_INPUT,
        packet: { seq, tick, timestampSeconds, forward, right, yaw, pitch, jump, fire },
      };
    }
    case PacketTag.MOVE_CMD: {
      const seq = r.readUint32();
      const tick = r.readUint32();
      const pos = r.readVec3Quantized();
      const yaw = r.readAngleQuantized();
      r.assertEnd();
      return {
        tag: PacketTag.MOVE_CMD,
        packet: { seq, tick, positionX: pos.x, positionY: pos.y, positionZ: pos.z, yaw },
      };
    }
    case PacketTag.SNAPSHOT_DIFF: {
      const tick = r.readUint32();
      const ack = r.readUint32();
      const entityCount = r.readPackedUint();
      const entities: Array<{ entityId: string; x: number; y: number; z: number; yaw: number }> = [];
      for (let i = 0; i < entityCount; i += 1) {
        const entityId = r.readString();
        const pos = r.readVec3Quantized();
        const yaw = r.readAngleQuantized();
        entities.push({ entityId, x: pos.x, y: pos.y, z: pos.z, yaw });
      }
      r.assertEnd();
      return { tag: PacketTag.SNAPSHOT_DIFF, packet: { tick, ack, entityCount, entities } };
    }
    case PacketTag.PING:
    case PacketTag.PONG: {
      const ts = r.readUint32();
      const hasRtt = r.readBool();
      let rttMs: number | undefined;
      if (hasRtt) rttMs = r.readUint16();
      r.assertEnd();
      return {
        tag,
        packet: { ts, rttMs },
      };
    }
    default:
      throw new RangeError(`BinaryPacketReader: unknown packet tag 0x${tag.toString(16)}.`);
  }
}

function clampUnit(v: number): number {
  return Math.max(-1, Math.min(1, v));
}
