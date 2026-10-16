/**
 * The collider handshake is a claim about ONE MAP — and it used to answer every
 * map with the frontier's boxes.
 *
 * THE BUG (reproduced live, 2026-10-06)
 * -------------------------------------
 * `_validateServerProtocol` compared the server's `colliderChecksum` against
 * `getLocalColliderChecksum()`, which returned `getAureliaStructureColliderChecksum()`
 * — the 219-box Aurelia frontier table — unconditionally. `colliderChecksum` is
 * NOT a constant: it hashes the layout of the map THIS room is running
 *
 *     default          → 212627f8  (1 box,  the synthesized fallback floor)
 *     map_default      → 027984d5  (42 boxes + session-seeded crates)
 *     forest_arena     → cd721f33  (131)
 *     horde_arena      → 7b051280  (10)
 *     aurelia_frontier → 43c647f8  (219)  ← the only one the old check matched
 *
 * So hosting ANY other map failed its own handshake with
 * `ERR_COLLIDER_SCHEMA_MISMATCH`, the socket was closed, and the UI dropped the
 * player back to the server browser — which is exactly the reported symptom
 * ("opens a web browser, then hosts a map but gets back to the server browser").
 *
 * The fix has two halves, and both are asserted here:
 *
 *   1. `getLocalColliderChecksum(mapId, sessionId)` names the map, so the local
 *      claim is built from the same layout the server hashed. The measurement
 *      that made this safe: client and server `getMapCollisionLayout` produce
 *      IDENTICAL hashes for every map and session id, because both sides read
 *      the same `mapColliders.json` and run the same seeded RNG. The frontier is
 *      the one exception — the CLIENT's `MapCollisionData` has no frontier
 *      branch on purpose (its buildings come from `AureliaFrontierWorldBuilder`),
 *      so that map keeps using the shared table.
 *
 *   2. `JOIN_ACK` carries no map, so the check is DEFERRED there rather than
 *      answered with the wrong map's boxes. `GAME_START` carries `map` and
 *      `sessionId` and runs the real comparison — still before the world builder
 *      touches anything, which is the point of the check existing at all.
 *
 * Part 2 keeps the check honest: a genuinely drifted fingerprint must still be
 * refused. A test that only proves "hosting no longer fails" would pass if the
 * check had been deleted.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MultiplayerClient } from '../../client/src/3-network/network/MultiplayerClient'
import { CollisionAuthoritySystem } from '../../client/src/3-network/network/CollisionAuthoritySystem'
import { SNAPSHOT_SCHEMA_VERSION } from '../../client/src/3-network/network/SnapshotContract'
import {
  computeGeometryChecksum,
  getAureliaStructureColliderChecksum,
} from '../../packages/shared-contracts/src/index'
import * as serverCollision from '../../server/src/collision/MapCollisionData'
import * as EnginePublicApi from '../../client/src/1-kernel/core/public-api'

/** Every map id a room can actually be created with, plus an unrecognised one. */
const MAPS = ['default', 'map_default', 'forest_arena', 'horde_arena', 'freeplay_test', 'aurelia_frontier', 'not_a_real_map']
/** Seeded geometry differs per session, so one id is not enough to prove parity. */
const SESSIONS = ['room-1', 'room-2']

const SERVER_SESSION = 'room-123'

/** The handshake envelope as the server sends it, with a chosen geometry hash. */
function protocolFor(authority: CollisionAuthoritySystem, colliderChecksum: string) {
  return {
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    collisionAuthority: { ...authority.getHandshake(), colliderChecksum },
  }
}

/** The server's own fingerprint for a map + room, from the server's layout module. */
function serverFingerprint(mapId: string, sessionId: string): string {
  return computeGeometryChecksum(serverCollision.getMapCollisionLayout(mapId, sessionId).boxes)
}

describe('collider handshake — per-map geometry', () => {
  describe('the local claim names the same boxes the server will use', () => {
    it.each(MAPS.flatMap((mapId) => SESSIONS.map((sessionId) => [mapId, sessionId])))(
      '%s / %s',
      (mapId, sessionId) => {
        const authority = new CollisionAuthoritySystem()

        expect(authority.getLocalColliderChecksum(mapId, sessionId)).toBe(
          serverFingerprint(mapId, sessionId),
        )
      },
    )

    it('keeps answering the frontier question when no map is known', () => {
      // The pre-map callers (`AureliaFrontierWorldBuilder`, the post-build verify)
      // pass no arguments and must keep getting the frontier table, not a floor.
      const authority = new CollisionAuthoritySystem()

      expect(authority.getLocalColliderChecksum()).toBe(getAureliaStructureColliderChecksum())
      expect(authority.getLocalColliderChecksum('aurelia_frontier', SERVER_SESSION)).toBe(
        getAureliaStructureColliderChecksum(),
      )
    })
  })
})

describe('collider handshake — the socket is not closed for a non-frontier room', () => {
  let client: any
  let errors: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.spyOn(EnginePublicApi.gameBus, 'emit').mockImplementation(() => true)
    vi.spyOn(EnginePublicApi, 'logEvent').mockImplementation(() => undefined)
    client = new MultiplayerClient()
    errors = vi.fn()
    client.on('error', errors)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const errorCodes = () =>
    errors.mock.calls.map((call) => (call[0] as { code?: string }).code).filter(Boolean)

  it('accepts JOIN_ACK, which carries no map and therefore cannot be compared', () => {
    const authority = new CollisionAuthoritySystem()
    client.setCollisionAuthoritySystem(authority)

    // The arena fingerprint — the value a `map_default` room actually advertises,
    // and one the old check could never match from a client that only knew the
    // frontier table. Before the fix this emitted ERR_COLLIDER_SCHEMA_MISMATCH
    // and refused the connection, which is what bounced the host back to the
    // server browser.
    const arena = serverFingerprint('map_default', SERVER_SESSION)
    expect(arena).not.toBe(getAureliaStructureColliderChecksum())

    client['_handleMessage'](JSON.stringify({
      type: 'JOIN_ACK',
      playerId: 'player-1',
      roomId: SERVER_SESSION,
      hosted: true,
      protocol: protocolFor(authority, arena),
    }))

    expect(errorCodes()).not.toContain('ERR_COLLIDER_SCHEMA_MISMATCH')
    expect(client.roomId).toBe(SERVER_SESSION)
  })

  it('compares against the named map at GAME_START', () => {
    const authority = new CollisionAuthoritySystem()
    client.setCollisionAuthoritySystem(authority)
    const arena = serverFingerprint('map_default', SERVER_SESSION)

    // Establishes the room id the session check below compares against.
    client['_handleMessage'](JSON.stringify({
      type: 'JOIN_ACK',
      playerId: 'player-1',
      roomId: SERVER_SESSION,
      hosted: true,
      protocol: protocolFor(authority, arena),
    }))
    const gameStart = vi.fn()
    client.on('game_start', gameStart)

    client['_handleMessage'](JSON.stringify({
      type: 'GAME_START',
      map: 'map_default',
      mode: 'ffa',
      sessionId: SERVER_SESSION,
      protocol: protocolFor(authority, arena),
    }))

    expect(errorCodes()).not.toContain('ERR_COLLIDER_SCHEMA_MISMATCH')
    expect(gameStart).toHaveBeenCalledWith(
      expect.objectContaining({ map: 'map_default', sessionId: SERVER_SESSION }),
    )
  })

  it('still refuses a genuinely drifted fingerprint', () => {
    // The counterweight: if this passes while the check is deleted, the suite
    // says nothing about whether the check runs.
    const authority = new CollisionAuthoritySystem()
    client.setCollisionAuthoritySystem(authority)
    const drifted = 'deadbeef'
    expect(drifted).not.toBe(serverFingerprint('map_default', SERVER_SESSION))

    client['_handleMessage'](JSON.stringify({
      type: 'JOIN_ACK',
      playerId: 'player-1',
      roomId: SERVER_SESSION,
      hosted: true,
      protocol: protocolFor(authority, serverFingerprint('map_default', SERVER_SESSION)),
    }))
    const gameStart = vi.fn()
    client.on('game_start', gameStart)

    client['_handleMessage'](JSON.stringify({
      type: 'GAME_START',
      map: 'map_default',
      mode: 'ffa',
      sessionId: SERVER_SESSION,
      protocol: protocolFor(authority, drifted),
    }))

    expect(errorCodes()).toContain('ERR_COLLIDER_SCHEMA_MISMATCH')
    // Refused means the session never starts — a warning that leaves the world
    // building against walls the client does not have is the failure mode this
    // check exists to prevent.
    expect(gameStart).not.toHaveBeenCalled()
  })

  it('accepts the frontier fingerprint on a frontier room', () => {
    const authority = new CollisionAuthoritySystem()
    client.setCollisionAuthoritySystem(authority)
    const frontier = getAureliaStructureColliderChecksum()

    client['_handleMessage'](JSON.stringify({
      type: 'JOIN_ACK',
      playerId: 'player-1',
      roomId: SERVER_SESSION,
      hosted: true,
      protocol: protocolFor(authority, frontier),
    }))
    client['_handleMessage'](JSON.stringify({
      type: 'GAME_START',
      map: 'aurelia_frontier',
      mode: 'ffa',
      sessionId: SERVER_SESSION,
      protocol: protocolFor(authority, frontier),
    }))

    expect(errorCodes()).not.toContain('ERR_COLLIDER_SCHEMA_MISMATCH')
  })
})
