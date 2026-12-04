// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * LATE JOIN: where does the rejoining player actually stand?
 *
 * THE SYMPTOM THIS EXISTS TO SPLIT IN HALF
 * ----------------------------------------
 * A friend disconnects from a running `aurelia_frontier` game and comes back
 * through "JOIN IN PROGRESS". The join itself works — but the joining player
 * flickers between THE MAP CENTRE (0, 0, 0, which is the middle of the
 * Crownspire keep) and his spawn zone (Sunwell Meadow, x 178 z 128, ~219 m
 * away), on his own screen and on the host's.
 *
 * Two entirely different bugs look identical from the outside:
 *
 *   (a) the SERVER puts him at the origin — or alternates between the origin
 *       and the zone — and both clients are correctly rendering a server that
 *       is lying;
 *   (b) the server is fine and ONE CLIENT owns a second writer that keeps
 *       putting him at the origin.
 *
 * Reading the code cannot settle it, because both halves have plausible
 * origin-fallbacks: the server's `getPlayerSpawnPoint` chain and the client's
 * `findSpawnPosition` fallback (`{x:0,y:1,z:0}` — the documented SpawnSystem
 * base, see AGENTS.md §3 "the origin answer is one world-build late").
 *
 * So this boots the real server, runs the real protocol, and watches the wire.
 * If every WORLD_DELTA the joiner and the host receive places him inside the
 * meadow, case (a) is excluded and the defect is client-side. If a single
 * sample lands near the origin, the server is the writer and the fix belongs
 * in `GameSession.addPlayer` / the spawn chain.
 *
 * WHY IT IS ONE LONG TEST
 * -----------------------
 * The scenario is causal — host, start, disconnect, rejoin — and re-running it
 * for each assertion would cost a full server boot each time. The assertions
 * at the end are ordered from "did the join happen" to "is he in the zone" to
 * "does he stay there", so the first failing line names the stage.
 *
 * HARNESS NOTE (same as `MultiplayerRoundTrip.test.ts`)
 * ----------------------------------------------------
 * The server is spawned FROM SOURCE in a child process with `VITEST` and
 * `NODE_ENV` stripped — `index.ts` refuses to listen otherwise. If `beforeAll`
 * fails, read the captured server output in the error before believing
 * anything about the protocol.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { WebSocket } from 'ws'
import { signGameApiJwt } from '../../server/src/auth/jwt'
import type { IdentitySnapshot } from '../../server/src/auth/types'
import { CollisionAuthoritySystem } from '../../server/src/collision/CollisionAuthoritySystem'
import { SNAPSHOT_SCHEMA_VERSION } from '../../packages/shared-contracts/src/network/snapshot'
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts'
import { AURELIA_STARTING_SPAWN } from '../../packages/shared-contracts/src/world/aurelia-zones'

const SECRET = 'latejoin-spawn-secret'
const PORT = 18_981
const HOST = '127.0.0.1'
const MAP = 'aurelia_frontier'

/** Where persistent rooms write their world (`server/data/worlds/lobby_N.json`). */
const WORLD_DIR = path.resolve(__dirname, '../../server/data/worlds')

/** The map centre: the documented SpawnSystem fallback `{x:0,y:1,z:0}`. */
const MAP_CENTRE = { x: 0, y: 1, z: 0 }
/**
 * The player start: the dedicated Crownspire square anchor (W1.1). The server
 * spawn table is a 3 m ring around it, so a correct joiner is always within
 * the tolerance below of THIS point — and never within 40 m of the origin,
 * which is what STAGE 2 checks.
 */
const SPAWN_ZONE = { x: AURELIA_STARTING_SPAWN.x, z: AURELIA_STARTING_SPAWN.z }
/**
 * How far a sample may sit from the anchor and still count as "at the spawn".
 * The base points are a 3 m ring around it and
 * `SpawnPointRegistry.calculateDeterministicOffset` nudges them apart again,
 * so tens of metres of slack. The anchor is 58 m from the map centre, so a
 * 40 m tolerance still refuses the origin — the fallback this suite exists
 * to catch.
 */
const ZONE_TOLERANCE_M = 40
/** Two samples further apart than this are a teleport, not a walk. */
const FLICKER_TOLERANCE_M = 12

interface Received {
  type: string
  [key: string]: unknown
}

interface Vec3 {
  x: number
  y: number
  z: number
}

function identity(playerId: string): IdentitySnapshot {
  return {
    userId: `usr_${playerId}`,
    isGuest: false,
    permissions: ['play'],
    provider: 'test',
    sessionId: null,
  } as unknown as IdentitySnapshot
}

/** The handshake shape `validateClientProtocol` compares (version + checksum). */
function protocolFor(roomId: string): Record<string, unknown> {
  const authority = new CollisionAuthoritySystem(MAP, roomId)
  return {
    collisionAuthority: authority.getHandshake(),
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
  }
}

class TestClient {
  private socket!: WebSocket
  readonly received: Received[] = []
  /** The server-facing id: `resolvePlayerIdForConnection` returns the JWT's `userId`. */
  serverPlayerId = ''

  constructor(readonly label: string) {}

  async connect(rawId: string): Promise<void> {
    this.serverPlayerId = `usr_${rawId}`
    const token = signGameApiJwt(identity(rawId), SECRET, 900)
    this.socket = new WebSocket(`ws://${HOST}:${PORT}/?token=${encodeURIComponent(token)}`)

    this.socket.on('message', (raw: Buffer) => {
      try {
        this.received.push(JSON.parse(raw.toString()) as Received)
      } catch {
        // A non-JSON frame is a protocol violation; ignoring it would turn
        // "the server sent garbage" into a timeout instead of a failure.
      }
    })

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: connect timeout`)), 10_000)
      this.socket.once('open', () => {
        clearTimeout(timer)
        resolve()
      })
      this.socket.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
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

  async waitFor<T = Received>(type: string, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = this.last<T>(type)
      if (found) return found
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error(
      `${this.label} never received ${type}; saw: ${[...new Set(this.received.map((m) => m.type))].join(', ') || '(nothing)'}`,
    )
  }

  clear(): void {
    this.received.length = 0
  }

  close(): void {
    this.socket.removeAllListeners()
    try {
      this.socket.close()
    } catch {
      /* already closing */
    }
  }
}

/** Every position the wire has claimed for `entityId`, in arrival order. */
function claimedPositions(client: TestClient, entityId: string): Vec3[] {
  const out: Vec3[] = []
  for (const message of client.received) {
    if (message.type !== 'WORLD_DELTA') continue
    const entities = message.entities as Array<{ id?: string; position?: Vec3 }> | undefined
    if (!Array.isArray(entities)) continue
    for (const entity of entities) {
      if (entity?.id === entityId && entity.position) out.push(entity.position)
    }
  }
  return out
}

/** One `ENTITY_SPAWNED` is sent at join and then never again — the other writer to check. */
function spawnEventPosition(client: TestClient, entityId: string): Vec3 | null {
  for (const message of client.received) {
    if (message.type !== 'ENTITY_SPAWNED') continue
    if (message.entityId !== entityId) continue
    const position = message.position as Vec3 | undefined
    if (position) return position
  }
  return null
}

const distance2 = (a: Vec3, b: Vec3): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2

function maxPairwiseDistance(points: Vec3[]): number {
  let worst = 0
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      worst = Math.max(worst, Math.sqrt(distance2(points[i], points[j])))
    }
  }
  return worst
}

function summarise(points: Vec3[]): string {
  if (points.length === 0) return '(none)'
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const zs = points.map((p) => p.z)
  const fmt = (values: number[]) =>
    `${Math.min(...values).toFixed(1)}…${Math.max(...values).toFixed(1)}`
  return `n=${points.length} x ${fmt(xs)} y ${fmt(ys)} z ${fmt(zs)}`
}

describe('late join — the rejoining player is placed at his zone, and stays there', () => {
  let server: ChildProcess
  let serverOutput = ''
  const worldFilesBefore = new Set<string>()
  const clients: TestClient[] = []

  beforeAll(async () => {
    if (fs.existsSync(WORLD_DIR)) {
      for (const name of fs.readdirSync(WORLD_DIR)) worldFilesBefore.add(name)
    }

    const { VITEST: _vitest, NODE_ENV: _nodeEnv, ...inherited } = process.env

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
          // 2026-10-11: SNAPSHOT_BINARY's default flipped to ON. This harness parses every
          // frame as JSON, so binary frames are swallowed and every delta assertion below
          // times out. Pin the format this client can read.
          SNAPSHOT_BINARY: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    server.stdout?.on('data', (chunk: Buffer) => {
      serverOutput += chunk.toString()
    })
    server.stderr?.on('data', (chunk: Buffer) => {
      serverOutput += chunk.toString()
    })
    server.on('exit', (code, signal) => {
      if (code !== 0 && code !== null) {
        console.error(`[latejoin] server exited code=${String(code)} signal=${String(signal)}\n${serverOutput.slice(-4000)}`)
      }
    })

    await waitForListener()
  }, 150_000)

  afterAll(() => {
    for (const client of clients) client.close()
    server?.kill()
    // The scenario creates a persistent world file for its room. Leaving it
    // behind would silently grow `server/data/worlds` on every run and, worse,
    // hand the next run a restored world it did not ask for.
    try {
      if (fs.existsSync(WORLD_DIR)) {
        for (const name of fs.readdirSync(WORLD_DIR)) {
          if (!worldFilesBefore.has(name)) fs.unlinkSync(path.join(WORLD_DIR, name))
        }
      }
    } catch {
      /* best effort: a leftover file is litter, not a failure */
    }
  })

  async function waitForListener(timeoutMs = 90_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const up = await new Promise<boolean>((resolve) => {
        const probe = new WebSocket(`ws://${HOST}:${PORT}/`)
        const done = (ok: boolean) => {
          probe.removeAllListeners()
          try {
            probe.close()
          } catch {
            /* already closing */
          }
          resolve(ok)
        }
        probe.once('open', () => done(true))
        probe.once('error', () => done(false))
      })
      if (up) return
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw new Error(
      `server never listened on ${HOST}:${PORT}\n--- server output ---\n${serverOutput.slice(-4000) || '(none)'}`,
    )
  }

  it(
    'keeps a late joiner inside his spawn zone on his own socket and on the host socket',
    async () => {
      const stamp = Date.now().toString(36)
      const guestRawId = `gamma_${stamp}`

      const host = new TestClient('host')
      const guest = new TestClient('guest')
      const rejoiner = new TestClient('rejoiner')
      clients.push(host, guest, rejoiner)

      await host.connect(`alpha_${stamp}`)
      await guest.connect(guestRawId)

      // ── 1. Host a PERSISTENT frontier — the same flag the server browser
      // sets for Aurelia (`ServerBrowser` → `persistent: isAureliaFrontierMap`),
      // because persistence is what keeps the room `in_game` after a disconnect.
      host.send({
        type: 'HOST_GAME',
        name: 'Alpha',
        settings: { name: 'LateJoinSpawn', map: MAP, mode: 'ffa', maxPlayers: 4, persistent: true },
        protocol: protocolFor('room_pending'),
      })
      const ack = await host.waitFor<{ roomId: string }>('JOIN_ACK')
      const roomId = ack.roomId

      guest.send({
        type: 'PLAYER_JOIN',
        name: 'Beta',
        roomId,
        allowLateJoin: true,
        protocol: protocolFor(roomId),
      })
      await guest.waitFor('JOIN_ACK')

      // ── 2. Start the match, and let both sockets confirm they are in it.
      host.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} })
      await host.waitFor('GAME_START')
      await guest.waitFor('GAME_START')

      const zoneSpawnPoints = getDefaultSpawnPointsForMap(MAP)
      expect(zoneSpawnPoints.length, 'aurelia has a spawn ring to spawn into').toBeGreaterThan(0)

      // ── 3. The disconnect. The player id is the JWT's `userId`, so the same
      // identity on a new socket is the SAME player — which is what makes the
      // rejoin a rejoin rather than a stranger arriving.
      guest.close()
      await new Promise((resolve) => setTimeout(resolve, 1000))

      // ── 4. Rejoin through the same door the browser's button uses.
      await rejoiner.connect(guestRawId)
      rejoiner.send({
        type: 'PLAYER_JOIN',
        name: 'Beta',
        roomId,
        allowLateJoin: true,
        protocol: protocolFor(roomId),
      })

      const lateStart = await rejoiner.waitFor<{ late?: boolean; playerId?: string }>('GAME_START')
      expect(
        lateStart.late,
        'the rejoin must be admitted as a LATE join, not bounced to ROOM_UNAVAILABLE',
      ).toBe(true)
      expect(lateStart.playerId).toBe(rejoiner.serverPlayerId)

      // ── 5. Watch the wire. Nobody sends input, so a correct server holds
      // both players on their spawn points for the whole window; any movement
      // in these samples is the server moving them, not a player.
      host.clear()
      rejoiner.clear()
      await new Promise((resolve) => setTimeout(resolve, 1500))

      const joinerOnOwnSocket = claimedPositions(rejoiner, rejoiner.serverPlayerId)
      const joinerOnHostSocket = claimedPositions(host, rejoiner.serverPlayerId)
      const hostOnJoinerSocket = claimedPositions(rejoiner, host.serverPlayerId)

      const report = {
        joinerOnOwnSocket: summarise(joinerOnOwnSocket),
        joinerOnHostSocket: summarise(joinerOnHostSocket),
        hostOnJoinerSocket: summarise(hostOnJoinerSocket),
        joinerSpawnEventOwn: spawnEventPosition(rejoiner, rejoiner.serverPlayerId),
        joinerSpawnEventHost: spawnEventPosition(host, rejoiner.serverPlayerId),
        entitySpawnedSeenByHost: rejoiner.received.length > 0 || host.received.length > 0,
      }
      console.log('[latejoin] wire report', report)

      const stage = (message: string): never => {
        throw new Error(
          `${message}\n--- wire report ---\n${JSON.stringify(report, null, 2)}\n`
          + `--- server tail ---\n${serverOutput.slice(-3000) || '(none)'}`,
        )
      }

      // STAGE 1 — the join happened and the wire carries his position at all.
      // A missing entity would make every later assertion pass vacuously, which
      // is the "a test that cannot fail" trap.
      if (joinerOnOwnSocket.length < 10) stage(`the joiner's own socket reported his position only ${joinerOnOwnSocket.length}×`)
      if (joinerOnHostSocket.length < 10) stage(`the host socket reported the joiner's position only ${joinerOnHostSocket.length}×`)
      if (hostOnJoinerSocket.length < 10) stage(`the joiner's socket reported the host's position only ${hostOnJoinerSocket.length}×`)

      // STAGE 2 — nobody claims he is at the map centre. One sample anywhere
      // near (0, 0, 0) is the bug: the square anchor is 58 m out, so no
      // tolerance around the anchor and no tolerance around the origin can
      // both be wrong.
      for (const [who, points] of [
        ['his own socket', joinerOnOwnSocket],
        ['the host socket', joinerOnHostSocket],
      ] as const) {
        const atCentre = points.find((p) => Math.sqrt(distance2(p, MAP_CENTRE)) < ZONE_TOLERANCE_M)
        if (atCentre) stage(`the joiner's position on ${who} hit the map centre: ${JSON.stringify(atCentre)}`)
      }

      // STAGE 3 — he is IN his zone, not merely far from the centre. Between
      // the two, a wrong-but-distant spawn (the generic arena table, say) is
      // caught by one of them and cannot hide behind the other.
      for (const [who, points] of [
        ['his own socket', joinerOnOwnSocket],
        ['the host socket', joinerOnHostSocket],
      ] as const) {
        const outside = points.find(
          (p) => Math.hypot(p.x - SPAWN_ZONE.x, p.z - SPAWN_ZONE.z) > ZONE_TOLERANCE_M,
        )
        if (outside) stage(`the joiner's position on ${who} left the spawn zone: ${JSON.stringify(outside)}`)
      }

      // STAGE 4 — he stays there. Two samples further apart than a player can
      // walk in a tick is the flicker itself: the server alternating between
      // two answers is what both screens render as teleporting.
      for (const [who, points] of [
        ['his own socket', joinerOnOwnSocket],
        ['the host socket', joinerOnHostSocket],
      ] as const) {
        const worst = maxPairwiseDistance(points)
        if (worst > FLICKER_TOLERANCE_M) {
          stage(`the joiner's position on ${who} flickered — worst jump ${worst.toFixed(1)} m`)
        }
      }

      // The host is a control: he never moved, so a centre sample here would
      // mean the defect is not specific to the late joiner at all.
      const hostAtCentre = hostOnJoinerSocket.find((p) => Math.sqrt(distance2(p, MAP_CENTRE)) < ZONE_TOLERANCE_M)
      if (hostAtCentre) stage(`the HOST's position on the joiner's socket hit the map centre: ${JSON.stringify(hostAtCentre)}`)

      expect(joinerOnOwnSocket.length).toBeGreaterThan(0)
    },
    120_000,
  )
})
