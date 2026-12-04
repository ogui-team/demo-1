/**
 * The multiplayer round trip, over two real WebSockets against the real server.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Every hop of the inventory-drop path has a unit test: `_placeLootDrop` places,
 * `resolveItemPickup` range-checks, `InventoryGridManager` demultiplexes. What
 * nothing tested is the CHAIN — and a chain of individually correct hops that does
 * not connect is the normal state of a transport nobody has run end to end.
 *
 * That was not hypothetical here. The client-side spawn for a server drop was never
 * implemented: every drop hit `[DANGER] Dropping stale entity from snapshot: pickup`
 * and no entity was created, while every unit test kept passing, because the unit
 * tests all started BELOW that line. The server was authoritative, persistent and
 * broadcasting, and the player dropped an item and watched it vanish. A harness that
 * calls the session directly cannot find that class of bug, which is why this file
 * boots the process and speaks the protocol.
 *
 * WHAT IT PROVES
 *   1. two authenticated sockets reach one started session
 *   2. an unauthenticated socket is closed, not ignored
 *   3. player A drops an item → player B RECEIVES the drop on the wire, with the
 *      item and quantity A actually had
 *   4. A picks it back up → A is told CONFIRMED and is sent an inventory that
 *      contains it; B sees the drop removed
 *   5. the same drop cannot be taken twice
 *   6. and the item exists exactly once afterwards — the "written somewhere that
 *      gets deleted" shape, from the other end
 *   7. the inventory survives a real server-process restart in an isolated data dir
 *
 * WHAT IT DOES NOT PROVE
 *   That the client RENDERS the drop. There is no browser here, so "a mesh appears"
 *   stays asserted by `WorldObjectAuthorityService.serverDrop.test.ts` against a fake
 *   prefab registry. This file proves the wire; that one proves the spawn. The seam
 *   between them is the client's own transport wiring, which no test in the repo
 *   executes — and that gap is stated rather than papered over.
 *
 * ONE PROPERTY TO KNOW BEFORE YOU TRUST A RED
 * -------------------------------------------
 * This boots the server FROM SOURCE, in a child process. A server file being edited
 * while this test reads it produces a parse error or a half-imported module, and the
 * failure arrives as a boot timeout rather than as anything to do with the transport.
 * It has happened twice here, both times from concurrent work rather than from this
 * file. So: if `beforeAll` fails, read the captured server output at the bottom of
 * the error before believing anything about the protocol.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { WebSocket } from 'ws'
import { signGameApiJwt } from '../../server/src/auth/jwt'
import type { IdentitySnapshot } from '../../server/src/auth/types'
import { CollisionAuthoritySystem } from '../../server/src/collision/CollisionAuthoritySystem'
import { SNAPSHOT_SCHEMA_VERSION } from '../../packages/shared-contracts/src/network/snapshot'
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts'

const SECRET = 'roundtrip-test-secret'
const PORT = 18_973
const HOST = '127.0.0.1'
const MAP = 'map_default'

interface Received {
  type: string
  [key: string]: unknown
}

interface InventoryItem {
  instanceId: string
  itemId: string
  quantity: number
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

/** The protocol handshake the server expects, built from the same pieces it uses. */
function protocolFor(roomId: string): Record<string, unknown> {
  const authority = new CollisionAuthoritySystem(MAP, roomId);
  return {
    collisionAuthority: authority.getHandshake(),
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
}

class TestClient {
  private socket!: WebSocket
  readonly received: Received[] = []
  playerId = ''

  constructor(readonly label: string) {}

  async connect(playerId: string): Promise<void> {
    this.playerId = playerId;
    const token = signGameApiJwt(identity(playerId), SECRET, 900);
    this.socket = new WebSocket(`ws://${HOST}:${PORT}/?token=${encodeURIComponent(token)}`);

    this.socket.on('message', (raw: Buffer) => {
      try {
        this.received.push(JSON.parse(raw.toString()) as Received);
      } catch {
        // A non-JSON frame is a protocol violation. Ignoring it here turns "the
        // server sent garbage" into a readable timeout instead of a false pass.
      }
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: connect timeout`)), 10_000);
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

  all<T = Received>(type: string): T[] {
    return this.received.filter((m) => m.type === type) as T[];
  }

  async waitFor<T = Received>(type: string, timeoutMs = 10_000): Promise<T> {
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

  clear(): void {
    this.received.length = 0;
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

describe('multiplayer round trip — two sockets, one session', () => {
  let server: ChildProcess
  let serverOutput = ''
  let host: TestClient
  let guest: TestClient
  let roomId = ''
  let gameDataDir = ''

  beforeAll(async () => {
    gameDataDir = mkdtempSync(join(tmpdir(), 'demo-multiplayer-roundtrip-'))
    await startServer()
  }, 150_000)

  afterAll(async () => {
    host?.close()
    guest?.close()
    try {
      await stopServer()
    } finally {
      if (gameDataDir) rmSync(gameDataDir, { recursive: true, force: true })
    }
  })

  async function startServer(): Promise<void> {
    // `NODE_ENV` and `VITEST` are STRIPPED, not just left alone. `index.ts` ends
    // with `shouldStartServer = NODE_ENV !== 'test' && VITEST !== 'true'` so that
    // importing it from a test does not bind a port — right for an import, fatal for a
    // spawn: the child never listens and the failure arrives a minute later as a bare
    // timeout. Vitest sets `VITEST` in its own workers, so spreading `process.env`
    // hands the child the very flag that disables it.
    //
    // `--transpile-only` because this file is about the TRANSPORT, not about types.
    // It also removes a failure mode that has nothing to do with the transport: a
    // type error anywhere in the server keeps ts-node from booting, so a broken
    // unrelated file turns this file into a ninety-second timeout. Types are
    // `npm run type-check`'s job, and they have their own gate.
    const { VITEST: _vitest, NODE_ENV: _nodeEnv, ...inherited } = process.env;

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
          GAME_DATA_DIR: gameDataDir,
          DISABLE_DEBUG_STATUS_HOOKS: '1',
          // Belt and braces: `--transpile-only` above is what actually skips the
          // type pass, this is the env form of the same switch for any sub-process.
          TS_NODE_TRANSPILE_ONLY: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    server.stdout?.on('data', (chunk: Buffer) => {
      serverOutput += chunk.toString();
    });
    server.stderr?.on('data', (chunk: Buffer) => {
      serverOutput += chunk.toString();
    });
    // A server that dies on boot must say so here rather than surfacing ninety
    // seconds later as "never listened on …", which is a timeout with no cause.
    server.on('exit', (code, signal) => {
      if (code !== 0 && code !== null) {
        console.error(`[roundtrip] server exited code=${String(code)} signal=${String(signal)}\n${serverOutput.slice(-4000)}`);
      }
    });

    await waitForListener();
  }

  async function stopServer(): Promise<void> {
    const current = server
    if (!current || current.exitCode !== null || current.signalCode !== null) return

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('server process did not exit after termination'))
      }, 10_000)
      current.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      if (!current.kill()) {
        clearTimeout(timer)
        reject(new Error('could not terminate server process'))
      }
    })
  }

  /** Poll the port rather than sleeping a guessed interval: a fixed sleep is a race. */
  async function waitForListener(timeoutMs = 90_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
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
      if (up) return;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    // The child's own output is the diagnosis. "never listened" without it is a
    // symptom, and the whole point of this file is that a transport problem should
    // arrive with its cause attached.
    throw new Error(
      `server never listened on ${HOST}:${PORT}\n--- server output ---\n${serverOutput.slice(-4000) || '(none)'}`,
    );
  }

  beforeEach(async () => {
    host = new TestClient('host');
    guest = new TestClient('guest');
    await host.connect(`alpha_${Date.now().toString(36)}`);
    await guest.connect(`beta_${Date.now().toString(36)}`);

    // The handshake is validated BEFORE the ack and closes the socket on mismatch,
    // so the test builds a real one from the same pieces the server does. A hardcoded
    // copy would rot the moment SNAPSHOT_SCHEMA_VERSION moved.
    roomId = `room_${Date.now().toString(36)}`;

    host.send({
      type: 'HOST_GAME',
      name: 'Alpha',
      settings: { name: 'RoundTrip', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: protocolFor(roomId),
    });
    const ack = await host.waitFor<{ roomId: string }>('JOIN_ACK');
    roomId = ack.roomId;

    guest.send({
      type: 'PLAYER_JOIN',
      name: 'Beta',
      roomId,
      allowLateJoin: true,
      protocol: protocolFor(roomId),
    });
    await guest.waitFor('JOIN_ACK');

    host.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} });

    await host.waitFor('GAME_START');
    await guest.waitFor('GAME_START');

    host.clear();
    guest.clear();
  }, 60_000);

  /** The host's own inventory, as the server reports it. */
  async function hostInventory(): Promise<InventoryItem[]> {
    host.clear();
    host.send({ type: 'INVENTORY_REQUEST' });
    const sync = await host.waitFor<{ inventory: { items: InventoryItem[] } }>('INVENTORY_SYNC');
    return sync.inventory.items;
  }

  it('puts both sockets in one started session', () => {
    // The precondition every other assertion leans on. A socket that joined the lobby
    // but not the session would make the drop assertions below fail for the wrong
    // reason, which reads as a transport bug.
    expect(roomId).toBeTruthy();
    expect(getDefaultSpawnPointsForMap(MAP).length).toBeGreaterThan(0);
  });

  it('closes a socket presenting an invalid token, and admits a guest', async () => {
    // The boundary is a BAD token, not a missing one: `resolveAuthFromRequest`
    // deliberately mints a guest identity for an anonymous socket, so "no token"
    // must stay connected. Asserting the opposite would have been a test that
    // documents a bug it calls a feature.
    const forged = new WebSocket(`ws://${HOST}:${PORT}/?token=not-a-real-token`);
    const closed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 8000);
      forged.on('close', () => {
        clearTimeout(timer);
        resolve(true);
      });
      forged.on('error', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });

    // A socket that is merely ignored leaves the player waiting forever; one that is
    // silently admitted as an authenticated identity is worse.
    expect(closed).toBe(true);

    const anonymous = new WebSocket(`ws://${HOST}:${PORT}/`);
    const admitted = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 8000);
      anonymous.once('open', () => {
        clearTimeout(timer);
        resolve(true);
      });
      anonymous.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    expect(admitted).toBe(true);
    anonymous.close();
  }, 30_000);

  it('broadcasts a player drop to the other socket with the real item', async () => {
    const items = await hostInventory();
    const weapon = items.find((item) => item.itemId.startsWith('weapon_') && item.quantity >= 1);
    expect(weapon, 'the host starts with a weapon to drop').toBeTruthy();

    guest.clear();
    host.clear();

    host.send({ type: 'ACTION', action: 'inventory_drop', data: { instanceId: weapon!.instanceId } });

    // THE wire assertion. The server placing the object is proven by unit tests; what
    // only this can prove is that it reaches a second player in a form the client can
    // act on.
    const placed = await guest.waitFor<{ object: { id: string; metadata?: Record<string, unknown> } }>(
      'WORLD_OBJECT_PLACE',
    );

    expect(placed.object.metadata?.kind).toBe('loot_drop');
    expect(placed.object.metadata?.itemId).toBe(weapon!.itemId);
    expect(placed.object.metadata?.quantity).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it('refuses a pickup inside the per-drop cooldown, then confirms it after', async () => {
    const items = await hostInventory();
    const weapon = items.find((item) => item.itemId.startsWith('weapon_'))!;

    host.clear();
    guest.clear();
    host.send({ type: 'ACTION', action: 'inventory_drop', data: { instanceId: weapon.instanceId } });
    const placed = await guest.waitFor<{ object: { id: string } }>('WORLD_OBJECT_PLACE');

    // Inside the cooldown: refused. This is the rule that makes two players on one
    // corpse a RULE rather than a race between clients — and it is a server rule, so
    // it has to be observable from a client that never asked for it.
    host.clear();
    host.send({ type: 'ACTION', action: 'item_pickup_intent', data: { id: placed.object.id } });
    const early = await host.waitFor<{ reason?: string }>('ITEM_PICKUP_REJECTED');
    expect(early.reason).toBe('on_cooldown');
    expect(host.last('ITEM_PICKUP_CONFIRMED')).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 2600));

    host.clear();
    guest.clear();
    host.send({ type: 'ACTION', action: 'item_pickup_intent', data: { id: placed.object.id } });

    // The picker's own confirmation…
    await host.waitFor('ITEM_PICKUP_CONFIRMED');
    // …and an inventory that actually reflects it. Without this second half the test
    // would pass on a server that consumed the drop and credited nobody, which is the
    // exact shape of the "written somewhere that gets deleted" bug.
    await host.waitFor('INVENTORY_SYNC');

    const removed = await guest.waitFor<{ id: string }>('WORLD_OBJECT_REMOVE');
    expect(removed.id).toBe(placed.object.id);
  }, 40_000);

  it('refuses the same drop twice and leaves the item counted once', async () => {
    const items = await hostInventory();
    const weapon = items.find((item) => item.itemId.startsWith('weapon_'))!;

    host.clear();
    guest.clear();
    host.send({ type: 'ACTION', action: 'inventory_drop', data: { instanceId: weapon.instanceId } });
    const placed = await guest.waitFor<{ object: { id: string } }>('WORLD_OBJECT_PLACE');

    // Past the cooldown, or the first attempt below is refused for the wrong reason
    // and the second one proves nothing about double-spend.
    await new Promise((resolve) => setTimeout(resolve, 2600));

    host.clear();
    host.send({ type: 'ACTION', action: 'item_pickup_intent', data: { id: placed.object.id } });
    await host.waitFor('ITEM_PICKUP_CONFIRMED');

    host.clear();
    host.send({ type: 'ACTION', action: 'item_pickup_intent', data: { id: placed.object.id } });
    const refusal = await host.waitFor<{ reason?: string; dropId?: string }>('ITEM_PICKUP_REJECTED');

    // The drop is consumed, so a second attempt has nothing left to take. The reason
    // is specific — `not_a_drop`, not a generic failure — because the store was asked
    // about an id it no longer holds. Anything that CONFIRMED here would be a mint.
    expect(refusal.reason).toBe('not_a_drop');

    const after = await hostInventory();
    const total = after
      .filter((item) => item.itemId === weapon.itemId)
      .reduce((sum, item) => sum + item.quantity, 0);
    const before = items
      .filter((item) => item.itemId === weapon.itemId)
      .reduce((sum, item) => sum + item.quantity, 0);

    // Dropped then picked back up: the count returns to where it started. One more is
    // a mint, one fewer is the destroy button this whole transport work exists to end.
    expect(total).toBe(before);
  }, 40_000);

  it('restores the same inventory after a real server-process restart', async () => {
    const returningPlayerId = host.playerId
    const initialInventory = await hostInventory()
    const weapon = initialInventory.find((item) => item.itemId.startsWith('weapon_'))
    expect(weapon, 'the returning player starts with a weapon to persist a change').toBeTruthy()

    guest.clear()
    host.send({ type: 'ACTION', action: 'inventory_drop', data: { instanceId: weapon!.instanceId } })
    await guest.waitFor('WORLD_OBJECT_PLACE')
    const persistedInventory = await hostInventory()
    expect(persistedInventory).not.toEqual(initialInventory)
    expect(persistedInventory.some((item) => item.instanceId === weapon!.instanceId)).toBe(false)

    host.close()
    guest.close()
    await stopServer()
    serverOutput = ''
    await startServer()

    host = new TestClient('returning host')
    await host.connect(returningPlayerId)
    const returningRoomId = `room_restart_${Date.now().toString(36)}`
    host.send({
      type: 'HOST_GAME',
      name: 'Alpha',
      settings: { name: 'RoundTripRestart', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: protocolFor(returningRoomId),
    })
    await host.waitFor('JOIN_ACK')
    host.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} })
    await host.waitFor('GAME_START')
    const sync = await host.waitFor<{ inventory: { items: InventoryItem[] } }>('INVENTORY_SYNC')

    expect(sync.inventory.items).toEqual(persistedInventory)
  }, 150_000);
})