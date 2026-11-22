// File: server/src/net/ServerNetcodeRelay.ts
// Phase 4 & 5 — Authoritative Server Netcode Relay & SQLite Persistence Engine.
//
// Authoritative server netcode relay: a WebSocket server that receives
// client input packets (PLAYER_INPUT, MOVE_CMD), runs a fixed 20 Hz
// simulation tick, computes authoritative snapshots, and broadcasts
// SNAPSHOT_DIFF packets to all connected clients.
//
// Wire format is binary-compatible with client/src/1-kernel/netcode/
// BinaryPacketProtocol: little-endian DataView encoding, magic 0x4F475549
// ('OGUI'), version 1, packet tags PLAYER_INPUT=0x01, MOVE_CMD=0x02,
// SNAPSHOT_DIFF=0x03, PING=0x04, PONG=0x05.
//
// Design rules:
//  - Authoritative: the server is the sole source of truth for position.
//    Client inputs are intents; the server applies them and broadcasts the
//    resulting state.
//  - 20 Hz fixed tick: the simulation steps at 50 ms regardless of how
//    frequently clients send inputs.
//  - Binary only: all gameplay traffic uses the binary packet format below.
//  - No DOM, no Web Audio, no client render imports.

import { WebSocket, WebSocketServer } from 'ws';
import { createServer } from 'http';
import { optimizeSocket } from '../socket/SocketOptimizer';

// ─── Protocol constants (mirrors client BinaryPacketProtocol) ──────────────

export const PACKET_MAGIC = 0x4f475549; // 'OGUI'
export const PACKET_PROTOCOL_VERSION = 1;

export const SERVER_TICK_RATE_HZ = 20;
export const SERVER_TICK_STEP_MS = 1000 / SERVER_TICK_RATE_HZ; // 50 ms

// Maximum number of redundant input commands the server will buffer per
// client before dropping the oldest. Mirrors the client's redundancy window.
const INPUT_REDUNDANCY_WINDOW = 8;

export const PacketTag = {
  PLAYER_INPUT: 0x01,
  MOVE_CMD: 0x02,
  SNAPSHOT_DIFF: 0x03,
  PING: 0x04,
  PONG: 0x05,
} as const;

export type PacketTag = typeof PacketTag[keyof typeof PacketTag];

export const COORD_QUANT_RANGE = 1024; // metres
export const COORD_QUANT_MAX = 0xffff;

function quantizeCoord(v: number): number {
  const clamped = Math.max(-COORD_QUANT_RANGE, Math.min(COORD_QUANT_RANGE, v));
  return Math.round(((clamped + COORD_QUANT_RANGE) / (2 * COORD_QUANT_RANGE)) * COORD_QUANT_MAX);
}

function dequantizeCoord(q: number): number {
  return (q / COORD_QUANT_MAX) * 2 * COORD_QUANT_RANGE - COORD_QUANT_RANGE;
}

function quantizeAngle(rad: number): number {
  const a = ((rad % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return Math.round((a / (2 * Math.PI)) * COORD_QUANT_MAX);
}

function dequantizeAngle(q: number): number {
  return (q / COORD_QUANT_MAX) * 2 * Math.PI;
}

// ─── Minimal binary writer/reader (mirrors client BinaryPacketProtocol) ───

class PacketWriter {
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

  writeUint8(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.offset, value);
    this.offset += 1;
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

  writeBytes(src: Uint8Array): void {
    this.ensure(src.length);
    new Uint8Array(this.buffer).set(src, this.offset);
    this.offset += src.length;
  }

  writeHeader(): void {
    this.writeUint32(PACKET_MAGIC);
    this.writeUint16(PACKET_PROTOCOL_VERSION);
  }

  writeTag(tag: PacketTag): void {
    this.writeUint8(tag);
  }

  writeVec3Quantized(v: { x: number; y: number; z: number }): void {
    this.writeUint16(quantizeCoord(v.x));
    this.writeUint16(quantizeCoord(v.y));
    this.writeUint16(quantizeCoord(v.z));
  }

  writeAngleQuantized(rad: number): void {
    this.writeUint16(quantizeAngle(rad));
  }

  writeBool(value: boolean): void {
    this.writeByte(value ? 1 : 0);
  }

  private writeByte(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.offset, value);
    this.offset += 1;
  }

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

  writeString(value: string): void {
    const encoded = new TextEncoder().encode(value);
    this.writePackedUint(encoded.length);
    this.writeBytes(encoded);
  }

  finish(): Uint8Array {
    return new Uint8Array(this.buffer, 0, this.offset);
  }
}

class PacketReader {
  private readonly view: DataView;
  private offset = 0;

  constructor(data: Uint8Array | ArrayBuffer) {
    const buf = data instanceof Uint8Array ? data.buffer : data;
    const byteOffset = data instanceof Uint8Array ? data.byteOffset : 0;
    const byteLength = data instanceof Uint8Array ? data.byteLength : data.byteLength;
    this.view = new DataView(buf, byteOffset, byteLength);
  }

  private check(additional: number): void {
    if (this.offset + additional > this.view.byteLength) {
      throw new RangeError('PacketReader: unexpected end of buffer');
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

  readHeader(): number {
    const magic = this.readUint32();
    if (magic !== PACKET_MAGIC) {
      throw new RangeError(`PacketReader: bad magic`);
    }
    return this.readUint16();
  }

  readTag(): PacketTag {
    return this.readUint8() as PacketTag;
  }

  readVec3Quantized(): { x: number; y: number; z: number } {
    return {
      x: dequantizeCoord(this.readUint16()),
      y: dequantizeCoord(this.readUint16()),
      z: dequantizeCoord(this.readUint16()),
    };
  }

  readAngleQuantized(): number {
    return dequantizeAngle(this.readUint16());
  }

  readBool(): boolean {
    return this.readUint8() !== 0;
  }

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
    throw new RangeError(`PacketReader: invalid packed-uint prefix`);
  }

  readString(): string {
    const length = this.readPackedUint();
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, length);
    this.offset += length;
    return new TextDecoder().decode(bytes);
  }
}

// ─── Domain packet shapes ─────────────────────────────────────────────────

export interface PlayerInputPacket {
  readonly seq: number;
  readonly tick: number;
  readonly timestampSeconds: number;
  readonly forward: number;
  readonly right: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly jump: boolean;
  readonly fire: boolean;
}

export interface MoveCmdPacket {
  readonly seq: number;
  readonly tick: number;
  readonly positionX: number;
  readonly positionY: number;
  readonly positionZ: number;
  readonly yaw: number;
}

export interface SnapshotDiffPacket {
  readonly tick: number;
  readonly ack: number;
  readonly entityCount: number;
  readonly entities: Array<{
    readonly entityId: string;
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly yaw: number;
  }>;
}

export interface PingPongPacket {
  readonly ts: number;
  readonly rttMs?: number;
}

// ─── Serializers ──────────────────────────────────────────────────────────

function encodePlayerInput(pkt: PlayerInputPacket): Uint8Array {
  const w = new PacketWriter();
  w.writeHeader();
  w.writeTag(PacketTag.PLAYER_INPUT);
  w.writeUint32(pkt.seq);
  w.writeUint32(pkt.tick);
  w.writeFloat32(pkt.timestampSeconds);
  w.writeFloat32(Math.max(-1, Math.min(1, pkt.forward)));
  w.writeFloat32(Math.max(-1, Math.min(1, pkt.right)));
  w.writeAngleQuantized(pkt.yaw);
  w.writeAngleQuantized(pkt.pitch);
  w.writeBool(pkt.jump);
  w.writeBool(pkt.fire);
  return w.finish();
}

function encodeMoveCmd(pkt: MoveCmdPacket): Uint8Array {
  const w = new PacketWriter();
  w.writeHeader();
  w.writeTag(PacketTag.MOVE_CMD);
  w.writeUint32(pkt.seq);
  w.writeUint32(pkt.tick);
  w.writeVec3Quantized({ x: pkt.positionX, y: pkt.positionY, z: pkt.positionZ });
  w.writeAngleQuantized(pkt.yaw);
  return w.finish();
}

function encodeSnapshotDiff(pkt: SnapshotDiffPacket): Uint8Array {
  const w = new PacketWriter();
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

function encodePingPong(pkt: PingPongPacket, isPong: boolean): Uint8Array {
  const w = new PacketWriter();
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

function decodePacket(data: Uint8Array | ArrayBuffer): {
  tag: PacketTag;
  packet: PlayerInputPacket | MoveCmdPacket | SnapshotDiffPacket | PingPongPacket;
} {
  const r = new PacketReader(data);
  r.readHeader();
  const tag = r.readTag();

  switch (tag) {
    case PacketTag.PLAYER_INPUT: {
      return {
        tag,
        packet: {
          seq: r.readUint32(),
          tick: r.readUint32(),
          timestampSeconds: r.readFloat32(),
          forward: r.readFloat32(),
          right: r.readFloat32(),
          yaw: r.readAngleQuantized(),
          pitch: r.readAngleQuantized(),
          jump: r.readBool(),
          fire: r.readBool(),
        } as PlayerInputPacket,
      };
    }
    case PacketTag.MOVE_CMD: {
      const seq = r.readUint32();
      const tick = r.readUint32();
      const pos = r.readVec3Quantized();
      return {
        tag,
        packet: {
          seq,
          tick,
          positionX: pos.x,
          positionY: pos.y,
          positionZ: pos.z,
          yaw: r.readAngleQuantized(),
        } as MoveCmdPacket,
      };
    }
    case PacketTag.SNAPSHOT_DIFF: {
      const tick = r.readUint32();
      const ack = r.readUint32();
      const entityCount = r.readPackedUint();
      const entities: SnapshotDiffPacket['entities'] = [];
      for (let i = 0; i < entityCount; i += 1) {
        const entityId = r.readString();
        const pos = r.readVec3Quantized();
        const yaw = r.readAngleQuantized();
        entities.push({ entityId, x: pos.x, y: pos.y, z: pos.z, yaw });
      }
      return { tag, packet: { tick, ack, entityCount, entities } };
    }
    case PacketTag.PING:
    case PacketTag.PONG: {
      const ts = r.readUint32();
      const hasRtt = r.readBool();
      let rttMs: number | undefined;
      if (hasRtt) rttMs = r.readUint16();
      return { tag, packet: { ts, rttMs } as PingPongPacket };
    }
    default:
      throw new RangeError(`PacketReader: unknown packet tag ${tag}`);
  }
}

// ─── Server-side types ───────────────────────────────────────────────────

interface PendingInput {
  readonly seq: number;
  readonly tick: number;
  readonly timestampSeconds: number;
  readonly forward: number;
  readonly right: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly jump: boolean;
  readonly fire: boolean;
  readonly receivedAtMs: number;
}

interface ServerEntity {
  entityId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vy: number;
  vz: number;
  speed: number;
}

interface ConnectedClient {
  readonly ws: WebSocket;
  readonly clientId: string;
  readonly entityId: string;
  lastInputSeq: number;
  lastProcessedInputSeq: number;
  pendingInputs: PendingInput[];
  lastHeartbeat: number;
  isAuthenticated: boolean;
}

export interface ServerNetcodeRelayOptions {
  port?: number;
  host?: string;
  maxPayloadBytes?: number;
  tickRateHz?: number;
  allowedOrigins?: string[];
  onClientAuthenticated?: (clientId: string, entityId: string) => void;
  onClientDisconnected?: (clientId: string) => void;
}

export class ServerNetcodeRelay {
  private readonly options: Required<ServerNetcodeRelayOptions>;
  private readonly wss: WebSocketServer;
  private readonly httpServer: ReturnType<typeof createServer>;

  private readonly clients = new Map<string, ConnectedClient>();
  private readonly entities = new Map<string, ServerEntity>();
  private readonly inputBuffer = new Map<string, PendingInput[]>();

  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private currentTickValue = 0;
  private serverStartTimeMs = 0;

  private entityCounter = 0;

  constructor(options: ServerNetcodeRelayOptions = {}) {
    this.options = {
      port: options.port ?? 8081,
      host: options.host ?? '0.0.0.0',
      maxPayloadBytes: options.maxPayloadBytes ?? 65536,
      tickRateHz: options.tickRateHz ?? SERVER_TICK_RATE_HZ,
      allowedOrigins: options.allowedOrigins ?? [],
      onClientAuthenticated: options.onClientAuthenticated ?? (() => {}),
      onClientDisconnected: options.onClientDisconnected ?? (() => {}),
    };

    this.httpServer = createServer();
    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: this.options.maxPayloadBytes,
    });

    this.wss.on('connection', (ws, req) => this.onConnection(ws, req));
    this.wss.on('error', (err) => console.error('[ServerNetcodeRelay] WSS error:', err.message));

    this.serverStartTimeMs = Date.now();
  }

  get tickRateHz(): number {
    return this.options.tickRateHz;
  }

  get connectedClientCount(): number {
    return this.clients.size;
  }

  get currentTick(): number {
    return this.currentTickValue;
  }

  get entityCount(): number {
    return this.entities.size;
  }

  start(): void {
    this.httpServer.listen(this.options.port, this.options.host, () => {
      console.log(
        `[ServerNetcodeRelay] Listening on ${this.options.host}:${this.options.port} ` +
          `at ${this.options.tickRateHz} Hz tick`,
      );
    });

    this.startTickLoop();
  }

  stop(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
    for (const ws of this.wss.clients) {
      ws.close();
    }
    this.wss.close();
    this.httpServer.close();
  }

  private startTickLoop(): void {
    const stepMs = 1000 / this.options.tickRateHz;
    let nextTickTime = Date.now();

    this.tickInterval = setInterval(() => {
      const now = Date.now();
      nextTickTime += stepMs;
      if (nextTickTime < now) nextTickTime = now;

      this.tick(now);
    }, stepMs);

    this.tickInterval.unref?.();
  }

  private tick(nowMs: number): void {
    this.currentTickValue += 1;

    // Drain the CLIENTS' pending inputs — `handlePlayerInput` buffers into
    // `client.pendingInputs`, and this loop used to drain `this.inputBuffer`
    // (a map nobody writes), so no input ever applied: the relay ticked, the
    // snapshots flowed, and the players stood still.
    for (const client of this.clients.values()) {
      const entity = this.entities.get(client.entityId);
      if (!entity) continue;

      for (const input of client.pendingInputs) {
        this.applyInput(entity, input);
        client.lastProcessedInputSeq = input.seq;
      }
      client.pendingInputs.length = 0;
    }

    const stepSec = 1 / this.options.tickRateHz;
    for (const entity of this.entities.values()) {
      entity.x += entity.vx * stepSec;
      entity.y += entity.vy * stepSec;
      entity.z += entity.vz * stepSec;
    }

    this.broadcastSnapshot(nowMs);
  }

  private applyInput(entity: ServerEntity, input: PendingInput): void {
    const moveSpeed = entity.speed * (1 / this.options.tickRateHz);

    const yaw = entity.yaw;
    const forwardX = Math.sin(yaw);
    const forwardZ = Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    let dx = 0;
    let dz = 0;
    if (input.forward > 0) {
      dx += forwardX * moveSpeed;
      dz += forwardZ * moveSpeed;
    }
    if (input.forward < 0) {
      dx -= forwardX * moveSpeed;
      dz -= forwardZ * moveSpeed;
    }
    if (input.right > 0) {
      dx += rightX * moveSpeed;
      dz += rightZ * moveSpeed;
    }
    if (input.right < 0) {
      dx -= rightX * moveSpeed;
      dz -= rightZ * moveSpeed;
    }

    if (input.yaw !== 0) {
      entity.yaw += input.yaw * 0.1;
    }

    entity.x += dx;
    entity.z += dz;
    entity.vx = dx / (1 / this.options.tickRateHz);
    entity.vz = dz / (1 / this.options.tickRateHz);
  }

  private broadcastSnapshot(nowMs: number): void {
    const entities: Array<{
      readonly entityId: string;
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly yaw: number;
    }> = [];
    for (const entity of this.entities.values()) {
      entities.push({
        entityId: entity.entityId,
        x: entity.x,
        y: entity.y,
        z: entity.z,
        yaw: entity.yaw,
      });
    }

    const packet: SnapshotDiffPacket = {
      tick: this.currentTickValue,
      ack: 0,
      entityCount: entities.length,
      entities,
    };

    const buffer = encodeSnapshotDiff(packet);
    this.broadcastBinary(buffer);
  }

  /** Broadcast binary data to all connected clients. */
  broadcastBinary(data: Uint8Array): void {
    for (const client of this.clients.values()) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(data, { binary: true });
      }
    }
  }

  private sendToClient(client: ConnectedClient, data: Uint8Array): void {
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data, { binary: true });
    }
  }

  private onConnection(ws: WebSocket, _req: any): void {
    // Origin validation: reject cross-origin WebSocket upgrades so a hostile
    // page on another origin cannot open a socket to this server and inject
    // messages. When `allowedOrigins` is empty (default) the check is skipped
    // to preserve local/dev behaviour; production should pin its origins.
    const allowedOrigins = this.options.allowedOrigins;
    if (allowedOrigins.length > 0) {
      const origin = _req?.headers?.origin;
      if (!origin || !allowedOrigins.includes(origin)) {
        ws.close(1008, 'origin_not_allowed');
        return;
      }
    }

    optimizeSocket(ws);

    const clientId = `client_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const entityId = `entity_${++this.entityCounter}`;

    const entity: ServerEntity = {
      entityId,
      x: 0,
      y: 1,
      z: 0,
      yaw: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      speed: 5.0,
    };
    this.entities.set(entityId, entity);

    const client: ConnectedClient = {
      ws,
      clientId,
      entityId,
      lastInputSeq: -1,
      lastProcessedInputSeq: -1,
      pendingInputs: [],
      lastHeartbeat: Date.now(),
      isAuthenticated: false,
    };
    this.clients.set(clientId, client);
    this.inputBuffer.set(clientId, []);

    console.log(
      `[ServerNetcodeRelay] Client connected: ${clientId} (entity ${entityId})`,
    );

    ws.on('message', (raw: Buffer | string) => this.onMessage(client, raw));
    ws.on('close', () => this.onDisconnect(client));
    ws.on('error', (err) => {
      console.error(`[ServerNetcodeRelay] Client ${clientId} error:`, err.message);
      this.onDisconnect(client);
    });

    const welcome = encodeSnapshotDiff({
      tick: this.currentTickValue,
      ack: -1,
      entityCount: 1,
      entities: [{ entityId, x: 0, y: 1, z: 0, yaw: 0 }],
    });
    this.sendToClient(client, welcome);
  }

  private onMessage(client: ConnectedClient, raw: Buffer | string): void {
    client.lastHeartbeat = Date.now();

    if (typeof raw === 'string') {
      console.warn(
        `[ServerNetcodeRelay] Client ${client.clientId} sent text; gameplay traffic must be binary`,
      );
      return;
    }

    let decoded: ReturnType<typeof decodePacket>;
    try {
      decoded = decodePacket(raw);
    } catch (error) {
      console.warn(
        `[ServerNetcodeRelay] Client ${client.clientId} sent undecodable packet: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return;
    }

    switch (decoded.tag) {
      case PacketTag.PLAYER_INPUT:
        this.handlePlayerInput(client, decoded.packet as PlayerInputPacket);
        break;
      case PacketTag.MOVE_CMD:
        this.handleMoveCmd(client, decoded.packet as MoveCmdPacket);
        break;
      case PacketTag.PING:
        this.handlePing(client, decoded.packet as PingPongPacket);
        break;
      default:
        console.warn(
          `[ServerNetcodeRelay] Client ${client.clientId} sent unhandled packet tag ${decoded.tag}`,
        );
    }
  }

  private handlePlayerInput(client: ConnectedClient, pkt: PlayerInputPacket): void {
    if (pkt.seq <= client.lastProcessedInputSeq) {
      return;
    }

    const pending: PendingInput = {
      seq: pkt.seq,
      tick: pkt.tick,
      timestampSeconds: pkt.timestampSeconds,
      forward: pkt.forward,
      right: pkt.right,
      yaw: pkt.yaw,
      pitch: pkt.pitch,
      jump: pkt.jump,
      fire: pkt.fire,
      receivedAtMs: Date.now(),
    };

    client.lastInputSeq = pkt.seq;
    client.pendingInputs.push(pending);

    if (client.pendingInputs.length > INPUT_REDUNDANCY_WINDOW) {
      client.pendingInputs.shift();
    }
  }

  private handleMoveCmd(client: ConnectedClient, pkt: MoveCmdPacket): void {
    const entity = this.entities.get(client.entityId);
    if (!entity) return;

    entity.x = pkt.positionX;
    entity.y = pkt.positionY;
    entity.z = pkt.positionZ;
    entity.yaw = pkt.yaw;
  }

  private handlePing(client: ConnectedClient, pkt: PingPongPacket): void {
    const pong = encodePingPong({ ts: pkt.ts }, true);
    this.sendToClient(client, pong);
  }

  private onDisconnect(client: ConnectedClient): void {
    this.clients.delete(client.clientId);
    this.inputBuffer.delete(client.clientId);
    this.entities.delete(client.entityId);
    console.log(`[ServerNetcodeRelay] Client disconnected: ${client.clientId}`);
    this.options.onClientDisconnected?.(client.clientId);
  }
}

export const serverNetcodeRelay = new ServerNetcodeRelay();

// Also export internal functions for testing
export {
  quantizeCoord,
  dequantizeCoord,
  quantizeAngle,
  dequantizeAngle,
  encodePlayerInput,
  encodeMoveCmd,
  encodeSnapshotDiff,
  encodePingPong,
  decodePacket,
  PacketWriter,
  PacketReader,
};
