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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gameBus } from '../../../../../client/src/1-kernel/core/EventBus'

// Minimal by design — the bootstrap graph is mocked away — but it has to carry
// every method the handlers actually call. `runtimeEventHandlers.ts:134` asks
// `isPlayerReady(activePlayerId)`, which this stub did not provide, so all eight
// cases threw `getEntityManager(...)?.isPlayerReady is not a function` while
// being registered.
vi.mock('../../../../../client/src/engine/foundation/Engine', () => ({
  getEntityManager: vi.fn(() => ({
    markPlayerPhaseReady: vi.fn(),
    isPlayerReady: vi.fn(() => false),
  })),
}))

import { bootstrapRuntimeEventHandlers } from '../../../../../client/src/4-runtime/runtime/bootstrap/runtimeEventHandlers'

describe('bootstrapRuntimeEventHandlers', () => {
  let worldRuntime: any
  let weaponSystem: any
  let stateManager: any
  let networkSyncSystem: any
  let mpClient: any
  let gameModeManager: any
  let replaySystem: any
  let runtimeOverlayCoordinator: any
  let gasBridge: any
  let debugManager: any

  beforeEach(() => {
    vi.clearAllMocks()
    gameBus.clear()

    worldRuntime = {
      getActiveRuntimePlayerId: vi.fn(() => 'player-1'),
      getLocalFreeplayPlayerId: vi.fn(() => 'player-1'),
      syncHealthChannelsFromGAS: vi.fn(),
    }
    // `runtimeEventHandlers.ts:100/:104/:110` also call `registerInstance`,
    // `setEnhancement` and `equipInstance` on the INVENTORY_READY path. A stub
    // carrying only `equip` fails that case with `registerInstance is not a
    // function`, so the whole surface the handlers touch is listed here rather
    // than discovered one crash at a time.
    //
    // `registerInstance` returns a BOOLEAN the handler branches on
    // (`if (!weaponSystem.registerInstance(...)) continue`), so the stub has to
    // answer one. `vi.fn()` returns undefined, which is falsy: the handler
    // skipped every item and nothing downstream ran.
    weaponSystem = {
      registerInstance: vi.fn(() => true),
      setEnhancement: vi.fn(),
      equipInstance: vi.fn(),
    }
    stateManager = { set: vi.fn(), get: vi.fn() }
    networkSyncSystem = { setPlayerInitReady: vi.fn() }
    const eventHandlers: Record<string, Function> = {}
    mpClient = {
      connected: true,
      sendLobbyAction: vi.fn(),
      on: vi.fn((event, callback) => {
        eventHandlers[event] = callback
      }),
      trigger: (event: string, payload: any) => eventHandlers[event]?.(payload),
    }
    gameModeManager = {
      on: vi.fn((event, callback) => {
        eventHandlers[event] = callback
      }),
      destroy: vi.fn(),
    }
    replaySystem = { recordEvent: vi.fn() }
    runtimeOverlayCoordinator = { destroy: vi.fn() }
    gasBridge = { onPickup: vi.fn() }
    debugManager = { refreshUI: vi.fn() }

    bootstrapRuntimeEventHandlers({
      worldRuntime,
      weaponSystem,
      stateManager,
      networkSyncSystem,
      mpClient,
      gameModeManager,
      replaySystem,
      debugManager,
      runtimeOverlayCoordinator,
      gasBridge,
    })

    ;(mpClient as any).eventHandlers = eventHandlers
  })

  it('processes itemPicked and forwards GAS pickup events', () => {
    gameBus.emit('itemPicked', { entityId: 'entity-1', itemId: 'ammo_9mm', quantity: 2 })

    expect(gasBridge.onPickup).toHaveBeenCalledWith('player-1', 'ammo_9mm', 2)
    expect(worldRuntime.syncHealthChannelsFromGAS).toHaveBeenCalledWith('player-1')
  })

  it('handles INVENTORY_READY and equips the correct weapon', () => {
    gameBus.emit('INVENTORY_READY', {
      playerId: 'player-1',
      equippedWeapon: 'item-1',
      equippedArmor: null,
      items: [
        { instanceId: 'item-1', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1, equipped: true },
      ],
    })

    // `equip(playerId, weaponId)` is not what the handler calls, and has not been
    // for a while: the grid inventory is instance-based, so the bridge registers
    // each grid item as a combat instance and equips by INSTANCE. Asserting
    // `equip('player-1', 'pistol')` here was asserting an older contract, and it
    // never noticed that the double's `registerInstance` returned undefined and
    // short-circuited the whole loop.
    expect(weaponSystem.registerInstance).toHaveBeenCalledWith('player-1', 'item-1', 'pistol')
    expect(weaponSystem.equipInstance).toHaveBeenCalledWith('player-1', 'item-1')
    expect(stateManager.set).toHaveBeenCalledWith('player.player-1.inventory', expect.any(Object))
  })

  it('marks player init ready when the local player completes init', () => {
    gameBus.emit('PLAYER_INIT_COMPLETE', { playerId: 'player-1' })
    expect(networkSyncSystem.setPlayerInitReady).toHaveBeenCalledWith(true)
  })

  it('sends lobby action when game mode starts and client is connected', () => {
    gameBus.emit('gameModeStarted', { modeName: 'freeplay' })
    // `LOBBY_MODE` is the action the server's lobby gate actually accepts
    // (`LobbyManager` case 'LOBBY_MODE'); `GAME_MODE_SET` fell through to the
    // gameplay-action mappers, which logged it as unknown and dropped it.
    expect(mpClient.sendLobbyAction).toHaveBeenCalledWith('LOBBY_MODE', { mode: 'freeplay' })
  })

  it('records authoritative snapshot events to replay system', () => {
    const snapshotHandler = (mpClient.on as any).mock.calls.find(([event]: unknown[]) => event === 'authoritative_snapshot')[1]
    snapshotHandler({ entities: [{ id: 'player-1' }] })

    expect(replaySystem.recordEvent).toHaveBeenCalledWith('authoritative_snapshot', expect.objectContaining({ entityCount: 1 }))
  })

  it('refreshes debug UI on round start and score update', () => {
    const roundStartHandler = (gameModeManager.on as any).mock.calls.find(([event]: unknown[]) => event === 'round_start')[1]
    const scoreUpdateHandler = (gameModeManager.on as any).mock.calls.find(([event]: unknown[]) => event === 'score_update')[1]

    roundStartHandler()
    scoreUpdateHandler()

    expect(debugManager.refreshUI).toHaveBeenCalledTimes(2)
  })

  it('destroys runtime overlays and game mode manager on beforeunload', () => {
    window.dispatchEvent(new Event('beforeunload'))

    expect(gameModeManager.destroy).toHaveBeenCalled()
    expect(runtimeOverlayCoordinator.destroy).toHaveBeenCalled()
  })

  it('registers multiplayer snapshot event handlers', () => {
    expect(mpClient.on).toHaveBeenCalledWith('authoritative_snapshot', expect.any(Function))
  })
})
