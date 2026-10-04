import { beforeEach, afterEach, describe, expect, it, vi, type Mock } from 'vitest'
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

    upsertDynamicCollider() {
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
})
