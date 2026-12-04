/**
 * The lobby ping is the RTT the CLIENT measured, not a number the server
 * derives from the client's clock.
 *
 * THE SYMPTOM
 * -----------
 * A host whose engine had the determinism shim installed saw its own ping in
 * the lobby roster as `1791230960294ms` — the raw epoch. The joiner, whose
 * page had not installed the shim, saw `0ms`. Both numbers were produced by
 * the same line: the server computed `Date.now() - msg.ts`, and `msg.ts` is
 * stamped by the CLIENT's `Engine.time.now()` — the deterministic sim clock
 * once the shim is live, `Date.now()` before that. A timestamp whose clock
 * domain depends on caller state cannot be subtracted across processes.
 *
 * WHAT THE FIX IS
 * ---------------
 * The client already measures a correct RTT from the PONG echo (a same-domain
 * subtraction) and reports it as `rtt` on the next PING. The server records
 * that number; it never interprets the client's timestamp. These tests pin
 * both halves: a reported RTT is displayed, and a PING without one falls back
 * to an honest 0 rather than painting the epoch.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'child_process'
import { WebSocket } from 'ws'
import { signGameApiJwt } from '../../server/src/auth/jwt'
import type { IdentitySnapshot } from '../../server/src/auth/types'
import { getCollisionConfigMetadata } from '../../client/src/3-network/network/MapCollisionData'
import { SNAPSHOT_SCHEMA_VERSION } from '../../packages/shared-contracts/src/network/snapshot'

const SECRET = 'ping-rtt-test-secret'
// 18_975 is taken by TwoPlayerMovementInvariant — two servers on one fixed port
// race in parallel vitest workers, and the loser's client talks to the winner's
// server (different JWT secret) and sees ERROR instead of JOIN_ACK. Distinct
// ports, like MultiplayerRoundTrip (18_973) and JoinHandshake (18_974).
const PORT = 18_979
const HOST = '127.0.0.1'
const MAP = 'forest_arena'

function identity(playerId: string): IdentitySnapshot {
  return {
    userId: `usr_${playerId}`,
    isGuest: false,
    permissions: ['play'],
    provider: 'test',
    sessionId: null,
  } as unknown as IdentitySnapshot
}

function clientProtocolHandshake(): Record<string, unknown> {
  const collisionHandshake = getCollisionConfigMetadata();
  return {
    collisionAuthority: {
      version: collisionHandshake.version,
      checksum: collisionHandshake.checksum,
    },
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
}

interface Received {
  type: string
  [key: string]: unknown
}

class Client {
  private socket!: WebSocket
  readonly received: Received[] = []

  constructor(readonly playerId: string) {}

  async connect(): Promise<void> {
    const token = signGameApiJwt(identity(this.playerId), SECRET, 900);
    this.socket = new WebSocket(`ws://${HOST}:${PORT}/?token=${encodeURIComponent(token)}`);
    this.socket.on('message', (raw: Buffer) => {
      try {
        this.received.push(JSON.parse(raw.toString()) as Received)
      } catch {
        /* not JSON */
      }
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.playerId}: connect timeout`)), 10_000);
      this.socket.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  last<T = Received>(type: string): T | null {
    for (let i = this.received.length - 1; i >= 0; i--) {
      if (this.received[i].type === type) return this.received[i] as T
    }
    return null
  }

  async waitFor<T = Received>(type: string, timeoutMs = 8000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.last<T>(type);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`${this.playerId} never received ${type}; saw ${[...new Set(this.received.map((m) => m.type))].join(', ')}`)
  }

  close(): void {
    this.socket.removeAllListeners();
    try {
      this.socket.close();
    } catch {
      /* already closing */
    }
  }
}

interface LobbyPlayerWire {
  id: string
  name: string
  ping: number
}

// Matched by NAME, not id: the wire id is the authenticated player id
// (`usr_alpha`), which the test never sees — the roster name is the handle the
// host actually sent and the only identity both sides share.
function pingOf(lobbyUpdate: Received | null, playerName: string): number | null {
  const players = (lobbyUpdate?.lobby as { players?: LobbyPlayerWire[] } | undefined)?.players;
  return players?.find((player) => player.name === playerName)?.ping ?? null;
}

describe('lobby ping is the client-reported RTT', () => {
  let server: ChildProcess
  let host: Client
  let guest: Client

  beforeAll(async () => {
    // `NODE_ENV` and `VITEST` are STRIPPED: `shouldStartServer` suppresses
    // `listen` when either is present — correct for an import, fatal for a spawn.
    const { VITEST: _v, NODE_ENV: _n, ...inherited } = process.env;
    server = spawn(
      process.execPath,
      [
        '../node_modules/ts-node/dist/bin.js',
        '--transpile-only',
        '-r',
        'tsconfig-paths/register',
        'src/index.ts',
      ],
      {
        cwd: `${__dirname}/../../server`,
        env: {
          ...inherited,
          PORT: String(PORT),
          HOST,
          GAME_API_JWT_SECRET: SECRET,
          DISABLE_DEBUG_STATUS_HOOKS: '1',
          TS_NODE_TRANSPILE_ONLY: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    server.stdout?.on('data', () => undefined);
    server.stderr?.on('data', () => undefined);

    const deadline = Date.now() + 90_000;
    for (;;) {
      const up = await new Promise<boolean>((resolve) => {
        const probe = new WebSocket(`ws://${HOST}:${PORT}/`);
        const done = (ok: boolean) => {
          probe.removeAllListeners();
          try {
            probe.close();
          } catch {
            /* already closing */
          }
          resolve(ok);
        };
        probe.once('open', () => done(true));
        probe.once('error', () => done(false));
      });
      if (up) break;
      if (Date.now() > deadline) throw new Error(`server never listened on ${HOST}:${PORT}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }, 150_000);

  afterAll(() => {
    host?.close();
    guest?.close();
    server?.kill();
  });

  it('displays the RTT the client reported, not the epoch', async () => {
    host = new Client('alpha');
    guest = new Client('beta');
    await host.connect();
    await guest.connect();

    host.send({
      type: 'HOST_GAME',
      name: 'Alpha',
      settings: { name: 'Ping Room', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: clientProtocolHandshake(),
    });
    const ack = await host.waitFor<{ roomId: string }>('JOIN_ACK');
    expect(ack.roomId).toBeTruthy();

    // A shimmed client stamps PING with the SIM clock — a small number, never
    // the epoch — and reports the RTT it measured from the last PONG echo.
    host.send({ type: 'PING', ts: 12_345, rtt: 37 });
    const pong = await host.waitFor<{ clientTs: number }>('PONG');
    // The echo is untouched: the client's own RTT math stays same-domain.
    expect(pong.clientTs).toBe(12_345);

    // The guest's join triggers the lobby broadcast that carries the host's
    // ping — the roster reads `player.ping` from exactly this payload.
    guest.send({
      type: 'PLAYER_JOIN',
      name: 'Beta',
      roomId: ack.roomId,
      allowLateJoin: true,
      appearance: { archetype: 'ranger', gender: 'female' },
      archetypeId: 'ranger',
      characterId: `chr_${guest.playerId}`,
      protocol: clientProtocolHandshake(),
    });
    const lobbyUpdate = await guest.waitFor<{ lobby: { players: LobbyPlayerWire[] } }>('LOBBY_UPDATE');
    const hostPing = pingOf(lobbyUpdate as never, 'Alpha');

    expect(hostPing).toBe(37);
    // The regression's exact shape: the raw epoch must never appear as a ping.
    expect(hostPing).not.toBeGreaterThan(10_000);
  }, 40_000)

  it('falls back to an honest 0 when a PING carries no RTT', async () => {
    // The other direction: a PING without a reported RTT (an old client, or a
    // stripped payload) must not be interpreted. The old code subtracted the
    // client's timestamp from the server's epoch and displayed the result.
    //
    // The buffer is cleared first: the previous test's broadcast (ping 37) is
    // still the most recent LOBBY_UPDATE, and reading it would pass for the
    // wrong reason.
    guest.received.length = 0;
    host.send({ type: 'PING', ts: 999_999_999 });

    // A lobby action forces the next broadcast that carries the updated ping.
    // `LOBBY_SETTINGS` is the clean trigger: `LOBBY_READY` alone broadcasts only
    // on a countdown transition, and a countdown would start the match.
    host.send({ type: 'ACTION', action: 'LOBBY_SETTINGS', data: { name: 'Ping Room 2' } });
    const update = await guest.waitFor<{ lobby: { players: LobbyPlayerWire[] } }>('LOBBY_UPDATE');

    expect(pingOf(update as never, 'Alpha')).toBe(0);
  }, 40_000)
})
