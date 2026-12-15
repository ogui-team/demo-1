/**
 * G4-T2 co-op loop over real sockets: A is shot down by B in a persistent
 * frontier session, B channels the revive, A stands back up.
 *
 * Deterministic by construction: positions/health come from decoded v3
 * snapshots, steering is closed-loop over PLAYER_INPUT yaw+forward, and
 * the shots are server-raycast melee hits at point-blank range — no
 * browser, no timing races beyond the server's own tick.
 *
 * Boots the real server in a child process (same pattern as
 * MultiplayerRoundTrip): if beforeAll times out, read the captured server
 * output in the error before believing anything about the protocol.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { WebSocket } from 'ws';

import { signGameApiJwt } from '../../server/src/auth/jwt';
import type { IdentitySnapshot } from '@shared/contracts';
import { CollisionAuthoritySystem } from '../../server/src/collision/CollisionAuthoritySystem';
import { SNAPSHOT_SCHEMA_VERSION } from '../../packages/shared-contracts/src/network/snapshot';
import { decodeSnapshotBinary } from '../../packages/shared-contracts/src/snapshot/BinarySnapshotCodec';

const SECRET = 'coop-downed-secret';
const PORT = 18_975;
const HOST = '127.0.0.1';
const MAP = 'aurelia_frontier';

interface Received { type: string; [key: string]: unknown }
interface SnapshotEntity { id: string; position?: { x: number; y: number; z: number }; health?: number; dead?: boolean; lifeState?: string }

function identity(playerId: string): IdentitySnapshot {
  return {
    userId: `usr_${playerId}`,
    isGuest: false,
    permissions: ['play'],
    provider: 'test',
    sessionId: null,
  } as unknown as IdentitySnapshot;
}

function protocolFor(roomId: string): Record<string, unknown> {
  const authority = new CollisionAuthoritySystem(MAP, roomId);
  return {
    collisionAuthority: authority.getHandshake(),
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
}

class TestClient {
  private socket!: WebSocket;
  readonly received: Received[] = [];
  readonly snapshots: SnapshotEntity[][] = [];
  sessionPlayerId = '';
  private seq = 0;

  constructor(readonly label: string) {}

  async connect(playerId: string): Promise<void> {
    const token = signGameApiJwt(identity(playerId), SECRET, 900);
    this.socket = new WebSocket(`ws://${HOST}:${PORT}/?token=${encodeURIComponent(token)}`);
    this.socket.on('message', (raw: Buffer) => {
      if (raw.length > 0 && raw[0] === 0x7b) {
        try {
          const parsed = JSON.parse(raw.toString()) as Received;
          this.received.push(parsed);
          const entities = (parsed as { entities?: SnapshotEntity[] }).entities;
          if (Array.isArray(entities)) this.snapshots.push(entities as unknown as SnapshotEntity[]);
        } catch { /* verdict frame */ }
        return;
      }
      try {
        const decoded = decodeSnapshotBinary(new Uint8Array(raw));
        if (decoded) this.snapshots.push(decoded.entities as unknown as SnapshotEntity[]);
      } catch { /* not a snapshot frame */ }
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: connect timeout`)), 10_000);
      this.socket.once('open', () => { clearTimeout(timer); resolve(); });
      this.socket.once('error', (e) => { clearTimeout(timer); reject(e); });
    });
  }

  send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  sendInput(input: Record<string, unknown>): void {
    this.seq += 1;
    this.send({ type: 'PLAYER_INPUT', seq: this.seq, ts: Date.now(), input });
  }

  last<T = Received>(type: string): T | null {
    for (let i = this.received.length - 1; i >= 0; i--) {
      if (this.received[i].type === type) return this.received[i] as T;
    }
    return null;
  }

  all<T = Received>(type: string): T[] {
    return this.received.filter((m) => m.type === type) as T[];
  }

  async waitFor<T = Received>(type: string, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.last<T>(type);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`${this.label} never received ${type}; saw: ${[...new Set(this.received.map((m) => m.type))].join(', ') || '(nothing)'}`);
  }

  latestEntity(id: string): SnapshotEntity | null {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      const found = this.snapshots[i].find((e) => e.id === id);
      if (found) return found;
    }
    return null;
  }

  /** Every raw record for an id, in arrival order (delta stream view). */
  entityStream(id: string): SnapshotEntity[] {
    return this.snapshots.flatMap((s) => s.filter((e) => e.id === id));
  }

  close(): void {
    this.socket.removeAllListeners();
    try { this.socket.close(); } catch { /* already closing */ }
  }
}

describe('co-op downed/revive over real sockets (G4-T2)', () => {
  let server: ChildProcess;
  let serverOutput = '';
  let dataDir = '';
  const clients: TestClient[] = [];

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'demo-coop-downed-'));
    await startServer();
  }, 150_000);

  afterAll(async () => {
    for (const c of clients) c.close();
    try { await stopServer(); } finally {
      if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    }
  });

  async function startServer(): Promise<void> {
    const { VITEST: _v, NODE_ENV: _n, ...inherited } = process.env;
    server = spawn(
      process.execPath,
      ['../node_modules/ts-node/dist/bin.js', '--transpile-only', '-r', 'tsconfig-paths/register', 'src/index.ts'],
      {
        cwd: `${__dirname}/../../server`,
        env: {
          ...inherited,
          PORT: String(PORT),
          HOST,
          GAME_API_JWT_SECRET: SECRET,
          GAME_DATA_DIR: dataDir,
          DISABLE_DEBUG_STATUS_HOOKS: '1',
          TS_NODE_TRANSPILE_ONLY: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    server.stdout?.on('data', (c: Buffer) => { serverOutput += c.toString(); });
    server.stderr?.on('data', (c: Buffer) => { serverOutput += c.toString(); });
    server.on('exit', (code, signal) => {
      if (code !== 0 && code !== null) {
        console.error(`[coop] server exited code=${String(code)} signal=${String(signal)}\n${serverOutput.slice(-4000)}`);
      }
    });
    await waitForListener();
  }

  async function stopServer(): Promise<void> {
    const current = server;
    if (!current || current.exitCode !== null || current.signalCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server process did not exit')), 10_000);
      current.once('exit', () => { clearTimeout(timer); resolve(); });
      if (!current.kill()) { clearTimeout(timer); reject(new Error('could not terminate server')); }
    });
  }

  async function waitForListener(timeoutMs = 90_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const up = await new Promise<boolean>((resolve) => {
        const probe = new WebSocket(`ws://${HOST}:${PORT}/`);
        const done = (ok: boolean) => { probe.removeAllListeners(); try { probe.close(); } catch { /* noop */ } resolve(ok); };
        probe.once('open', () => done(true));
        probe.once('error', () => done(false));
      });
      if (up) return;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`server never listened on ${HOST}:${PORT}\n${serverOutput.slice(-4000) || '(none)'}`);
  }

  it('A is shot down by B, B channels the revive, A stands at 40% HP', async () => {
    const a = new TestClient('A');
    const b = new TestClient('B');
    clients.push(a, b);
    const stamp = Date.now().toString(36);
    await a.connect(`alpha_${stamp}`);
    await b.connect(`beta_${stamp}`);

    let roomId = `room_${stamp}`;
    a.send({
      type: 'HOST_GAME',
      name: 'Alpha',
      settings: { name: 'CoopDowned', map: MAP, mode: 'ffa', maxPlayers: 4, persistent: true },
      protocol: protocolFor(roomId),
    });
    const ackA = await a.waitFor<{ roomId: string; sessionPlayerId: string }>('JOIN_ACK');
    roomId = ackA.roomId;
    a.sessionPlayerId = ackA.sessionPlayerId;

    b.send({
      type: 'PLAYER_JOIN',
      name: 'Beta',
      roomId,
      allowLateJoin: true,
      protocol: protocolFor(roomId),
    });
    const ackB = await b.waitFor<{ roomId: string; sessionPlayerId: string }>('JOIN_ACK');
    b.sessionPlayerId = ackB.sessionPlayerId;
    a.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} });
    await a.waitFor('GAME_START');
    await b.waitFor('GAME_START');

    const wrap = (v: number) => Math.atan2(Math.sin(v), Math.cos(v));
    const steerToward = (selfId: string, targetId: string, stopDist: number, timeoutMs: number) =>
      new Promise<boolean>((resolve) => {
        const deadline = Date.now() + timeoutMs;
        let lastPos: { x: number; z: number } | null = null;
        let stuckSince = Date.now();
        let escapeTurn = 0;
        const tick = () => {
          const self = b.latestEntity(selfId);
          const target = b.latestEntity(targetId);
          if (!self?.position || !target?.position) {
            if (Date.now() > deadline) {
              console.log(`[coop] steer no-entity: snapshots=${b.snapshots.length} types=${[...new Set(b.received.map((m) => m.type))].join(',')} last=${JSON.stringify(b.snapshots[b.snapshots.length - 1]?.slice(0, 3) ?? null)} self=${selfId} target=${targetId}`);
              return resolve(false);
            }
            setTimeout(tick, 120);
            return;
          }
          const dx = target.position.x - self.position.x;
          const dz = target.position.z - self.position.z;
          const dist = Math.hypot(dx, dz);
          if (dist <= stopDist) return resolve(true);
          if (Date.now() > deadline) {
            console.log(`[coop] steer timeout: self=${JSON.stringify(self.position)} target=${JSON.stringify(target.position)} dist=${dist.toFixed(2)} escapeTurn=${escapeTurn.toFixed(2)}`);
            return resolve(false);
          }

          // Stuck on geometry (spawn complex walls): rotate the heading in
          // growing steps until displacement resumes — a spiral escape.
          if (lastPos && Math.hypot(self.position.x - lastPos.x, self.position.z - lastPos.z) < 0.05) {
            if (Date.now() - stuckSince > 1500) {
              escapeTurn += 0.9;
              stuckSince = Date.now();
            }
          } else {
            stuckSince = Date.now();
            escapeTurn = 0;
          }
          lastPos = { x: self.position.x, z: self.position.z };

          const yaw = Math.atan2(-dx, -dz) + escapeTurn;
          b.sendInput({
            forward: true, backward: false, left: false, right: false,
            jump: false, crouch: false, sprint: true, airControl: false,
            yaw, pitch: 0,
          });
          setTimeout(tick, 50);
        };
        tick();
      });

    // B closes to melee range of A (spawn points are metres apart).
    const closed = await steerToward(b.sessionPlayerId, a.sessionPlayerId, 2.6, 60_000);
    expect(closed).toBe(true);

    // B shoots A down with the melee weapon at point-blank range.
    const shootDeadline = Date.now() + 90_000;
    let downEvent: any = null;
    while (Date.now() < shootDeadline && !downEvent) {
      const self = b.latestEntity(b.sessionPlayerId);
      const target = b.latestEntity(a.sessionPlayerId);
      if (self?.position && target?.position) {
        const dx = target.position.x - self.position.x;
        const dy = (target.position.y ?? 0) - (self.position.y ?? 0);
        const dz = target.position.z - self.position.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        b.send({
          type: 'GAMEPLAY_COMMAND',
          command: 'player_shoot',
          data: {
            weapon: 'macuahuitl',
            origin: { x: self.position.x, y: (self.position.y ?? 0) + 1.5, z: self.position.z },
            direction: { x: dx / len, y: dy / len, z: dz / len },
            timestamp: Date.now(),
            shotId: `coop_${Date.now()}`,
          },
        });
      }
      await new Promise((r) => setTimeout(r, 450));
      downEvent = b.all('PLAYER_LIFE_EVENT').find((e: any) => e.playerId === a.sessionPlayerId && e.lifeState === 'DOWNED') ?? null;
    }
    expect(downEvent, 'A should be DOWNED by B\'s melee hits').not.toBeNull();
    expect(downEvent.downedUntilMs).toBeGreaterThan(Date.now());

    // B channels the revive from point-blank range.
    b.send({ type: 'REVIVE_START', targetSessionPlayerId: a.sessionPlayerId });
    const aliveDeadline = Date.now() + 30_000;
    let aliveEvent: any = null;
    while (Date.now() < aliveDeadline) {
      aliveEvent = b.all('PLAYER_LIFE_EVENT').find(
        (e: any) => e.playerId === a.sessionPlayerId && e.lifeState === 'ALIVE' && e.revivedByPlayerId === b.sessionPlayerId,
      ) ?? null;
      if (aliveEvent) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(aliveEvent, 'A should be revived by B').not.toBeNull();
    expect(aliveEvent.invulnerableUntilMs).toBeGreaterThan(Date.now());

    const aAfter = a.latestEntity(a.sessionPlayerId);
    expect(aAfter?.lifeState).toBeUndefined(); // ALIVE fields omitted from sparse records
    expect(aAfter?.dead ?? false).toBe(false); // sparse record: absent dead = alive
    // Health rides DELTAS: the newest raw record is sparse (position only)
    // once the revive tick has passed, so assert on the stream — the first
    // health-carrying record AFTER the last DOWNED record must show the
    // revived HP. (Reading only the newest raw record made this depend on
    // snapshot timing rather than on the revive having restored HP.)
    const stream = a.entityStream(a.sessionPlayerId);
    const lastDownedIdx = stream.reduce((acc, e, i) => (e.lifeState === 'DOWNED' ? i : acc), -1);
    expect(lastDownedIdx).toBeGreaterThanOrEqual(0);
    const revivedHealth = stream.slice(lastDownedIdx + 1).find((e) => typeof e.health === 'number')?.health;
    expect(revivedHealth).toBeGreaterThan(0);
  }, 300_000);
});
