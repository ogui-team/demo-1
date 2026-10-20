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

import { beforeEach, afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { WebSocket } from 'ws'

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    mapId: string
    sessionId: string
    /** Every id this session was asked to block movement for. */
    readonly colliderUpserts: string[] = []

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

    upsertDynamicCollider(id: string) {
      this.colliderUpserts.push(id)
      return undefined
    }
    removeDynamicCollider() {
      return undefined
    }

    clearDynamicColliders() {
      return undefined
    }

    captureCollisionHistoryFrame(_tick: number, _timestamp: number) {
      return { tick: _tick, timestamp: _timestamp, dynamicBoxes: [] }
    }

    isPositionValid() {
      return true
    }

    getDiagnostics() {
      return { status: 'ok' }
    }
  },
}))

import * as broadcastRuntime from '../../server/src/session/broadcastRuntime'
import { GameSession } from '../../server/src/core/GameSession'
import { inventoryManager } from '../../server/src/system/InventoryManager'

/**
 * A confirmed pickup has to be visible in the picker's bag, not just in the server's
 * file.
 *
 * THE LOOP THIS CLOSES
 * --------------------
 * `inventory_drop` consumes the item server-side and places it in the world. The
 * client spawns that drop (see
 * `test/client/engine/gameplay/systems/WorldObjectAuthorityService.serverDrop.test.ts`),
 * presses E, and `InventoryPickupService` asks the server. The server range-checks,
 * credits the inventory, consumes the drop and answers `ITEM_PICKUP_CONFIRMED`.
 *
 * The client deliberately does NOT grant locally on that path — local grants are
 * only for drops the server has never heard of, precisely so a server-credited
 * item is not minted twice. So the `INVENTORY_SYNC` is the only thing that can put
 * the item in the client's grid.
 *
 * It was never sent. The player pressed E, the loot disappeared, the HUD said
 * collected, and the bag did not change until some unrelated mutation happened to
 * push a sync. The server had the item the entire time.
 */

const createRoom = (): any => ({
  id: 'room-1',
  name: 'Test Room',
  players: new Map(),
  selectedMap: 'map_default',
  selectedMode: 'ffa',
  status: 'waiting',
  countdown: 0,
  hostId: 'host-1',
  maxPlayers: 4,
  killLimit: 10,
  roundDurationSec: 60,
  spawnPoints: [{ x: 0, y: 1, z: 0 }],
})

const createMockWs = () => ({
  readyState: WebSocket.OPEN,
  send: vi.fn(),
}) as unknown as WebSocket

/**
 * Every message the session addressed to one socket, parsed.
 *
 * The LAST one of a type, not the count: this session also syncs on its own tick,
 * so how many syncs a pickup produces depends on how much clock it consumed. What
 * has to be true is that a sync carrying the credit was sent at all, and that the
 * newest one is not stale.
 */
function lastSentTo(ws: WebSocket, type: string): any | null {
  const sendTo = broadcastRuntime.sendTo as Mock
  const matching = sendTo.mock.calls.filter((call) => call[0] === ws && call[1]?.type === type)
  return matching.length > 0 ? matching[matching.length - 1][1] : null
}

/**
 * The newest object the session placed in the world, for tests that did not place
 * it themselves — `inventory_drop` generates the id server-side, which is the point
 * of it.
 */
function lastBroadcastOfType(type: string): any | null {
  const broadcastAll = broadcastRuntime.broadcastAll as Mock
  const matching = broadcastAll.mock.calls.filter((call) => call[0]?.type === type)
  return matching.length > 0 ? matching[matching.length - 1][0] : null
}

describe('GameSession — a confirmed pickup reaches the picker inventory', () => {
  let gameSession: GameSession
  let mockWs: WebSocket
  let sendToSpy: Mock
  /**
   * A fresh id per run, because `inventoryManager` persists to the server data root
   * and a fixed `player-1` accumulates a pistol on every run — which reads as a
   * production bug in an assertion about item counts.
   */
  let playerId: string
  let runCounter = 0

  beforeEach(() => {
    vi.useFakeTimers()
    sendToSpy = vi.spyOn(broadcastRuntime, 'sendTo')
    vi.spyOn(broadcastRuntime, 'broadcastAll')
    vi.spyOn(broadcastRuntime, 'broadcastOthers')
    mockWs = createMockWs()
    playerId = `pickup-sync-${Date.now()}-${runCounter++}`
    gameSession = new GameSession(createRoom(), 60)
    gameSession.addPlayer(mockWs, playerId, 'Alice')
    vi.runAllTimers()
    sendToSpy.mockClear()
  })

  afterEach(() => {
    gameSession.removePlayer(mockWs)
    inventoryManager.evict(playerId)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** Place a drop on the player, exactly as a loot roll or an inventory drop does. */
  function placeDropAtPlayer(itemId: string, quantity: number): string {
    const actor = gameSession.getPlayerById(playerId)!
    const dropId = 'drop-test-1'
    ;(gameSession as any)._placeLootDrop({
      worldObjectId: dropId,
      itemId,
      quantity,
      position: { x: actor.position.x, y: actor.position.y, z: actor.position.z },
    })
    return dropId
  }

  it('sends INVENTORY_SYNC carrying the credited item', () => {
    // `getOrCreate`, not `get`: an unseen id is seeded with the default kit, so the
    // baseline has to be read from the same call the pickup's sync will use or the
    // two counts disagree about five kit items that were never part of this test.
    const before = inventoryManager.getOrCreate(playerId).items.length
    const dropId = placeDropAtPlayer('weapon_pistol', 2)

    // Past the per-drop cooldown, which is what makes two players on one corpse a
    // rule instead of a silent second loss. The clock advance also fires the
    // session's own tick, so the send log is cleared afterwards and only the
    // pickup's own traffic is asserted on.
    vi.advanceTimersByTime(3000)
    sendToSpy.mockClear()

    gameSession.handleAction(mockWs, 'item_pickup_intent', { id: dropId })

    expect(lastSentTo(mockWs, 'ITEM_PICKUP_CONFIRMED')).not.toBeNull()

    const sync = lastSentTo(mockWs, 'INVENTORY_SYNC')
    expect(sync).not.toBeNull()
    const items = sync.inventory.items as Array<{ itemId: string; quantity: number }>
    expect(items.length).toBe(before + 1)
    expect(items.some((item) => item.itemId === 'weapon_pistol')).toBe(true)
  })

  it('sends no sync when the pickup was refused, and leaves the drop alone', () => {
    const dropId = placeDropAtPlayer('weapon_pistol', 1)

    // Inside the cooldown window: refused, so the item is NOT credited and the
    // client's grid must not be rewritten either.
    gameSession.handleAction(mockWs, 'item_pickup_intent', { id: dropId })

    expect(lastSentTo(mockWs, 'ITEM_PICKUP_REJECTED')).not.toBeNull()
    expect(lastSentTo(mockWs, 'ITEM_PICKUP_CONFIRMED')).toBeNull()
    expect(lastSentTo(mockWs, 'INVENTORY_SYNC')).toBeNull()
  })

  it('registers no movement collider for a drop', () => {
    // `upsertDynamicCollider` feeds `getMovementBlockingBoxes`, and `isPositionValid`
    // computes dx = dz = 0 for any candidate inside the box — so a 35 cm collider at
    // the actor's own feet makes every nearby position invalid. The player drops an
    // item and cannot walk away until they pick it back up.
    const dropId = placeDropAtPlayer('weapon_pistol', 1)

    const colliders = (gameSession as any).collisionAuthority.colliderUpserts as string[]
    expect(colliders).not.toContain(dropId)
  })

  it('carries a smith roll out with a hand-dropped item and back again on pickup', () => {
    inventoryManager.getOrCreate(playerId)
    const given = inventoryManager.giveInstance(playerId, 'weapon_scimitar', 1, {
      enhancementLevel: 7,
      isCorrupted: true,
      affixes: ['of_the_ox'],
      sourceTableId: 'loot_mid',
    })
    expect(given.ok).toBe(true)
    const instanceId = given.inventory.items[given.inventory.items.length - 1].instanceId

    gameSession.handleAction(mockWs, 'inventory_drop', { instanceId })
    const dropId = lastBroadcastOfType('WORLD_OBJECT_PLACE')?.object?.id
    expect(typeof dropId).toBe('string')

    vi.advanceTimersByTime(3000)
    sendToSpy.mockClear()
    gameSession.handleAction(mockWs, 'item_pickup_intent', { id: dropId })

    const sync = lastSentTo(mockWs, 'INVENTORY_SYNC')
    expect(sync).not.toBeNull()
    // Without the roll travelling with the drop this comes back through `givePlain`
    // as a stackable +0, and the +7 is gone for good — the same silent loss
    // `ServerInventoryWriter` exists to prevent, reached by a different door.
    const restored = (sync.inventory.items as Array<{ metadata?: Record<string, unknown> }>)
      .find((item) => (item.metadata as { enhancementLevel?: number } | undefined)?.enhancementLevel !== undefined);
    expect(restored?.metadata?.enhancementLevel).toBe(7);
    expect(restored?.metadata?.isCorrupted).toBe(true);
    expect(restored?.metadata?.affixes).toEqual(['of_the_ox'])
  })

  it('drops an out-of-range enhancement level rather than clamping it', () => {
    inventoryManager.getOrCreate(playerId)
    const given = inventoryManager.giveInstance(playerId, 'weapon_scimitar', 1, {
      enhancementLevel: 99,
    })
    const instanceId = given.inventory.items[given.inventory.items.length - 1].instanceId

    gameSession.handleAction(mockWs, 'inventory_drop', { instanceId })
    const dropId = lastBroadcastOfType('WORLD_OBJECT_PLACE')?.object?.id

    vi.advanceTimersByTime(3000)
    gameSession.handleAction(mockWs, 'item_pickup_intent', { id: dropId })

    // A clamp would hide the bug; dropping the field makes the item a plain one and
    // says so, which is what `hasPerInstanceState` is for.
    const sync = lastSentTo(mockWs, 'INVENTORY_SYNC');
    (sync?.inventory.items as Array<{ metadata?: Record<string, unknown> }>).forEach((item) => {
      expect(item.metadata?.enhancementLevel).toBeUndefined()
    })
  })
})
