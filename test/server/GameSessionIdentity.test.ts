// File: test/server/GameSessionIdentity.test.ts
//
// TWO SOCKETS, ONE ACCOUNT, TWO PLAYERS — the mechanism, with the wire removed.
//
// The wire reproduction lives in `TwoGuestConnectionsIdentity.test.ts`; this
// file is the same bug one layer down, where the mechanism is exact. A player
// identity was ONE string used for two jobs — "which account is this"
// (`resolvePlayerIdForConnection`, server-derived, inventory filename) and
// "which player is this in THIS room" (roster key, entity key, snapshot
// `localPlayerId`, hitscan target, damage target). One string cannot do both
// jobs, because two sockets can hold the same account id: two tabs of one
// browser profile share the `guest_id` cookie, two headless sockets from one
// machine share the IP fingerprint, and one account signed in twice shares
// the `usr_` id.
//
// When that happened, the second `addPlayer` found the first player, reused
// its `PlayerState` and its entity, and re-pointed `player.ws` at the new
// socket. Both sockets then drove one capsule, read one HP pool, and every
// player-scoped message (DAMAGE_TAKEN) went to the newcomer only. That is the
// whole of "player 1 freezes and HP appears shared", and it produced no error.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { WebSocket } from 'ws'

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    mapId: string
    sessionId: string

    constructor(mapId: string, sessionId: string) {
      this.mapId = mapId
      this.sessionId = sessionId
    }

    getHandshake() {
      return { version: 1, checksum: 'mock-checksum' }
    }

    getStaticLayout() {
      return { boxes: [] }
    }

    getStaticBoxCount() {
      return 0
    }

    raycast() {
      return null
    }

    upsertDynamicCollider() {
      return undefined
    }

    removeDynamicCollider() {
      return undefined
    }

    clearDynamicColliders() {
      return undefined
    }

    captureCollisionHistoryFrame(tick: number, timestamp: number) {
      return { tick, timestamp, dynamicBoxes: [] }
    }

    isPositionValid() {
      return true
    }

    getDiagnostics() {
      return { status: 'ok' }
    }
  },
}))

import { GameSession } from '../../server/src/core/GameSession'
import { accountIdOfSessionPlayerId, mintSessionPlayerId } from '../../server/src/session/sessionIdentity'

const createRoom = (): any => ({
  id: 'room-ident',
  name: 'Identity Room',
  players: new Map(),
  selectedMap: 'map_default',
  selectedMode: 'ffa',
  status: 'waiting',
  countdown: 0,
  hostId: 'host-1',
  maxPlayers: 4,
  killLimit: 10,
  roundDurationSec: 60,
  spawnPoints: [
    { x: 0, y: 1, z: 0 },
    { x: 6, y: 1, z: 0 },
    { x: -6, y: 1, z: 0 },
  ],
})

const createMockWs = () => ({
  readyState: WebSocket.OPEN,
  send: vi.fn(),
}) as unknown as WebSocket

describe('one account, two connections', () => {
  let gameSession: GameSession

  beforeEach(() => {
    vi.useFakeTimers()
    gameSession = new GameSession(createRoom(), 60)
  })

  afterEach(() => {
    gameSession.stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('seats the first socket under the plain account id', () => {
    // The unchanged case: one connection per account is every flow that ever
    // worked, and `hasConnectedAccount` must answer false before anyone is
    // seated or the host itself would be renamed.
    expect(gameSession.hasConnectedAccount('guest_x')).toBe(false)

    gameSession.addPlayer(createMockWs(), 'guest_x', 'Alice')

    expect(gameSession.hasConnectedAccount('guest_x')).toBe(true)
    expect(gameSession.getPlayerCount()).toBe(1)
    expect(gameSession.getEntityCount()).toBe(1)
  })

  it('answers hasConnectedAccount by ACCOUNT, even when the seated player is under a derived id', () => {
    // The check that keeps a THIRD socket from colliding. Comparing session
    // ids would look at `guest_x#conn_2`, compare against `guest_x`, answer
    // no — and hand the plain id to a third connection, which then replaces
    // the first one's entity. Two sockets sharing an id was the bug; three
    // must not be reachable through a lookup that reads the wrong field.
    gameSession.addPlayer(createMockWs(), mintSessionPlayerId('guest_x', 'conn_2', true), 'Second')

    expect(gameSession.hasConnectedAccount('guest_x')).toBe(true)
    expect(accountIdOfSessionPlayerId('guest_x#conn_2')).toBe('guest_x')
  })

  it('gives the second connection of one account its own player, entity and socket binding', () => {
    // THE FIX, at the layer that enforces it. The caller (the connection
    // handler) mints the session ids; this proves the session honours them.
    const first = gameSession.addPlayer(createMockWs(), 'guest_x', 'Alice')
    const secondWs = createMockWs()
    const second = gameSession.addPlayer(secondWs, mintSessionPlayerId('guest_x', 'conn_2', true), 'Alice again')

    expect(first.id).toBe('guest_x')
    expect(second.id).toBe('guest_x#conn_2')
    expect(gameSession.getPlayerCount()).toBe(2)
    expect(gameSession.getEntityCount()).toBe(2)

    // Two entities means two HP pools. Before the fix this was one entity
    // shared by both sockets — which is what "HP appears shared" IS.
    expect(first.id).not.toBe(second.id)

    // And the per-socket bindings point at their own players: a player-scoped
    // message (DAMAGE_TAKEN) addressed through `player.ws` reaches the socket
    // that OWNS that player, not whichever one joined last.
    expect(gameSession.getPlayerByWs(secondWs)?.id).toBe(second.id)
    expect(gameSession.getSessionPlayerIdForSocket(secondWs)).toBe(second.id)
  })

  it('keeps health bound to the target entity: damage to one player never touches the other', () => {
    // NET-001's HP clause, stated as an invariant over the real damage path:
    // the amount lands on `targetId` and on nothing else, and the resulting
    // DAMAGE_TAKEN notice is routed through the TARGET's socket. With one
    // shared entity this is unwritable — there is no "other" to leave alone,
    // and there is no per-target socket to route through (the newcomer's
    // `addPlayer` re-pointed `player.ws` at its own socket, so the first
    // player's damage notices went to the second one).
    const firstWs = createMockWs()
    const secondWs = createMockWs()
    const first = gameSession.addPlayer(firstWs, 'guest_x', 'Alice')
    const second = gameSession.addPlayer(
      secondWs,
      mintSessionPlayerId('guest_x', 'conn_2', true),
      'Alice again',
    )
    const firstHealthBefore = first.health
    const secondHealthBefore = second.health

    gameSession.applyDamage(second.id, 30, first.id)

    // Only the target moved. A mutation that swaps target and source fails
    // the next line; a mutation that damages both fails the one after.
    expect(second.health).toBeLessThan(secondHealthBefore)
    expect(first.health).toBe(firstHealthBefore)
    expect(second.health).toBeGreaterThanOrEqual(0)
    expect(second.health).toBeLessThanOrEqual(second.maxHealth)

    // And the notice went to the target's socket only — the amount is
    // reduced by the source multiplier, the target's resistance and its
    // armor before the pool moves, so what is asserted here is the ROUTING
    // and the reported pool, not the arithmetic (which
    // `playerLifecycleRuntime.test.ts` pins on its own).
    const damageMessages = (secondWs as unknown as { send: { mock: { calls: unknown[][] } } }).send.mock.calls
      .map((call) => JSON.parse(String(call[0])))
      .filter((message) => message.type === 'DAMAGE_TAKEN')
    expect(damageMessages).toHaveLength(1)
    expect(damageMessages[0]).toMatchObject({ type: 'DAMAGE_TAKEN', health: second.health })

    const firstMessages = (firstWs as unknown as { send: { mock: { calls: unknown[][] } } }).send.mock.calls
      .map((call) => JSON.parse(String(call[0])))
      .filter((message) => message.type === 'DAMAGE_TAKEN')
    expect(firstMessages).toHaveLength(0)
  })

  it('clamps the target to zero and never below, per entity', () => {
    // `hp <= 0` is legal (death); negative HP is not a state any consumer
    // understands, and the pre-fix arithmetic produced it whenever the amount
    // exceeded the pool.
    const second = gameSession.addPlayer(
      createMockWs(),
      mintSessionPlayerId('guest_x', 'conn_2', true),
      'Alice again',
    )

    gameSession.applyDamage(second.id, second.health + 500, 'attacker')

    expect(second.health).toBe(0)
    expect(second.dead).toBe(true)
  })

  it('removes only the departing socket\'s player', () => {
    // The other half of per-connection identity: a leave notice must name the
    // session id of the socket that left, so the survivor's avatar is not
    // told to disappear.
    gameSession.addPlayer(createMockWs(), 'guest_x', 'Alice')
    const secondWs = createMockWs()
    gameSession.addPlayer(secondWs, mintSessionPlayerId('guest_x', 'conn_2', true), 'Alice again')

    expect(gameSession.getSessionPlayerIdForSocket(secondWs)).toBe('guest_x#conn_2')

    gameSession.removePlayer(secondWs)

    expect(gameSession.getPlayerCount()).toBe(1)
    expect(gameSession.getPlayerById('guest_x')).toBeDefined()
    expect(gameSession.getPlayerById('guest_x#conn_2')).toBeUndefined()
    expect(gameSession.hasConnectedAccount('guest_x')).toBe(true)
  })
})
