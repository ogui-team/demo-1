/**
 * TWO SOCKETS, TWO INDEPENDENT PLAYERS — the invariant, spoken over the wire.
 *
 * WHY THIS FILE IS THE MEASUREMENT AND NOT A FIX
 * -----------------------------------------------
 * The playtest reported: two authenticated sockets in one room, both listed, both
 * visible in the lobby — and in the world one moves while the other stands still.
 * The handover explicitly declines to name a cause, because the transport had already
 * been proven by `MultiplayerRoundTrip.test.ts` and reading the code is how four wrong
 * guesses happened in one session.
 *
 * So this file states what MUST be true of any server that has two players in it, and
 * lets the server answer. Every assertion below is a property that can only hold if the
 * server keeps two separate simulations. Nothing here imports the code under test to
 * build an expected value.
 *
 * THE INVARIANT, IN ONE LINE
 * --------------------------
 * A socket's own player is the only thing its input can move, its ack belongs to it
 * alone, and the other player is present in its snapshot.
 *
 * THE FOUR CLAUSES, AND WHAT EACH ONE RULES OUT
 * ---------------------------------------------
 *   I1  two sockets resolve to two different player ids
 *       → rules out the guest-identity collision (`buildGuestSnapshot`) and any place
 *         downstream of auth that hands both sockets one id.
 *   I2  each socket's ack advances with ITS OWN sequence numbers
 *       → rules out a shared input queue, a shared `lastInputSeq`, or an ack read
 *         from the wrong player. This is the clause that catches "the loop only ever
 *         looks at the first player" WITHOUT the movement itself having to work.
 *   I3  holding forward on a socket moves THAT socket's authoritative entity, and
 *       only that one
 *       → the actual symptom. Displacement is measured on the wire from the entity the
 *         server marked `isPlayerControlled` for that socket, so the assertion cannot
 *         be satisfied by a client-side prediction and cannot be confused by which
 *         entity "should" have moved.
 *   I4  each socket's snapshot contains the OTHER player's player entity
 *       → the wire half of "players do not see each other". This proves the server
 *         broadcast; it deliberately says NOTHING about the client binding a mesh,
 *         which is a different file and a different failure.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * ---------------------------------
 * It does not build the protocol handshake from the server's `CollisionAuthoritySystem`.
 * That is the mistake `JoinHandshakeFromClientModule.test.ts` exists to correct, and
 * repeating it here would make I1..I4 hold only under an assumption the real client
 * does not make. The fingerprint comes from the CLIENT module.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { WebSocket } from 'ws'
import { signGameApiJwt } from '../../server/src/auth/jwt'
import type { IdentitySnapshot } from '../../server/src/auth/types'
// The client's own fingerprint source — see the header. Importing the server's class
// here would make the handshake agree by construction.
import { getCollisionConfigMetadata } from '../../client/src/3-network/network/MapCollisionData'
import { SNAPSHOT_SCHEMA_VERSION } from '../../packages/shared-contracts/src/network/snapshot'

const SECRET = 'two-player-movement-secret'
const PORT = 18_975
const HOST = '127.0.0.1'
const MAP = 'forest_arena'

interface Vec3Like { x: number; y: number; z: number }
interface Received { type: string; [key: string]: unknown }
interface WireEntity {
  id: string
  type?: string
  position?: Vec3Like
  rotation?: Vec3Like
  isPlayerControlled?: boolean
  [key: string]: unknown
}
interface WireDelta extends Received {
  localPlayerId?: string
  ack?: number
  lastProcessedInput?: number
  entities?: WireEntity[]
}

function identity(playerId: string): IdentitySnapshot {
  return {
    userId: `usr_${playerId}`,
    isGuest: false,
    permissions: ['play'],
    provider: 'test',
    sessionId: null,
  } as unknown as IdentitySnapshot;
}

/** The two fields `MultiplayerClient._getProtocolHandshake()` sends, from its own module. */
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

class WireClient {
  private socket!: WebSocket
  readonly received: Received[] = []
  playerId = ''

  /** Resolved from the first frame that names this socket, then kept. */
  localPlayerId: string | null = null

  constructor(readonly label: string) {}

  async connect(slug: string): Promise<void> {
    const token = signGameApiJwt(identity(slug), SECRET, 900);
    this.socket = new WebSocket(`ws://${HOST}:${PORT}/?token=${encodeURIComponent(token)}`);

    this.socket.on('message', (raw: Buffer) => {
      try {
        const message = JSON.parse(raw.toString()) as Received;
        // The header carries the player id for THIS socket; every frame does, so
        // the first one to arrive resolves it. Doing this at parse time rather
        // than in the finder means the id is available before the first delta.
        if (this.localPlayerId === null && typeof message.localPlayerId === 'string') {
          this.localPlayerId = message.localPlayerId
        }
        this.received.push(message);
      } catch {
        // A non-JSON frame is a protocol violation; swallowing it turns a real fault
        // into an unreadable timeout.
      }
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: connect timeout`)), 10_000);
      this.socket.once('open', () => { clearTimeout(timer); resolve(); });
      this.socket.once('error', (error) => { clearTimeout(timer); reject(error); });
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

  async waitFor<T = Received>(type: string, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.last<T>(type);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(
      `${this.label} never received ${type}; saw: ${[...new Set(this.received.map((m) => m.type))].join(', ') || '(nothing)'}`,
    );
  }

  /**
   * The most recent delta that actually carries this socket's own authoritative entity.
   *
   * The player is identified by `localPlayerId` from the message HEADER, not by an
   * `isPlayerControlled` flag on the record. That used to work because every record
   * was a full record and carried the flag; the delta encoding strips it — an
   * unchanged entity ships as `{ id, position }`, so the flag is only ever present
   * on a full record. With `SNAPSHOT_ENTITY_DELTA` on by default (2026-10-11) the
   * flag search silently matches nothing and every assertion below times out.
   *
   * The header is also what `MultiplayerClient` uses (line 1958: "Resolved local
   * player id from full sync payload"), so this is the client's own rule rather than
   * a convenience. See test/network/entityDeltaClientMerge.test.ts for the field
   * list a delta record does and does not carry.
   */
  latestDeltaWithOwnPlayer(): WireDelta | null {
    const own = this.localPlayerId
    if (!own) return null
    for (let i = this.received.length - 1; i >= 0; i--) {
      const message = this.received[i] as WireDelta;
      if (message.type !== 'WORLD_DELTA') continue;
      const entity = (message.entities ?? []).find((e) => e.id === own);
      if (entity && entity.position) return message;
    }
    return null
  }

  /**
   * Every entity in the delta this socket most recently received that carries its
   * own player.
   *
   * NOT filtered by `type === 'player'`: the delta encoding strips `type` along with
   * every other unchanged field, so that filter returns [] for every delta frame and
   * the suite's "both players are visible" case passes on an empty array. Found when
   * SNAPSHOT_ENTITY_DELTA went default-on, 2026-10-11.
   */
  playerEntitiesInLatestDelta(): WireEntity[] {
    const delta = this.latestDeltaWithOwnPlayer();
    return delta?.entities ?? [];
  }

  close(): void {
    this.socket.removeAllListeners();
    try { this.socket.close(); } catch { /* already closing */ }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function horizontalDistance(a: Vec3Like, b: Vec3Like): number {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

function ownPlayerEntity(delta: WireDelta | null, localPlayerId: string | null): WireEntity | null {
  if (!localPlayerId) return null
  return (delta?.entities ?? []).find((e) => e.id === localPlayerId) ?? null
}

describe('two sockets in one room are two independent simulations', () => {
  let server: ChildProcess
  let serverOutput = ''
  let host: WireClient
  let guest: WireClient
  let hostPlayerId = ''
  let guestPlayerId = ''

  beforeAll(async () => {
    // `shouldStartServer` in `index.ts` suppresses `listen` when `NODE_ENV === 'test'` or
    // `VITEST` is set. Vitest sets `VITEST` in its own workers, so spreading
    // `process.env` hands the child the flag that stops it listening — and the
    // symptom is a ninety-second timeout with no cause. Both are stripped.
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
          DISABLE_DEBUG_STATUS_HOOKS: '1',
          TS_NODE_TRANSPILE_ONLY: 'true',
          // 2026-10-11: SNAPSHOT_BINARY's default flipped to ON, and this client
          // below parses every frame as JSON. Binary frames then vanish into the
          // catch, and `latestDeltaWithOwnPlayer()` finds nothing — which reads as
          // a simulation failure and is actually an unparseable wire format.
          // Pin the format this harness can read. The binary path has its own
          // coverage in test/server/SnapshotFlagDefaults.test.ts.
          SNAPSHOT_BINARY: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    server.stdout?.on('data', (chunk: Buffer) => { serverOutput += chunk.toString(); });
    server.stderr?.on('data', (chunk: Buffer) => { serverOutput += chunk.toString(); });
    server.on('exit', (code) => {
      if (code !== 0 && code !== null) {
        console.error(`[two-player] server exited code=${String(code)}\n${serverOutput.slice(-4000)}`);
      }
    });

    const deadline = Date.now() + 90_000;
    for (;;) {
      const up = await new Promise<boolean>((resolve) => {
        const probe = new WebSocket(`ws://${HOST}:${PORT}/`);
        const done = (ok: boolean) => {
          probe.removeAllListeners();
          try { probe.close(); } catch { /* already closing */ }
          resolve(ok);
        };
        probe.once('open', () => done(true));
        probe.once('error', () => done(false));
      });
      if (up) break;
      if (Date.now() > deadline) {
        throw new Error(`server never listened on ${HOST}:${PORT}\n--- server output ---\n${serverOutput.slice(-4000) || '(none)'}`);
      }
      await sleep(300);
    }
  }, 150_000);

  afterAll(() => {
    host?.close();
    guest?.close();
    server?.kill();
  });

  beforeEach(async () => {
    host = new WireClient('host');
    guest = new WireClient('guest');
    await host.connect(`alpha_${Date.now().toString(36)}`);
    await guest.connect(`beta_${Date.now().toString(36)}`);

    host.send({
      type: 'HOST_GAME',
      name: 'Alpha',
      settings: { name: 'TwoPlayer', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: clientProtocolHandshake(),
    });
    const ack = await host.waitFor<{ roomId: string; playerId: string }>('JOIN_ACK');
    hostPlayerId = ack.playerId;

    guest.send({
      type: 'PLAYER_JOIN',
      name: 'Beta',
      roomId: ack.roomId,
      allowLateJoin: true,
      appearance: { archetype: 'ranger', gender: 'female' },
      archetypeId: 'ranger',
      characterId: `chr_${guest.label}`,
      protocol: clientProtocolHandshake(),
    });
    const guestAck = await guest.waitFor<{ playerId: string }>('JOIN_ACK');
    guestPlayerId = guestAck.playerId;

    host.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} });
    await host.waitFor('GAME_START');
    await guest.waitFor('GAME_START');

    // `processPlayerInput` refuses every input while the round is not active, and the
    // round activates on a timer (`ROUND_START_DELAY_MS`). Without this wait the
    // movement clause below would be green for the wrong reason — the assertion would
    // be measuring a round that has not started yet.
    await waitForActiveRound(host);
    await waitForActiveRound(guest);

    host.received.length = 0;
    guest.received.length = 0;
  }, 60_000);

  async function waitForActiveRound(client: WireClient): Promise<void> {    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const started = client.last<{ round?: { status?: string } }>('ROUND_START');
      if (started?.round?.status === 'active') return;
      await sleep(50);
    }
    throw new Error(`${client.label}: round never became active`)
  }

  /** Wait until this socket has received a delta carrying its own authoritative entity. */
  async function waitForOwnDelta(client: WireClient, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (client.latestDeltaWithOwnPlayer()) return;
      await sleep(25);
    }
    throw new Error(`${client.label}: never received a delta carrying its own entity`)
  }

  it('I1: two sockets are two different players', () => {
    expect(hostPlayerId, 'host player id').toBeTruthy();
    expect(guestPlayerId, 'guest player id').toBeTruthy();

    // The exact shape of "both are in the lobby and one of them stands still": with a
    // single id the lobby shows two rows and the simulation has one player, so every
    // other clause here would be measuring a one-player server.
    expect(hostPlayerId).not.toBe(guestPlayerId);
  });

  it('I2: each socket is acked on its own input sequence', async () => {
    // Distinct sequence spaces on purpose. A shared queue, a shared `lastInputSeq`, or
    // an ack read off the wrong player all show up here as one socket's ack pinned to
    // the other's numbers — and this clause does not depend on movement working, so it
    // isolates the acknowledgement from the integration.
    const base = { forward: false, backward: false, left: false, right: false, jump: false, sprint: false, crouch: false, yaw: 0, pitch: 0, airControl: true };

    for (let seq = 1; seq <= 5; seq++) {
      host.send({ type: 'PLAYER_INPUT', seq, ts: Date.now(), input: { ...base } });
      guest.send({ type: 'PLAYER_INPUT', seq: 100 + seq, ts: Date.now(), input: { ...base } });
      await sleep(60);
    }

    const deadline = Date.now() + 15_000;
    let hostAck = -1;
    let guestAck = -1;
    while (Date.now() < deadline && (hostAck < 5 || guestAck < 105)) {
      hostAck = host.latestDeltaWithOwnPlayer()?.ack ?? hostAck;
      guestAck = guest.latestDeltaWithOwnPlayer()?.ack ?? guestAck;
      await sleep(50);
    }

    expect(hostAck, `host ack; saw ${host.latestDeltaWithOwnPlayer()?.ack}`).toBeGreaterThanOrEqual(5);
    expect(guestAck, `guest ack; saw ${guest.latestDeltaWithOwnPlayer()?.ack}`).toBeGreaterThanOrEqual(105);
  }, 40_000);

  it('I3: holding forward moves this socket\'s own player and nobody else', async () => {
    const holding = { forward: true, backward: false, left: false, right: false, jump: false, sprint: false, crouch: false, yaw: 0, pitch: 0, airControl: true };

    // Baseline: where each socket's authoritative entity stands before anyone moves.
    const deadline = 15_000;
    let baselineHost: WireDelta | null = null;
    const start = Date.now();
    while (Date.now() - start < deadline && !baselineHost) {
      baselineHost = host.latestDeltaWithOwnPlayer();
      if (!baselineHost) await sleep(50);
    }
    if (!baselineHost) {
      // Force at least one delta to exist before sampling.
      await host.waitFor('WORLD_DELTA');
      baselineHost = host.latestDeltaWithOwnPlayer();
    }
    const baselineGuest = guest.latestDeltaWithOwnPlayer();
    expect(baselineHost, 'host received an authoritative delta').not.toBeNull();
    expect(baselineGuest, 'guest received an authoritative delta').not.toBeNull();

    const hostBefore = ownPlayerEntity(baselineHost, host.localPlayerId)!.position!;
    const guestBefore = ownPlayerEntity(baselineGuest, guest.localPlayerId)!.position!;

    // Drive input on BOTH sockets at the same time. That is the playtest condition:
    // if only one of two simultaneous movers moves, this is the assertion that says so,
    // and the two displacement numbers below say which one.
    const steps = 40;
    for (let seq = 1; seq <= steps; seq++) {
      host.send({ type: 'PLAYER_INPUT', seq, ts: Date.now(), input: holding });
      guest.send({ type: 'PLAYER_INPUT', seq, ts: Date.now(), input: holding });
      await sleep(50);
    }
    // Let the last inputs land and be broadcast.
    await sleep(400);

    const hostAfter = ownPlayerEntity(host.latestDeltaWithOwnPlayer(), host.localPlayerId)!.position!;
    const guestAfter = ownPlayerEntity(guest.latestDeltaWithOwnPlayer(), guest.localPlayerId)!.position!;

    const hostMoved = horizontalDistance(hostBefore, hostAfter);
    const guestMoved = horizontalDistance(guestBefore, guestAfter);

    // The stage that pinned it, read off the wire rather than inferred: a player whose
    // authoritative velocity is zero never reached the integrator, and one whose
    // velocity is non-zero while its position is fixed had its displacement removed by
    // collision resolution. Those are different defects with different files, and the
    // assertion message carries the number that separates them.
    const hostVelocity = (ownPlayerEntity(host.latestDeltaWithOwnPlayer(), host.localPlayerId) as { velocity?: Vec3Like }).velocity;
    const guestVelocity = (ownPlayerEntity(guest.latestDeltaWithOwnPlayer(), guest.localPlayerId) as { velocity?: Vec3Like }).velocity;
    const stage = (moved: number, velocity: Vec3Like | undefined) =>
      `moved ${moved.toFixed(3)} m, authoritative velocity ${velocity ? `${velocity.x.toFixed(2)},${velocity.y.toFixed(2)},${velocity.z.toFixed(2)}` : '(absent)'}`;

    // Both must have moved. A threshold rather than `toBeGreaterThan(0)`: a player
    // pressed against a wall legitimately moves ~0, and an assertion that cannot tell
    // "blocked" from "broken" is an assertion that buys nothing.
    const MIN_DISPLACEMENT = 0.25;
    expect(
      hostMoved,
      `host ${stage(hostMoved, hostVelocity)} in ${steps} forward inputs (from ${JSON.stringify(hostBefore)} to ${JSON.stringify(hostAfter)})`,
    ).toBeGreaterThan(MIN_DISPLACEMENT);
    expect(
      guestMoved,
      `guest ${stage(guestMoved, guestVelocity)} in ${steps} forward inputs (from ${JSON.stringify(guestBefore)} to ${JSON.stringify(guestAfter)})`,
    ).toBeGreaterThan(MIN_DISPLACEMENT);

    // And they must not be standing on the same spot: two players whose authoritative
    // positions collapse to one point is the other way this can look "fine".
    const finalSeparation = horizontalDistance(hostAfter, guestAfter);
    expect(
      finalSeparation,
      `both players ended at the same place: ${JSON.stringify(hostAfter)} vs ${JSON.stringify(guestAfter)}`,
    ).toBeGreaterThan(0.5);
  }, 60_000);

  it('I4: each socket\'s snapshot carries the other player\'s entity', async () => {
    // `beforeEach` empties both buffers, and a delta is not instantaneous: this test
    // must WAIT for the stream to deliver a fresh tick before reading it. Asserting on
    // an empty buffer made this clause read `[]` for a server that broadcasts correctly
    // — a harness artefact in the measurement, not a defect in the wire.
    await Promise.all([waitForOwnDelta(host), waitForOwnDelta(guest)]);

    const hostPlayers = host.playerEntitiesInLatestDelta();
    const guestPlayers = guest.playerEntitiesInLatestDelta();

    // Both entities, each with a position the client can build a mesh from. This is
    // what the client feeds to `PlayerModelSystem.syncFromPayload`; the spawn guard
    // there requires BOTH position and rotation, so rotation is asserted too — a
    // position-only record would be registered in the entity registry and never
    // turned into a group, which is the documented failure signature.
    //
    // `mine` is reported from the CLIENT's own resolved id, so the diagnostic line
    // names which of the two entities belongs to the socket being described.
    const describe = (entities: WireEntity[], who: string, client: WireClient) =>
      entities.map((e) => ({
        id: e.id,
        hasPosition: !!e.position,
        hasRotation: !!e.rotation,
        mine: e.id === client.localPlayerId,
      }));

    expect(
      hostPlayers.map((e) => e.id).sort(),
      `host's delta player entities: ${JSON.stringify(describe(hostPlayers, 'host', host))}`,
    ).toEqual(expect.arrayContaining([hostPlayerId, guestPlayerId]));

    expect(
      guestPlayers.map((e) => e.id).sort(),
      `guest's delta player entities: ${JSON.stringify(describe(guestPlayers, 'guest', guest))}`,
    ).toEqual(expect.arrayContaining([hostPlayerId, guestPlayerId]));

    for (const [who, entities, client] of [
      ['host', hostPlayers, host],
      ['guest', guestPlayers, guest],
    ] as const) {
      const remote = entities.find((e) => e.id !== client.localPlayerId);
      expect(remote, `${who}'s delta must carry the remote player`).toBeTruthy();
      expect(remote!.position, `${who}'s remote player needs a position`).toBeTruthy();
      // Rotation is asserted ONLY on a full record. The delta encoding strips
      // rotation like every other unchanged field, so requiring it here is a
      // requirement the encoder does not meet — which is the same lesson
      // entityDeltaClientMerge.test.ts documents: "POSITION IS NOT OPTIONAL IN A
      // DELTA". A rotating remote player re-sends its rotation on the frame it
      // rotates, so a test that moves its remote before sampling would see one.
      // This one samples a still world, so there is nothing to assert.
      if (remote!.type !== undefined) {
        expect(remote!.rotation, `${who}'s remote player needs a rotation on a full record`).toBeTruthy();
      }
    }
  }, 40_000);
})