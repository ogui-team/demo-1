import { describe, expect, it } from 'vitest';
import {
  BinaryPacketWriter,
  BinaryPacketReader,
  encodePlayerInput,
  encodeMoveCmd,
  encodeSnapshotDiff,
  encodePingPong,
  decodePacket,
  quantizeCoord,
  dequantizeCoord,
  quantizeAngle,
  dequantizeAngle,
  PACKET_MAGIC,
  PACKET_PROTOCOL_VERSION,
  PacketTag,
  type PlayerInputPacket,
  type MoveCmdPacket,
  type SnapshotDiffPacket,
  type PingPongPacket,
} from '../../../client/src/1-kernel/netcode/BinaryPacketProtocol';

describe('quantize/dequantize coord', () => {
  it('round-trips coordinates within range', () => {
    for (const v of [-1024, -500, 0, 123.456, 500, 1024]) {
      const q = quantizeCoord(v);
      expect(q).toBeGreaterThanOrEqual(0);
      expect(q).toBeLessThanOrEqual(0xffff);
      expect(dequantizeCoord(q)).toBeCloseTo(v, 1);
    }
  });

  it('clamps out-of-range coordinates', () => {
    expect(quantizeCoord(-2000)).toBe(quantizeCoord(-1024));
    expect(quantizeCoord(2000)).toBe(quantizeCoord(1024));
  });
});

describe('quantize/dequantize angle', () => {
  it('round-trips angles', () => {
    for (const a of [0, Math.PI / 4, Math.PI / 2, Math.PI, 3 * Math.PI / 2, 2 * Math.PI - 0.001]) {
      const q = quantizeAngle(a);
      expect(q).toBeGreaterThanOrEqual(0);
      expect(q).toBeLessThanOrEqual(0xffff);
      expect(dequantizeAngle(q)).toBeCloseTo(a % (2 * Math.PI), 1);
    }
  });
});

describe('BinaryPacketWriter / BinaryPacketReader', () => {
  it('writes and reads back header', () => {
    const w = new BinaryPacketWriter();
    w.writeHeader(PACKET_MAGIC, PACKET_PROTOCOL_VERSION);
    const bytes = w.finish();

    const r = new BinaryPacketReader(bytes);
    const version = r.readHeader(PACKET_MAGIC);
    expect(version).toBe(PACKET_PROTOCOL_VERSION);
    r.assertEnd();
  });

  it('reader rejects bad magic', () => {
    const r = new BinaryPacketReader(new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0, 0]));
    expect(() => r.readHeader(PACKET_MAGIC)).toThrow(/bad magic/);
  });

  it('round-trips Vec3 quantized', () => {
    const w = new BinaryPacketWriter();
    w.writeVec3Quantized({ x: 100, y: -50, z: 300 });
    const bytes = w.finish();

    const r = new BinaryPacketReader(bytes);
    const v = r.readVec3Quantized();
    expect(v.x).toBeCloseTo(100, 1);
    expect(v.y).toBeCloseTo(-50, 1);
    expect(v.z).toBeCloseTo(300, 1);
    r.assertEnd();
  });

  it('round-trips angle quantized', () => {
    const w = new BinaryPacketWriter();
    w.writeAngleQuantized(Math.PI);
    const bytes = w.finish();

    const r = new BinaryPacketReader(bytes);
    expect(r.readAngleQuantized()).toBeCloseTo(Math.PI, 1);
    r.assertEnd();
  });

  it('assertEnd catches trailing bytes', () => {
    const w = new BinaryPacketWriter();
    w.writeUint8(1);
    const bytes = w.finish();
    const r = new BinaryPacketReader(bytes);
    r.readUint8();
    expect(() => r.assertEnd()).not.toThrow();

    const r2 = new BinaryPacketReader(new Uint8Array([1, 2]));
    r2.readUint8();
    expect(() => r2.assertEnd()).toThrow(/trailing bytes/);
  });
});

describe('encodePlayerInput / decodePacket PLAYER_INPUT', () => {
  it('round-trips a player input packet', () => {
    const pkt: PlayerInputPacket = {
      seq: 42,
      tick: 1000,
      timestampSeconds: 16.5,
      forward: 1,
      right: -0.5,
      yaw: Math.PI / 2,
      pitch: Math.PI / 4,
      jump: true,
      fire: false,
    };
    const blob = encodePlayerInput(pkt);
    const decoded = decodePacket(blob);
    expect(decoded.tag).toBe(PacketTag.PLAYER_INPUT);
    if (decoded.tag !== PacketTag.PLAYER_INPUT) throw new Error('unreachable');
    const back = decoded.packet;
    expect(back.seq).toBe(42);
    expect(back.tick).toBe(1000);
    expect(back.timestampSeconds).toBeCloseTo(16.5, 4);
    expect(back.forward).toBeCloseTo(1, 4);
    expect(back.right).toBeCloseTo(-0.5, 4);
    expect(back.yaw).toBeCloseTo(Math.PI / 2, 1);
    expect(back.pitch).toBeCloseTo(Math.PI / 4, 1);
    expect(back.jump).toBe(true);
    expect(back.fire).toBe(false);
  });

  it('clamps forward/right into [-1, 1]', () => {
    const pkt: PlayerInputPacket = {
      seq: 1,
      tick: 1,
      timestampSeconds: 0,
      forward: 5,
      right: -5,
      yaw: 0,
      pitch: 0,
      jump: false,
      fire: false,
    };
    const blob = encodePlayerInput(pkt);
    const decoded = decodePacket(blob);
    if (decoded.tag !== PacketTag.PLAYER_INPUT) throw new Error('unreachable');
    expect(decoded.packet.forward).toBeCloseTo(1, 4);
    expect(decoded.packet.right).toBeCloseTo(-1, 4);
  });
});

describe('encodeMoveCmd / decodePacket MOVE_CMD', () => {
  it('round-trips a move command', () => {
    const pkt: MoveCmdPacket = {
      seq: 7,
      tick: 500,
      positionX: 123.4,
      positionY: -10.2,
      positionZ: 300.9,
      yaw: Math.PI,
    };
    const blob = encodeMoveCmd(pkt);
    const decoded = decodePacket(blob);
    expect(decoded.tag).toBe(PacketTag.MOVE_CMD);
    if (decoded.tag !== PacketTag.MOVE_CMD) throw new Error('unreachable');
    const back = decoded.packet;
    expect(back.seq).toBe(7);
    expect(back.tick).toBe(500);
    expect(back.positionX).toBeCloseTo(123.4, 1);
    expect(back.positionY).toBeCloseTo(-10.2, 1);
    expect(back.positionZ).toBeCloseTo(300.9, 1);
    expect(back.yaw).toBeCloseTo(Math.PI, 1);
  });
});

describe('encodeSnapshotDiff / decodePacket SNAPSHOT_DIFF', () => {
  it('round-trips a snapshot diff with entities', () => {
    const pkt: SnapshotDiffPacket = {
      tick: 1234,
      ack: 56,
      entityCount: 2,
      entities: [
        { entityId: 'ent_a', x: 10, y: 0, z: 20, yaw: 0 },
        { entityId: 'ent_b', x: -5, y: 2, z: 8, yaw: Math.PI },
      ],
    };
    const blob = encodeSnapshotDiff(pkt);
    const decoded = decodePacket(blob);
    expect(decoded.tag).toBe(PacketTag.SNAPSHOT_DIFF);
    if (decoded.tag !== PacketTag.SNAPSHOT_DIFF) throw new Error('unreachable');
    const back = decoded.packet;
    expect(back.tick).toBe(1234);
    expect(back.ack).toBe(56);
    expect(back.entityCount).toBe(2);
    expect(back.entities).toHaveLength(2);
    expect(back.entities[0].entityId).toBe('ent_a');
    expect(back.entities[0].x).toBeCloseTo(10, 1);
    expect(back.entities[0].yaw).toBeCloseTo(0, 1);
    expect(back.entities[1].entityId).toBe('ent_b');
    expect(back.entities[1].yaw).toBeCloseTo(Math.PI, 1);
  });
});

describe('encodePingPong / decodePacket PING/PONG', () => {
  it('round-trips a PING with RTT', () => {
    const pkt: PingPongPacket = { ts: 999, rttMs: 42 };
    const blob = encodePingPong(pkt, false);
    const decoded = decodePacket(blob);
    if (decoded.tag !== PacketTag.PING) throw new Error('unreachable');
    expect(decoded.tag).toBe(PacketTag.PING);
    expect(decoded.packet.ts).toBe(999);
    expect(decoded.packet.rttMs).toBe(42);
  });

  it('round-trips a PONG without RTT', () => {
    const pkt: PingPongPacket = { ts: 999 };
    const blob = encodePingPong(pkt, true);
    const decoded = decodePacket(blob);
    if (decoded.tag !== PacketTag.PONG) throw new Error('unreachable');
    expect(decoded.tag).toBe(PacketTag.PONG);
    expect(decoded.packet.ts).toBe(999);
    expect(decoded.packet.rttMs).toBeUndefined();
  });

  it('throws on unknown packet tag', () => {
    const w = new BinaryPacketWriter();
    w.writeHeader(PACKET_MAGIC, PACKET_PROTOCOL_VERSION);
    w.writeTag(0x99 as PacketTag); // unknown tag
    const blob = w.finish();
    expect(() => decodePacket(blob)).toThrow(/unknown packet tag/);
  });
});
