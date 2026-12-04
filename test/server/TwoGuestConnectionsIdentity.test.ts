// File: test/server/TwoGuestConnectionsIdentity.test.ts
//
// THE NET-001 REPRODUCTION, OVER THE WIRE, WITH TWO HEADLESS SOCKETS.
//
// Symptom (P0): when a second player joins, player 1 freezes and HP appears
// shared.
//
// Mechanism, established before this file existed: a player identity was ONE
// string doing two jobs. `resolvePlayerIdForConnection` answers "which ACCOUNT
// is this socket" — `usr_…` for a signed-in player, `guest_…` for a guest —
// and that same string was the lobby roster key, the session player key, the
// entity id, the snapshot `localPlayerId`, the hitscan target and the damage
// target. An account id is not unique per CONNECTION, so two sockets holding
// one account id were one player:
//
//   · `LobbyManager.joinRoom` keys `room.players` by playerId. The second
//     socket REPLACED the first's roster row: the lobby showed one row and
//     `onGameStart` sent GAME_START to one socket. PLAYER 1 NEVER STARTED —
//     that is the freeze, and it is reproducible without a single movement.
//   · In the late-join (PLAY ONLINE) path, `GameSession.addPlayer` found the
//     existing player, reused its `PlayerState`, its entity and its HP pool,
//     and re-pointed `player.ws` at the newcomer — so player-scoped messages
//     went to the wrong socket and both bars read one pool. THAT is the
//     shared HP.
//
// How two sockets come to share an account id, none of them malicious: two
// tabs of one browser profile share the `guest_id` cookie; two headless
// sockets from one machine share the IP fingerprint (`buildGuestSnapshot` is
// ip + user-agent, per `auth/player-id.ts`); one account signed in twice
// shares the `usr_` id. All three are the same collision, and the server's
// only honest answer is to give each connection its OWN session identity —
// which is what `mintSessionPlayerId` does, and what this test proves end to
// end.
//
// These two sockets hold THE SAME account id on purpose. That is the whole
// point of the file: `scripts/verify-mounts.mjs` and friends share a guest id
// as a caveat to be worked around; here it is the input.
//
// The wire harness pattern is `test/server/TwoPlayerMovementInvariant.test.ts`
// (spawn the real server, drive raw sockets, wait on messages). This file
// deliberately runs with `SNAPSHOT_BINARY=0` — the operator decision — so
// every frame stays JSON and the assertions read the payloads directly.

import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { WebSocket } from 'ws'
import { SNAPSHOT_SCHEMA_VERSION } from '../../packages/shared-contracts/src/network/snapshot'
import { getCollisionConfigMetadata } from '../../client/src/3-network/network/MapCollisionData'

const SECRET = 'two-guest-identity-secret'
const PORT = 18977
const HOST = '127.0.0.1'
const MAP = 'forest_arena'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The ts-node executable, found by walking UP from this file.
 *
 * A git worktree has no `node_modules` of its own — dependency resolution
 * walks up to the checkout's root install, but a literal relative bin path
 * (`../node_modules/ts-node/dist/bin.js` from `server/`) only exists in the
 * root checkout and is what makes the sibling harnesses unrunnable here.
 * Resolving by walk-up runs the same binary in both layouts, and throws
 * rather than silently spawning something else.
 */
function resolveTsNodeBin(): string {
  let directory = dirname(resolve(__dirname, 'server', 'package.json'))
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(directory, 'node_modules', 'ts-node', 'dist', 'bin.js')
    if (existsSync(candidate)) return candidate
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  throw new Error('ts-node not found in any parent node_modules')
}

interface Vec3Like { x: number; y: number; z: number }
interface Received { type: string; [key: string]: unknown }
interface WireEntity {
  id: string
  type?: string
  position?: Vec3Like
  velocity?: Vec3Like
  health?: number
  maxHealth?: number
  [key: string]: unknown
}
interface WireDelta extends Received {
  localPlayerId?: string
  ack?: number
  lastProcessedInput?: number
  entities?: WireEntity[]
}

/** The two fields `MultiplayerClient._getProtocolHandshake()` sends, from its own module. */
function clientProtocolHandshake(): Record<string, unknown> {
  const collisionHandshake = getCollisionConfigMetadata()
  return {
    collisionAuthority: {
      version: collisionHandshake.version,
      checksum: collisionHandshake.checksum,
    },
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
  }
}

class WireClient {
  private socket!: WebSocket
  readonly received: Received[] = []
  playerId = ''
  sessionPlayerId = ''
  roomId = ''

  /** Resolved from the first frame that names this socket, then kept. */
  localPlayerId: string | null = null

  constructor(readonly label: string) {}

  /**
   * Connect as a GUEST: no `?token=`, no `guest_id` cookie.
   *
   * Both sockets in this file take this exact route from 127.0.0.1, which is
   * what makes them share one account id — the collision under repair.
   */
  async connect(): Promise<void> {
    this.socket = new WebSocket(`ws://${HOST}:${PORT}`)
    this.socket.on('message', (raw) => {
      try {
        const message = JSON.parse(raw.toString()) as Received
        if (this.localPlayerId === null && typeof message.localPlayerId === 'string') {
          this.localPlayerId = message.localPlayerId
        }
        this.received.push(message)
      } catch {
        // A non-JSON frame is a protocol violation; swallowing it turns a real
        // fault into an unreadable timeout.
      }
    })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: connect timeout`)), 10000)
      this.socket.once('open', () => { clearTimeout(timer); resolve() })
      this.socket.once('error', (error) => { clearTimeout(timer); reject(error) })
    })
  }

  send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message))
  }

  last<T = Received>(type: string): T | null {
    for (let i = this.received.length - 1; i >= 0; i--) {
      if (this.received[i].type === type) return this.received[i] as T
    }
    return null
  }

  async waitFor<T = Received>(type: string, timeoutMs = 15000): Promise<T> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = this.last<T>(type)
      if (found) return found
      await sleep(25)
    }
    throw new Error(
      `${this.label} never received ${type}; saw: ${[...new Set(this.received.map((m) => m.type))].join(', ') || '(nothing)'}`,
    )
  }

  /** The most recent delta that actually carries this socket's own authoritative entity. */
  latestDeltaWithOwnPlayer(): WireDelta | null {
    if (!this.localPlayerId) return null
    for (let i = this.received.length - 1; i >= 0; i--) {
      const delta = this.received[i] as WireDelta
      if (delta.type !== 'WORLD_DELTA') continue
      if ((delta.entities ?? []).some((entity) => entity.id === this.localPlayerId)) return delta
    }
    return null
  }

  /**
   * The FIRST delta that carries this socket's own entity, which is also the
   * one carrying FULL records for every entity in it.
   *
   * The entity-delta path is the reason this is a separate helper rather than
   * a filter on the latest delta: an unchanged record ships as `{ id,
   * position }` and the rest of the fields — `type`, `health`, `maxHealth` —
   * are stripped until they change. The first delta for a socket starts from
   * an empty snapshot store, so its records are complete, and that is the
   * frame the per-entity pool assertions have to read.
   */
  firstDeltaWithOwnPlayer(): WireDelta | null {
    if (!this.localPlayerId) return null
    for (const received of this.received) {
      const delta = received as WireDelta
      if (delta.type !== 'WORLD_DELTA') continue
      if ((delta.entities ?? []).some((entity) => entity.id === this.localPlayerId)) return delta
    }
    return null
  }

  async waitForActiveRound(timeoutMs = 20000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const started = this.last<{ round?: { status?: string } }>('ROUND_START')
      if (started?.round?.status === 'active') return
      await sleep(50)
    }
    throw new Error(`${this.label}: round never became active`)
  }

  ownEntity(delta: WireDelta | null): WireEntity | null {
    if (!delta || !this.localPlayerId) return null
    return (delta.entities ?? []).find((entity) => entity.id === this.localPlayerId) ?? null
  }

  /**
   * Entity records for the given ids in one delta, in wire order.
   *
   * Filtered BY ID, never by `entity.type`: the entity-delta path strips
   * unchanged fields from later records, so `type === 'player'` is present on
   * a socket's first delta and absent from every idle record after it. The
   * ids are what the test already knows — each connection's session id — so
   * they are the only honest handle.
   */
  entitiesWithIds(delta: WireDelta | null, ids: string[]): WireEntity[] {
    const wanted = new Set(ids)
    return (delta?.entities ?? []).filter((entity) => wanted.has(entity.id))
  }

  close(): void {
    try { this.socket?.close() } catch { /* already gone */ }
  }
}

describe('two guest connections, one account id (NET-001)', () => {
  let serverProcess: ChildProcess
  let serverOutput = ''
  let dataRoot = ''
  const clients: WireClient[] = []

  const track = (client: WireClient): WireClient => {
    clients.push(client)
    return client
  }

  beforeAll(async () => {
    dataRoot = mkdtempSync('nexus-ident-test-')
    // `shouldStartServer` in `index.ts` suppresses `listen` when `NODE_ENV ===
    // 'test'` or `VITEST` is set, and Vitest sets `VITEST` in its own workers —
    // spreading `process.env` hands the child the flag that stops it
    // listening, and the symptom is a timeout with no cause. Both are
    // stripped. (The same trap, word for word, in TwoPlayerMovementInvariant.)
    const { VITEST: _vitest, NODE_ENV: _nodeEnv, ...inherited } = process.env

    serverProcess = spawn(
      process.execPath,
      [resolveTsNodeBin(), '--transpile-only', '-r', 'tsconfig-paths/register', 'src/index.ts'],
      {
        cwd: resolve(__dirname, '../../server'),
        env: {
          ...inherited,
          PORT: String(PORT),
          HOST,
          // A known secret: no ambient JWT_SECRET, so the auth path is
          // deterministic and nothing outside this test can mint a token for it.
          GAME_API_JWT_SECRET: SECRET,
          DISABLE_DEBUG_STATUS_HOOKS: '1',
          TS_NODE_TRANSPILE_ONLY: 'true',
          NEXUS_DATA_DIR: dataRoot,
          // JSON frames only: the operator decision, and it makes the payloads
          // directly readable by this test instead of going through the codec.
          // Pin the format this harness can read; the binary path has its own
          // coverage in test/server/SnapshotFlagDefaults.test.ts.
          SNAPSHOT_BINARY: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    serverProcess.stdout?.on('data', (chunk) => { serverOutput += chunk.toString() })
    serverProcess.stderr?.on('data', (chunk) => {
      serverOutput += chunk.toString()
      if (/EADDRINUSE|Failed to listen/i.test(String(chunk))) {
        throw new Error(`server failed to start: ${String(chunk)}`)
      }
    })
    serverProcess.on('exit', (code) => {
      serverOutput += `\n[server exited code=${String(code)}]`
    })

    const deadline = Date.now() + 90000
    for (;;) {
      // Probe with HTTP `/status`, not a WebSocket. A WS probe is itself a
      // client: the readiness loop opens and closes one, and on a busy worker
      // the close can still be in flight when `/status` is read, so a freshly
      // started server reports `clients: 1` and the fresh-start assertion fails
      // on the probe's own connection. `/status` is served by the same listener
      // and creates no client.
      let up = false
      try {
        const response = await fetch(`http://${HOST}:${PORT}/status`)
        up = response.ok
      } catch {
        up = false
      }
      if (up) break
      if (Date.now() > deadline) {
        throw new Error(`server never listened on ${HOST}:${PORT}\n--- server output ---\n${serverOutput.slice(-4000) || '(none)'}`)
      }
      await sleep(300)
    }
    // A stale server from an earlier run would answer the probe AND the
    // clients, while this process sat on a port it could not bind — which
    // reads as a session that exists on the wire and not in `/status`. The
    // freshly-started state must be EMPTY; anything else means the probe
    // found somebody else's process and every assertion after it is measuring
    // that one instead of this tree.
    const bootStatus = await (await fetch(`http://${HOST}:${PORT}/status`)).json() as {
      clients?: number
      sessions?: number
    }
    serverOutput += `[test] boot status: clients=${String(bootStatus.clients)} sessions=${String(bootStatus.sessions)}\n`
    expect(bootStatus.clients, `expected a freshly started server; got ${JSON.stringify(bootStatus)}`).toBe(0)
    expect(bootStatus.sessions).toBe(0)
  }, 150000)

  afterAll(() => {
    for (const client of clients) client.close()
    serverProcess?.kill('SIGKILL')
    if (dataRoot) {
      try { rmSync(dataRoot, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  })

  it('seats two guest sockets of one account as two players through the lobby path', async () => {
    // The lobby half of the freeze: on the unfixed tree the second join
    // REPLACED the first's roster row, so only the joiner ever received
    // GAME_START. Both sockets here hold the same guest account id.
    const host = track(new WireClient('host'))
    const joiner = track(new WireClient('joiner'))

    await host.connect()
    await joiner.connect()

    host.send({
      type: 'HOST_GAME',
      name: 'Two Guests One Account',
      settings: { name: 'Two Guests', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: clientProtocolHandshake(),
    })
    const hostAck = await host.waitFor<{ playerId: string; sessionPlayerId?: string; roomId: string }>('JOIN_ACK')
    host.playerId = hostAck.playerId
    host.sessionPlayerId = hostAck.sessionPlayerId ?? hostAck.playerId
    host.roomId = hostAck.roomId

    joiner.send({
      type: 'PLAYER_JOIN',
      name: 'Second Guest',
      roomId: host.roomId,
      allowLateJoin: true,
      protocol: clientProtocolHandshake(),
    })
    const joinerAck = await joiner.waitFor<{ playerId: string; sessionPlayerId?: string }>('JOIN_ACK')
    joiner.playerId = joinerAck.playerId
    joiner.sessionPlayerId = joinerAck.sessionPlayerId ?? joinerAck.playerId

    // ── The collision is real and both sockets hold it ──
    // Same ACCOUNT id — that is the hazard, not a test artefact. What the fix
    // changes is the SESSION id each connection plays under.
    expect(joiner.playerId).toBe(host.playerId)

    // ── The session identities are distinct ──
    // The host's is the plain account id (it was free); the joiner's carries
    // the per-socket connection suffix. On the unfixed tree `sessionPlayerId`
    // did not exist, so this assertion alone reproduces the ticket.
    expect(host.sessionPlayerId).toBe(host.playerId)
    expect(joiner.sessionPlayerId).not.toBe(joiner.playerId)
    expect(joiner.sessionPlayerId.startsWith(`${joiner.playerId}#`)).toBe(true)
    expect(joiner.sessionPlayerId).not.toBe(host.sessionPlayerId)

    // ── The freeze: BOTH sockets start the round ──
    host.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} })
    const hostStart = await host.waitFor<{ sessionPlayerId?: string }>('GAME_START')
    const joinerStart = await joiner.waitFor<{ sessionPlayerId?: string }>('GAME_START')
    expect(hostStart.sessionPlayerId).toBe(host.sessionPlayerId)
    expect(joinerStart.sessionPlayerId).toBe(joiner.sessionPlayerId)

    // `processPlayerInput` refuses every input while the round is not active,
    // and the round activates on a timer — without this wait the entity
    // clauses below could go green against a world that has not started.
    await host.waitForActiveRound()
    await joiner.waitForActiveRound()

    // ── Two entities, one per socket, each addressed by its own id ──
    await waitForOwnDelta(host)
    await waitForOwnDelta(joiner)

    // Read from each socket's FIRST delta with its own entity: that frame
    // carries full records, so the ids and the pools are both observable.
    // Later frames are delta records and would strip the health field of an
    // entity standing still.
    const hostFirst = host.firstDeltaWithOwnPlayer()
    const joinerFirst = joiner.firstDeltaWithOwnPlayer()
    expect(hostFirst).not.toBeNull()
    expect(joinerFirst).not.toBeNull()

    const expectedIds = [host.sessionPlayerId, joiner.sessionPlayerId].sort()
    expect(host.entitiesWithIds(hostFirst, expectedIds).map((entity) => entity.id).sort()).toEqual(expectedIds)
    expect(joiner.entitiesWithIds(joinerFirst, expectedIds).map((entity) => entity.id).sort()).toEqual(expectedIds)

    // And the per-entity pools on the joiner's own first delta — the wire
    // shape of "HP is not shared": two ids, two full pools, one per entity.
    const pools = joiner.entitiesWithIds(joinerFirst, expectedIds).map((entity) => ({
      id: entity.id,
      health: entity.health,
      maxHealth: entity.maxHealth,
    }))
    expect(pools).toHaveLength(2)
    for (const pool of pools) {
      expect(typeof pool.health).toBe('number')
      expect(pool.health).toBeGreaterThan(0)
      expect(pool.health).toBeLessThanOrEqual((pool.maxHealth ?? pool.health)!)
    }

    // ── Aggregate proof from the server's own unauthenticated diagnostics ──
    // Two players, because two connections hold the account id. On the
    // unfixed tree this was 1 — one entity, one HP pool, shared bars.
    const status = await (await fetch(`http://${HOST}:${PORT}/status`)).json() as {
      sessionDiagnostics?: Array<{ sessionId: string; playerCount?: number; entityCount?: number }>
    }
    const diagnostics = (status.sessionDiagnostics ?? []).find((entry) => entry.sessionId === host.roomId)
    expect(diagnostics?.playerCount).toBe(2)
    expect(diagnostics?.entityCount).toBeGreaterThanOrEqual(2)
  }, 60000)

  it('keeps the late joiner a separate player from the running host (PLAY ONLINE)', async () => {
    // The frontier path: the world is already live when the second connection
    // arrives, and it bypasses the lobby entirely. On the unfixed tree
    // `addPlayer` found the host's existing player and reused its entity, its
    // HP pool and — through `player.ws` — its socket binding, so the newcomer
    // played as the host.
    const host = track(new WireClient('late-host'))
    const joiner = track(new WireClient('late-joiner'))

    await host.connect()
    await joiner.connect()

    host.send({
      type: 'HOST_GAME',
      name: 'Frontier One Account',
      settings: { name: 'Frontier', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: clientProtocolHandshake(),
    })
    const hostAck = await host.waitFor<{ playerId: string; sessionPlayerId?: string; roomId: string }>('JOIN_ACK')
    host.playerId = hostAck.playerId
    host.sessionPlayerId = hostAck.sessionPlayerId ?? hostAck.playerId
    host.roomId = hostAck.roomId

    host.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} })
    await host.waitFor('GAME_START')
    await host.waitForActiveRound()
    await waitForOwnDelta(host)

    const hostBefore = host.ownEntity(host.latestDeltaWithOwnPlayer())
    expect(hostBefore?.id).toBe(host.sessionPlayerId)
    const hostPositionBefore = hostBefore?.position

    joiner.send({
      type: 'PLAYER_JOIN',
      name: 'Late Guest',
      roomId: host.roomId,
      allowLateJoin: true,
      protocol: clientProtocolHandshake(),
    })
    // The LATE path has no JOIN_ACK: it goes straight to GAME_START, which
    // carries the account id and the session id together. On the unfixed
    // tree that frame named the HOST's id for the newcomer's socket.
    const joinerStart = await joiner.waitFor<{ playerId?: string; sessionPlayerId?: string }>('GAME_START')

    // The joiner holds the SAME account id but plays under its own session id.
    expect(joinerStart.playerId).toBe(host.playerId)
    expect(joinerStart.sessionPlayerId).not.toBe(host.sessionPlayerId)
    expect(joinerStart.sessionPlayerId?.startsWith(`${joinerStart.playerId}#`)).toBe(true)
    joiner.sessionPlayerId = joinerStart.sessionPlayerId ?? joinerStart.playerId!

    await waitForOwnDelta(joiner)

    // The running session now holds two players under two ids — the entity
    // set the joiner receives contains its own id and the host's, each with
    // its own pool. On the unfixed tree there was ONE entity and the joiner
    // received the host's.
    const joinerFirst = joiner.firstDeltaWithOwnPlayer()
    const ids = joiner.entitiesWithIds(joinerFirst, [host.sessionPlayerId, joiner.sessionPlayerId])
      .map((entity) => entity.id)
      .sort()
    expect(ids).toEqual([host.sessionPlayerId, joiner.sessionPlayerId].sort())
    expect(joiner.localPlayerId).toBe(joiner.sessionPlayerId)

    // The joiner's own pool is its own: full health, addressed by its own id.
    const joinerOwn = joiner.ownEntity(joinerFirst)
    expect(joinerOwn?.id).toBe(joiner.sessionPlayerId)
    expect(joinerOwn?.health).toBeGreaterThan(0)

    // The host drives its entity across the join. A symptom guard rather
    // than a discriminator — the discriminating evidence is the identity
    // itself, asserted above — but it is the user-facing claim ("player 1
    // does not freeze when player 2 joins") and it fails loudly if the fix
    // ever costs the host its own body.
    let seq = 1
    const deadline = Date.now() + 4000
    let hostMoved = false
    const baseInput = {
      forward: false, backward: false, left: false, right: false,
      jump: false, sprint: false, crouch: false, yaw: 0, pitch: 0, airControl: true,
    }
    while (Date.now() < deadline && !hostMoved) {
      seq += 1
      host.send({ type: 'PLAYER_INPUT', seq, ts: Date.now(), input: { ...baseInput, forward: true } })
      const latest = host.latestDeltaWithOwnPlayer()
      const position = latest ? host.ownEntity(latest)?.position : undefined
      if (position && hostPositionBefore) {
        const travelled = Math.hypot(
          position.x - hostPositionBefore.x,
          position.y - hostPositionBefore.y,
          position.z - hostPositionBefore.z,
        )
        if (travelled > 1) hostMoved = true
      }
      await sleep(16)
    }
    expect(hostMoved).toBe(true)

    // And the aggregate agrees: two players in the room's session.
    //
    // `no-store` MATTERS here, and the reason is worth keeping in the reader's
    // mind: the server's `/status` used to send no cache headers, so any HTTP
    // cache — happy-dom's included — was free to answer this with the FIRST
    // response it saw, which was the boot-time one. The assertion then read
    // "the server has zero players" while two players were mid-round. The
    // symptom was indistinguishable from a server that never created the
    // session, which is why it took a live probe to find.
    const status = await (await fetch(`http://${HOST}:${PORT}/status`)).json() as {
      sessionDiagnostics?: Array<{ sessionId: string; playerCount?: number }>
      clients?: number
      sessions?: number
    }
    const diagnostics = (status.sessionDiagnostics ?? []).find((entry) => entry.sessionId === host.roomId)
    expect(diagnostics?.playerCount, `server log tail:\n${serverOutput.slice(-3000)}`).toBe(2)
  }, 60000)
})

/** Wait until this socket has received a delta carrying its own authoritative entity. */
async function waitForOwnDelta(client: WireClient, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (client.latestDeltaWithOwnPlayer()) return
    await sleep(25)
  }
  throw new Error(`${client.label}: never received a delta carrying its own entity`)
}
