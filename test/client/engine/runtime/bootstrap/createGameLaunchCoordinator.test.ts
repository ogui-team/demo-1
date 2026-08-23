import { beforeEach, describe, expect, it, vi } from 'vitest'

const { inventoryGridManager, setRuntimePlayerIdInState } = vi.hoisted(() => ({
  inventoryGridManager: {
    initOffline: vi.fn(),
  },
  setRuntimePlayerIdInState: vi.fn((stateManager: { set: (path: string, value: unknown) => void }, playerId: string | null) => {
    stateManager.set('multiplayer.playerId', playerId)
  }),
}))

vi.mock('../../../../../client/src/0-foundation/foundation/Engine', () => ({
  ensureGameplayUiActive: vi.fn(),
  getEngineCamera: vi.fn(() => null),
  getInventoryGridManager: vi.fn(() => inventoryGridManager),
  getPhysGunSystem: vi.fn(() => ({ disable: vi.fn() })),
  getPlayController: vi.fn(() => ({ beginPlaySessionPointerCapture: vi.fn() })),
  getToolbarSystem: vi.fn(() => ({ clearPhysGunSlot: vi.fn() })),
  listMaps: vi.fn(() => ['map_default']),
  loadMap: vi.fn(),
  saveMap: vi.fn(),
  setRuntimePlayerId: vi.fn(),
  time: { now: vi.fn(() => 1000) },
}))

vi.mock('../../../../../client/src/4-runtime/runtime/bootstrap/hydrateStateManager', () => ({
  setRuntimePlayerIdInState,
}))

vi.mock('@engine/1-kernel/core/public-api', () => ({
  FeatureManager: {
    configure: vi.fn(),
    enable: vi.fn(),
    isEnabled: vi.fn(() => true),
    save: vi.fn(),
    toggle: vi.fn(),
  },
}))

import * as Engine from '../../../../../client/src/0-foundation/foundation/Engine'
import { FeatureManager } from '@engine/1-kernel/core/public-api'
import { createGameLaunchCoordinator } from '../../../../../client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator'

function createOptions(overrides: Record<string, unknown> = {}) {
  const bootstrapCoordinator = {
    setLocalPlayerDead: vi.fn(),
  }

  const collisionAuthority = {
    getStaticLayout: vi.fn(() => ({ boxes: [] })),
  }

  const worldRuntime = {
    bindNetworkSyncLocalPlayer: vi.fn(),
    bootstrapCoordinator,
    buildFlatTestMap: vi.fn(() => null),
    buildHordeArena: vi.fn(() => null),
    buildMatchLevel: vi.fn(() => null),
    buildScriptedLevel: vi.fn(() => null),
    clearActiveLevel: vi.fn(),
    ensurePlayerRuntimeState: vi.fn(),
    getActiveLevelGroup: vi.fn(() => null),
    getCollisionAuthoritySystem: vi.fn(() => collisionAuthority),
    getLocalFreeplayPlayerId: vi.fn(() => 'player_1'),
    getLocalPlayerBootstrapCoordinator: vi.fn(() => bootstrapCoordinator),
    getPinnedPlayerSpawnPosition: vi.fn(() => null),
    hardResetRuntimeState: vi.fn(),
    onSceneLoadComplete: vi.fn(),
    registerArenaSpawnPoints: vi.fn(),
    registerScriptedSpawnPoints: vi.fn(() => ({ x: 1, y: 2, z: 3 })),
    registerStaticLevelGeometryForCulling: vi.fn(),
    rehydrateEditorPlacedColliders: vi.fn(),
    resetGameplayWorld: vi.fn(),
    setActiveLevelGroup: vi.fn(),
    setActiveMapCollisionLayout: vi.fn(),
    syncCameraToLocalPlayerEntity: vi.fn(),
    syncLocalPlayerToAuthoritativeSpawn: vi.fn(),
    syncPlayControllerToLocalRotation: vi.fn(),
  }

  const base = {
    audioManager: { stopMusic: vi.fn() },
    engineController: {
      getRuntimeMode: vi.fn(() => 'play'),
      is: vi.fn(() => false),
      setGameMode: vi.fn(),
      setRuntimeMode: vi.fn(),
      suppressNextMenuShow: vi.fn(),
    },
    engineGameModes: {
      getSpawnLoadout: vi.fn(() => ({ weapons: ['weapon_1'] })),
    },
    gameHUD: { showNotification: vi.fn() },
    gameModeManager: {
      getRound: vi.fn(() => ({ roundNumber: 1 })),
      startRound: vi.fn(),
    },
    lifecycleOrchestrator: { reset: vi.fn() },
    mpClient: {
      connected: false,
      disconnect: vi.fn(),
      getLastLobbyState: vi.fn(() => ({ killLimit: 5, roundDurationSec: 120 })),
      getLastRoundState: vi.fn(() => null),
      playerId: 'player_1',
    },
    multiplayerRuntime: {
      transitionEngineState: vi.fn(),
    },
    playerModelSystem: { clearAll: vi.fn() },
    scriptedLevelSystem: {
      buildLevel: vi.fn(() => null),
      listLevels: vi.fn(() => []),
    },
    sessionLifecycleCoordinator: {
      prepareRoundInitialization: vi.fn(),
      setRuntimeMetricsSession: vi.fn(),
    },
    setPendingMatchResetMode: vi.fn(),
    spawnSystem: { findSpawnPosition: vi.fn(() => ({ x: 0, y: 0, z: 0 })) },
    stateManager: { getRaw: vi.fn(() => null), set: vi.fn() },
    worldBuildService: null,
    worldObjectAuthorityService: { clear: vi.fn(), syncRemoteWorldState: vi.fn() },
    worldRuntime,
  } as const

  const merged = {
    ...base,
    ...overrides,
  } as any

  if (overrides.engineController) {
    merged.engineController = { ...base.engineController, ...(overrides.engineController as Record<string, unknown>) }
  }
  if (overrides.mpClient) {
    merged.mpClient = { ...base.mpClient, ...(overrides.mpClient as Record<string, unknown>) }
  }
  if (overrides.scriptedLevelSystem) {
    merged.scriptedLevelSystem = { ...base.scriptedLevelSystem, ...(overrides.scriptedLevelSystem as Record<string, unknown>) }
  }
  if (overrides.worldRuntime) {
    merged.worldRuntime = { ...worldRuntime, ...(overrides.worldRuntime as Record<string, unknown>) }
  }

  return merged
}

describe('createGameLaunchCoordinator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('starts scripted levels using the current runtime bootstrap API', () => {
    const options = createOptions({
      scriptedLevelSystem: {
        buildLevel: vi.fn(() => null),
        listLevels: vi.fn(() => [{ id: 'new_map' }]),
      },
    })
    const coordinator = createGameLaunchCoordinator(options)

    coordinator.startScriptedLevel('new_map')

    expect(options.worldRuntime.setActiveMapCollisionLayout).toHaveBeenCalledWith('scripted:new_map', 'new_map')
    expect(options.setPendingMatchResetMode).toHaveBeenCalledWith('full')
    expect(options.sessionLifecycleCoordinator.setRuntimeMetricsSession).toHaveBeenCalledWith('scripted', 'new_map')
    expect(options.multiplayerRuntime.transitionEngineState).toHaveBeenCalledWith('in_game', 'scripted_level:new_map')
    expect(options.worldRuntime.registerScriptedSpawnPoints).toHaveBeenCalledWith('new_map')
    expect(options.worldRuntime.syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledWith({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 0 })
    expect(options.engineController.setRuntimeMode).toHaveBeenCalledWith('play', 'game-launch:show-gameplay-ui')
    expect(options.engineController.setGameMode).toHaveBeenCalledWith('freeplay', 'game-launch')
    expect(inventoryGridManager.initOffline).toHaveBeenCalledWith('player_1', ['weapon_1'])
    expect(setRuntimePlayerIdInState).toHaveBeenCalledWith(options.stateManager, 'player_1')
    expect(FeatureManager.configure).toHaveBeenCalled()
  })

  it('starts multiplayer matches and prepares round initialization', () => {
    const options = createOptions({
      mpClient: {
        connected: true,
      },
    })
    const coordinator = createGameLaunchCoordinator(options)

    coordinator.startMultiplayerMatch({ map: 'arena', mode: 'ffa', sessionId: 'session-1' })

    expect(options.worldRuntime.setActiveMapCollisionLayout).toHaveBeenCalledWith('arena', 'session-1')
    expect(options.worldRuntime.hardResetRuntimeState).toHaveBeenCalledWith('multiplayer_match:session-1', undefined)
    expect(options.multiplayerRuntime.transitionEngineState).toHaveBeenCalledWith('starting', 'multiplayer_game_start')
    expect(options.multiplayerRuntime.transitionEngineState).toHaveBeenCalledWith('in_game', 'multiplayer_game_start')
    expect(options.worldRuntime.setActiveLevelGroup).toHaveBeenCalledWith(null)
    expect(options.worldRuntime.bootstrapCoordinator.setLocalPlayerDead).toHaveBeenCalledWith(false)
    expect(Engine.ensureGameplayUiActive).toHaveBeenCalled()
    expect(options.gameModeManager.startRound).toHaveBeenCalled()
    expect(options.sessionLifecycleCoordinator.prepareRoundInitialization).toHaveBeenCalledWith('game_start', 'full')
    expect(options.engineController.setGameMode).toHaveBeenCalledWith('round', 'game-launch')
  })

  it('starts local freeplay and syncs generated world objects', async () => {
    const options = createOptions({
      worldRuntime: {
        getCollisionAuthoritySystem: vi.fn(() => ({
          getStaticLayout: vi.fn(() => ({
            boxes: [{
              halfExtents: { x: 1, y: 2, z: 3 },
              id: 'box1',
              position: { x: 0, y: 1, z: 2 },
            }],
          })),
        })),
      },
    })
    const coordinator = createGameLaunchCoordinator(options)

    await coordinator.startLocalFreeplay()

    expect(inventoryGridManager.initOffline).toHaveBeenCalledWith('player_1', ['weapon_1'])
    expect(options.worldObjectAuthorityService.syncRemoteWorldState).toHaveBeenCalledWith([
      expect.objectContaining({
        entityType: 'static_collider',
        id: 'box1',
        position: { x: 0, y: 1, z: 2 },
      }),
    ])
  })

  it('preserves editor camera spawn priority for horde launches triggered from editor mode', () => {
    let runtimeMode: 'editor' | 'play' = 'editor'
    const options = createOptions({
      engineController: {
        getRuntimeMode: vi.fn(() => runtimeMode),
        setRuntimeMode: vi.fn((next: 'editor' | 'play') => {
          runtimeMode = next
        }),
      },
      spawnSystem: {
        findSpawnPosition: vi.fn(() => ({ x: 0, y: 0, z: 0 })),
      },
    })
    vi.mocked(Engine.getEngineCamera).mockReturnValue({
      getWorldPosition: (vector: { set: (x: number, y: number, z: number) => unknown }) => vector.set(10, 20, 30),
      rotation: { x: 0.1, y: 0.2, z: 0.3 },
    } as any)
    const coordinator = createGameLaunchCoordinator(options)

    coordinator.startHorde({ mapId: 'horde_arena', roundLengthSeconds: 180, botCount: 0 })

    expect(options.worldRuntime.syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledWith(
      { x: 10, y: 20.2, z: 30 },
      { x: 0.1, y: 0.2, z: 0.3 },
    )
  })
})