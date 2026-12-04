/**
 * Two real WebSockets, one party, individual dungeons.
 *
 * The unit suites prove the party rules and the instance allocator separately.
 * What they cannot prove is the chain: an invite crosses the wire, an accept
 * forms the party, and ONE player's portal press moves ONLY that player — the
 * other stays in the hub until they press E themselves.
 *
 * The map is `sunwell_catacombs` because its spawn is within the return
 * portal's 2 m radius — the entry portal in the overworld is 200 m from spawn
 * and a test that walks there would be measuring movement, not the transfer.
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
import type { PartyInviteState, PartyState } from '../../packages/shared-contracts/src/gameplay/party'

const SECRET = 'dungeon-group-test-secret'
const PORT = 18_982
const HOST = '127.0.0.1'
const MAP = 'sunwell_catacombs'

interface Received {
  type: string
  [key: string]: unknown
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

  constructor(readonly label: string) {}

  async connect(playerId: string): Promise<void> {
    const token = signGameApiJwt(identity(playerId), SECRET, 900)
    this.socket = new WebSocket(`ws://${HOST}:${PORT}/?token=${encodeURIComponent(token)}`)
    this.socket.on('message', (raw: Buffer) => {
      try {
        this.received.push(JSON.parse(raw.toString()) as Received)
      } catch {
        /* non-JSON is a protocol violation; a timeout reports it */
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
    for (let i = this.received.length - 1; i >= 0; i -= 1) {
      if (this.received[i]!.type === type) return this.received[i] as T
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

describe('dungeon transfer — two sockets, one party, individual dungeons', () => {
  let server: ChildProcess
  let serverOutput = ''
  let host: TestClient
  let guest: TestClient
  let gameDataDir = ''

  beforeAll(async () => {
    gameDataDir = mkdtempSync(join(tmpdir(), 'demo-dungeon-group-'))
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
          GAME_DATA_DIR: gameDataDir,
          DISABLE_DEBUG_STATUS_HOOKS: '1',
          TS_NODE_TRANSPILE_ONLY: 'true',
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

    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      const up = await new Promise<boolean>((resolve) => {
        const probe = new WebSocket(`ws://${HOST}:${PORT}/`)
        const done = (ok: boolean) => {
          probe.removeAllListeners()
          try {
            probe.close()
          } catch {
            /* closing */
          }
          resolve(ok)
        }
        probe.once('open', () => done(true))
        probe.once('error', () => done(false))
      })
      if (up) break
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    if (server.exitCode !== null) {
      throw new Error(`server exited before listening\n${serverOutput.slice(-4000)}`)
    }

    host = new TestClient('host')
    guest = new TestClient('guest')
    await host.connect(`alpha_${Date.now().toString(36)}`)
    await guest.connect(`beta_${Date.now().toString(36)}`)

    const roomId = `room_${Date.now().toString(36)}`
    host.send({
      type: 'HOST_GAME',
      name: 'Alpha',
      settings: { name: 'DungeonGroup', map: MAP, mode: 'ffa', maxPlayers: 4 },
      protocol: protocolFor(roomId),
    })
    const ack = await host.waitFor<{ roomId: string }>('JOIN_ACK')

    guest.send({
      type: 'PLAYER_JOIN',
      name: 'Beta',
      roomId: ack.roomId,
      allowLateJoin: true,
      protocol: protocolFor(ack.roomId),
    })
    await guest.waitFor('JOIN_ACK')

    host.send({ type: 'ACTION', action: 'LOBBY_FORCE_START', data: {} })
    await host.waitFor('GAME_START')
    await guest.waitFor('GAME_START')
    host.clear()
    guest.clear()
  }, 150_000)

  afterAll(async () => {
    host?.close()
    guest?.close()
    if (server && server.exitCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), 8_000)
        server.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
        server.kill()
      })
    }
    if (gameDataDir) rmSync(gameDataDir, { recursive: true, force: true })
  })

  it('forms a party across the wire', async () => {
    host.send({ type: 'PARTY_COMMAND', command: { type: 'PARTY_INVITE', targetPlayerId: 'Beta' } })

    const invite = await guest.waitFor<{ invite: PartyInviteState }>('PARTY_INVITE')
    expect(invite.invite.inviterName).toBe('Alpha')

    guest.send({
      type: 'PARTY_COMMAND',
      command: {
        type: 'PARTY_ACCEPT',
        partyId: invite.invite.partyId,
        inviterPlayerId: invite.invite.inviterPlayerId,
      },
    })

    const state = await host.waitFor<{ party: PartyState | null }>('PARTY_STATE')
    expect(state.party?.members).toHaveLength(2)
    expect(state.party?.leaderId).toBe(invite.invite.inviterPlayerId)
  })

  it('moves only the player who presses E; the other stays until they press it too', async () => {
    try {
      // Ensure the party exists even if the previous case ran alone.
      const partyState = host.last<{ party: PartyState | null }>('PARTY_STATE')?.party
      expect(partyState?.members).toHaveLength(2)

      host.clear()
      guest.clear()
      host.send({ type: 'ENTER_DUNGEON_PORTAL', portalId: 'portal_sunwell_catacombs_return' })

      const hostStart = await host.waitFor<{ sessionId: string; sessionPlayerId: string; map: string }>('GAME_START')
      expect(hostStart.map).toBe('aurelia_frontier')

      // The party is social, not a teleport group: the guest must press E
      // themselves. A group move here would be the old shared-instance bug.
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(guest.last('GAME_START')).toBeNull()

      guest.clear()
      guest.send({ type: 'ENTER_DUNGEON_PORTAL', portalId: 'portal_sunwell_catacombs_return' })
      const guestStart = await guest.waitFor<{ sessionId: string; sessionPlayerId: string; map: string }>('GAME_START')

      expect(guestStart.map).toBe('aurelia_frontier')
      // The overworld is shared, so both land in the same persistent room.
      expect(guestStart.sessionId).toBe(hostStart.sessionId)
      expect(guestStart.sessionPlayerId).not.toBe(hostStart.sessionPlayerId)
    } catch (error) {
      // The server's own log is the diagnosis: a skipped member says why.
      console.error(`[dungeon-group] server tail:\n${serverOutput.slice(-6000)}`)
      throw error
    }
  })
})