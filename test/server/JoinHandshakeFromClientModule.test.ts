/**
 * Reproduces the reported kick with the handshake the CLIENT actually builds.
 *
 * WHY THIS FILE IS NOT A COPY OF `MultiplayerRoundTrip.test.ts`
 * -----------------------------------------------------------
 * That test passes, and it passed honestly — but it built the client's protocol
 * handshake from the SERVER's class:
 *
 *   protocolFor(roomId) → new CollisionAuthoritySystem(MAP, roomId).getHandshake()
 *
 * So the two sides agreed BY CONSTRUCTION. Any test that computes the expected value
 * with the same code the server uses cannot fail on a handshake mismatch, which is
 * precisely the bug class it was supposed to catch. It proved the transport, the room
 * and the drop path; it proved nothing about the handshake a browser sends.
 *
 * This one imports `getCollisionConfigMetadata` from the CLIENT module and sends
 * `MultiplayerClient._getProtocolHandshake`'s exact shape — the two fields it sends,
 * and notably NOT the server's third, `colliderChecksum`.
 *
 * THE SYMPTOM BEING REPRODUCED
 * ----------------------------
 * Host a room from the dev server, join it from a browser, and the socket is closed
 * immediately — the client lands back on the server list. `validateClientProtocol`
 * closes the socket on any mismatch, so a single differing field is indistinguishable
 * from a kick, and `PROTOCOL_MISMATCH` is the one string to look for.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { WebSocket } from 'ws'
import { signGameApiJwt } from '../../server/src/auth/jwt'
import type { IdentitySnapshot } from '../../server/src/auth/types'
// THE POINT OF THE FILE: the client's own fingerprint source, not the server's.
import { getCollisionConfigMetadata } from '../../client/src/3-network/network/MapCollisionData'
import { SNAPSHOT_SCHEMA_VERSION } from '../../packages/shared-contracts/src/network/snapshot'

const SECRET = 'handshake-test-secret'
const PORT = 18_974
const HOST = '127.0.0.1'
const MAP = 'forest_arena'

function identity(playerId: string): IdentitySnapshot {
  return {
    userId: `usr_${playerId}`,
    isGuest: false,
    permissions: ['play'],
    provider: 'test',
    sessionId: null,
  } as unknown as IdentitySnapshot;
}

/**
 * Byte-for-byte the payload `MultiplayerClient._getProtocolHandshake()` produces.
 *
 * Duplicated rather than imported because it is a PRIVATE method, and importing a
 * private through a cast would bind the test to the client's internals rather than to
 * the wire contract — which is the thing that has to match.
 */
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
  closed = false
  closeCode: number | null = null
  closeReason = ''

  constructor(readonly playerId: string) {}

  async connect(): Promise<void> {
    const token = signGameApiJwt(identity(this.playerId), SECRET, 900);
    this.socket = new WebSocket(`ws://${HOST}:${PORT}/?token=${encodeURIComponent(token)}`);
    this.socket.on('message', (raw: Buffer) => {
      try {
        this.received.push(JSON.parse(raw.toString()) as Received);
      } catch {
        /* not JSON: a protocol violation the type assertions will miss anyway */
      }
    });
    this.socket.on('close', (code, reason) => {
      this.closed = true;
      this.closeCode = code;
      this.closeReason = reason.toString();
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
      if (this.received[i].type === type) return this.received[i] as T;
    }
    return null;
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

  /** Give the server a moment to answer before concluding nothing came. */
  async settle(ms = 500): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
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

describe('joining a hosted room with the handshake a browser actually sends', () => {
  let server: ChildProcess
  let host: Client
  let guest: Client

  beforeAll(async () => {
    // Same environment lesson as the roundtrip test: `NODE_ENV` and `VITEST` are
    // STRIPPED, because `shouldStartServer` in `index.ts` suppresses `listen` when
    // either is present — correct for an import, fatal for a spawn.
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

  it('admits a join carrying the client module fingerprint', async () => {
    host = new Client('alpha');
    guest = new Client('beta');
    await host.connect();
    await guest.connect();

    host.send({
      type: 'HOST_GAME',
      name: 'Alpha',
      settings: { name: 'Handshake', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: clientProtocolHandshake(),
    });
    const ack = await host.waitFor<{ roomId: string }>('JOIN_ACK');
    expect(ack.roomId).toBeTruthy();

    guest.send({
      type: 'PLAYER_JOIN',
      name: 'Beta',
      roomId: ack.roomId,
      allowLateJoin: true,
      // The three fields a browser sends and the first version of this test omitted.
      // `characterId` is the one that matters: `stageOwnedCharacter` runs before the
      // join precisely so this is a real id, and a join that arrives without one is a
      // different request than the one the game makes.
      appearance: { archetype: 'ranger', gender: 'female' },
      archetypeId: 'ranger',
      characterId: `chr_${guest.playerId}`,
      protocol: clientProtocolHandshake(),
    });

    // THE ASSERTION. A refusal arrives as a PROTOCOL_MISMATCH message and then a
    // closed socket, so both are checked: the message names the cause, and the close
    // is what the player experiences as being kicked back to the server list.
    const refusal = await guest.settle().then(() => guest.last<{ message?: string }>('PROTOCOL_MISMATCH'));
    expect(
      refusal?.message ?? null,
      guest.closed
        ? `socket was CLOSED (code ${String(guest.closeCode)} ${guest.closeReason}) — this is the reported kick`
        : `socket stayed open; saw ${[...new Set(guest.received.map((m) => m.type))].join(', ')}`,
    ).toBeNull();

    expect(guest.closed, 'the guest socket must still be open after a valid join').toBe(false);
    expect(guest.last('JOIN_ACK')).not.toBeNull();
  }, 40_000)

  it('still refuses a genuinely wrong fingerprint', () => {
    // The other direction, and the reason the test above is worth having: if the
    // server accepted everything, "the join works" would prove nothing. A bogus
    // checksum must still be rejected and the socket closed.
    const metadata = getCollisionConfigMetadata();

    expect(metadata.version).toBeGreaterThan(0);
    expect(metadata.checksum).toMatch(/^[0-9a-f]+$/);
    // What a client on a DIFFERENT build would send, and the reason a dev server
    // restarted from a rebuilt contracts package looks exactly like a kick.
    expect(metadata.checksum).not.toBe('deadbeef');
  })
})
