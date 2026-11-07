// File: test/server/integration/ServerEndToEndLoop.test.ts
// @vitest-environment node

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  ServerNetcodeRelay,
  encodePlayerInput,
  encodeMoveCmd,
  decodePacket,
  PacketTag,
  type PlayerInputPacket,
  type SnapshotDiffPacket,
} from '../../../server/src/net/ServerNetcodeRelay';
import { AuthoritativeServerWorldLoop } from '../../../server/src/game/AuthoritativeServerWorldLoop';
import { SQLiteAccountDatabase } from '../../../server/src/db/SQLiteAccountDatabase';
import { ServerRateLimiter } from '../../../server/src/security/ServerRateLimiter';

// ─── Mock WebSocket ──────────────────────────────────────────────────────────

class MockWebSocket {
  readyState = WebSocket.OPEN;
  readonly id: string;
  private readonly messages: Array<{ data: Uint8Array }> = [];
  private readonly handlers: Map<string, Array<(event: { data: unknown }) => void>> = new Map();

  constructor(id: string) {
    this.id = id;
  }

  send(data: Uint8Array): void {
    this.messages.push({ data });
  }

  addEventListener(type: string, handler: (event: { data: unknown }) => void): void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, []);
    }
    this.handlers.get(type)!.push(handler);
  }

  removeEventListener(type: string, handler: (event: { data: unknown }) => void): void {
    const handlers = this.handlers.get(type);
    if (handlers) {
      const idx = handlers.indexOf(handler);
      if (idx >= 0) handlers.splice(idx, 1);
    }
  }

  close(): void {
    this.readyState = WebSocket.CLOSED;
  }

  receive(data: Uint8Array): void {
    const handlers = this.handlers.get('message');
    if (handlers) {
      for (const handler of handlers) {
        handler({ data });
      }
    }
  }

  get allMessages(): Array<{ data: Uint8Array }> {
    return this.messages;
  }

  injectMessage(data: Uint8Array | string): void {
    this.handleMessage(data);
  }

  private handleMessage(data: Uint8Array | string): void {
    const handlers = this.handlers.get('message');
    if (handlers) {
      for (const handler of handlers) {
        handler({ data });
      }
    }
  }
}

// ─── Test helpers ────────────────────────────────────────────────────────────

function makePlayerInputPacket(
  seq: number,
  tick: number,
  forward: number,
  right: number,
  yaw: number,
  pitch: number,
  jump = false,
  fire = false
): Uint8Array {
  return encodePlayerInput({
    seq,
    tick,
    timestampSeconds: Date.now() / 1000,
    forward,
    right,
    yaw,
    pitch,
    jump,
    fire,
  });
}

function decodeSnapshotDiff(buffer: Uint8Array): SnapshotDiffPacket {
  const decoded = decodePacket(buffer);
  if (decoded.tag !== PacketTag.SNAPSHOT_DIFF) {
    throw new Error(`Expected SNAPSHOT_DIFF, got tag ${decoded.tag}`);
  }
  return decoded.packet as SnapshotDiffPacket;
}

// ─── Test suite ──────────────────────────────────────────────────────────────

describe('ServerNetcodeRelay End-to-End Integration', () => {
  const CLIENT_COUNT = 10;

  // Declare with ! since they're initialized in beforeEach
  let netcode!: ServerNetcodeRelay;
  let world!: AuthoritativeServerWorldLoop;
  let rateLimiter!: ServerRateLimiter;
  let db!: SQLiteAccountDatabase;
  const clients: Map<string, { ws: MockWebSocket; clientId: string; entityId: string }> = new Map();

  beforeEach(() => {
    db = new SQLiteAccountDatabase(':memory:');
    netcode = new ServerNetcodeRelay({ port: 0, maxPayloadBytes: 65536 });
    rateLimiter = new ServerRateLimiter();
    world = new AuthoritativeServerWorldLoop({ netcode, db });
  });

  afterEach(() => {
    netcode.stop();
    world.stop();
    db.close();
    clients.clear();
  });

  it('should accept 10 concurrent client connections', () => {
    for (let i = 0; i < CLIENT_COUNT; i += 1) {
      const clientId = `client_${i}`;
      const entityId = `entity_${i}`;
      const ws: any = new MockWebSocket(clientId);

      netcode['clients'].set(clientId, {
        ws,
        clientId,
        entityId,
        lastInputSeq: -1,
        lastProcessedInputSeq: -1,
        pendingInputs: [],
        lastHeartbeat: Date.now(),
        isAuthenticated: true,
      });
      netcode['entities'].set(entityId, {
        entityId,
        x: 0,
        y: 1,
        z: 0,
        yaw: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        speed: 5.0,
      });

      clients.set(clientId, { ws, clientId, entityId });
    }

    expect(netcode.connectedClientCount).toBe(CLIENT_COUNT);
    expect(world.entityCount).toBe(CLIENT_COUNT);
  });

  it('should process movement inputs from all clients', () => {
    const nc = netcode as any;

    for (let i = 0; i < CLIENT_COUNT; i += 1) {
      const clientId = `client_${i}`;
      const entityId = `entity_${i}`;
      const ws: any = new MockWebSocket(clientId);

      nc.clients.set(clientId, {
        ws,
        clientId,
        entityId,
        lastInputSeq: -1,
        lastProcessedInputSeq: -1,
        pendingInputs: [],
        lastHeartbeat: Date.now(),
        isAuthenticated: true,
      });
      nc.entities.set(entityId, {
        entityId,
        x: i * 10,
        y: 1,
        z: i * 10,
        yaw: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        speed: 5.0,
      });

      clients.set(clientId, { ws, clientId, entityId });
    }

    for (let i = 0; i < CLIENT_COUNT; i += 1) {
      const clientId = `client_${i}`;
      const packet = makePlayerInputPacket(i, i, 1, 0, 0, 0, false, false);
      netcode['handlePlayerInput'](
        nc.clients.get(clientId)!,
        packet as unknown as PlayerInputPacket
      );
    }

    world.tick(Date.now());

    const entity0 = world.getEntity('entity_0')!;
    expect(entity0).toBeDefined();
    expect(entity0.position.x).toBeGreaterThan(0);
  });

  it('should handle client disconnection and reconnection', () => {
    const clientId = 'client_0';
    const entityId = 'entity_0';
    const ws: any = new MockWebSocket(clientId);

    netcode['clients'].set(clientId, {
      ws,
      clientId,
      entityId,
      lastInputSeq: -1,
      lastProcessedInputSeq: -1,
      pendingInputs: [],
      lastHeartbeat: Date.now(),
      isAuthenticated: true,
    });
    netcode['entities'].set(entityId, {
      entityId,
      x: 0,
      y: 1,
      z: 0,
      yaw: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      speed: 5.0,
    });

    netcode['onDisconnect'](netcode['clients'].get(clientId)!);
    expect(netcode.connectedClientCount).toBe(0);
    expect(world.entityCount).toBe(0);

    const ws2: any = new MockWebSocket(clientId);
    netcode['clients'].set(clientId, {
      ws: ws2,
      clientId,
      entityId,
      lastInputSeq: -1,
      lastProcessedInputSeq: -1,
      pendingInputs: [],
      lastHeartbeat: Date.now(),
      isAuthenticated: true,
    });
    netcode['entities'].set(entityId, {
      entityId,
      x: 0,
      y: 1,
      z: 0,
      yaw: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      speed: 5.0,
    });

    expect(netcode.connectedClientCount).toBe(1);
    expect(world.entityCount).toBe(1);
    expect(world.getEntity(entityId)).toBeDefined();
  });

  it('should handle rate limiting on packet flood', () => {
    const rateLimiter = new ServerRateLimiter();

    let accepted = 0;
    let rejected = 0;
    for (let i = 0; i < 200; i += 1) {
      const result = rateLimiter.recordPacket('client_0', '127.0.0.1', 100);
      if (result) {
        accepted += 1;
      } else {
        rejected += 1;
      }
    }

    expect(rejected).toBeGreaterThan(0);
    expect(accepted).toBeGreaterThan(0);
    expect(accepted + rejected).toBe(200);
  });

  it('should handle session token validation', () => {
    const clientId = 'client_0';
    const ip = '127.0.0.1';

    const { sessionToken } = rateLimiter.createSession(clientId, ip);
    expect(sessionToken).toBeDefined();

    const validation = rateLimiter.validateSessionToken(sessionToken);
    expect(validation.valid).toBe(true);
    expect(validation.clientId).toBe(clientId);
    expect(validation.sessionToken).toBe(sessionToken);

    const tamperedToken = sessionToken.substring(0, sessionToken.length - 5) + 'XXXXX';
    const tamperedValidation = rateLimiter.validateSessionToken(tamperedToken);
    expect(tamperedValidation.valid).toBe(false);
    expect(tamperedValidation.reason).toBe('tampered');
  });

  it('should verify snapshot contains all connected entities', () => {
    for (let i = 0; i < 5; i += 1) {
      const clientId = `client_${i}`;
      const entityId = `entity_${i}`;
      const ws: any = new MockWebSocket(clientId);

      netcode['clients'].set(clientId, {
        ws,
        clientId,
        entityId,
        lastInputSeq: -1,
        lastProcessedInputSeq: -1,
        pendingInputs: [],
        lastHeartbeat: Date.now(),
        isAuthenticated: true,
      });
      netcode['entities'].set(entityId, {
        entityId,
        x: i * 10,
        y: 1,
        z: i * 10,
        yaw: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        speed: 5.0,
      });
    }

    world.tick(Date.now());

    const broadcastData: Uint8Array[] = [];
    const originalBroadcast = netcode!.broadcastBinary;
    netcode!.broadcastBinary = (data: Uint8Array) => {
      broadcastData.push(data);
    };

    world.tick(Date.now());

    expect(broadcastData.length).toBeGreaterThan(0);

    const snapshot = decodeSnapshotDiff(broadcastData[broadcastData.length - 1]);
    expect(snapshot.entityCount).toBe(5);

    const entityIds = snapshot.entities.map((e) => e.entityId);
    for (let i = 0; i < 5; i += 1) {
      expect(entityIds).toContain(`entity_${i}`);
    });

    netcode!.broadcastBinary = originalBroadcast;
  });

  it('should handle skill casting (fire input)', () => {
    const clientId = 'client_0';
    const entityId = 'entity_0';
    const ws: any = new MockWebSocket(clientId);

    netcode['clients'].set(clientId, {
      ws,
      clientId,
      entityId,
      lastInputSeq: -1,
      lastProcessedInputSeq: -1,
      pendingInputs: [],
      lastHeartbeat: Date.now(),
      isAuthenticated: true,
    });
    netcode['entities'].set(entityId, {
      entityId,
      x: 0,
      y: 1,
      z: 0,
      yaw: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      speed: 5.0,
    });

    netcode['handlePlayerInput'](netcode['clients'].get(clientId)!, {
      seq: 1,
      tick: 1,
      timestampSeconds: Date.now() / 1000,
      forward: 0,
      right: 0,
      yaw: 0,
      pitch: 0,
      jump: false,
      fire: true,
    } as unknown as PlayerInputPacket);

    expect(() => world.tick(Date.now())).not.toThrow();
    expect(world.entityCount).toBe(1);
  });
});
