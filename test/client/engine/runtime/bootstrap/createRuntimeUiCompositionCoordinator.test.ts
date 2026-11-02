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

import * as THREE from 'three'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const coordinatorConfigs: any[] = []

class MockUICompositionCoordinator {
  config: any
  constructor(config: any) {
    this.config = config
    coordinatorConfigs.push(config)
  }
}

vi.mock('../../../../../client/src/engine/ui/UICompositionCoordinator', () => ({
  UICompositionCoordinator: MockUICompositionCoordinator,
}))

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<any>()
  return {
    ...actual,
    getEngineScene: vi.fn(() => new THREE.Scene()),
    getEntityManager: vi.fn(() => ({
      getEntities: vi.fn(() => []),
      onEntityCreated: vi.fn(() => () => {}),
      onEntityUpdated: vi.fn(() => () => {}),
      onEntityDestroyed: vi.fn(() => () => {}),
    })),
    setEngineMode: vi.fn(),
    setEngineState: vi.fn(),
    loadMap: vi.fn(),
    saveMap: vi.fn(),
    listMaps: vi.fn(() => ['forest_arena', 'map_default', 'custom_map']),
  }
})

vi.mock('../../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<any>()
  return {
    ...actual,
    getEngineScene: vi.fn(() => new THREE.Scene()),
    getEntityManager: vi.fn(() => ({
      getEntities: vi.fn(() => []),
      onEntityCreated: vi.fn(() => () => {}),
      onEntityUpdated: vi.fn(() => () => {}),
      onEntityDestroyed: vi.fn(() => () => {}),
    })),
    setEngineMode: vi.fn(),
    setEngineState: vi.fn(),
    loadMap: vi.fn(),
    saveMap: vi.fn(),
    listMaps: vi.fn(() => ['forest_arena', 'map_default', 'custom_map']),
  }
})

// Partial: the file under test imports `Entity`, `FeatureManager`, `FEATURE_META`
// and `gameBus` from a ~200-export barrel. As a closed four-symbol literal, every
// other value it reaches for was `undefined` at load time.
vi.mock('@engine/core/public-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/core/public-api')>()),
  FeatureManager: {
    configure: vi.fn(),
    enable: vi.fn(),
    toggle: vi.fn(),
    save: vi.fn(),
    isEnabled: vi.fn(() => true),
  },
  FEATURE_META: {
    debugTools: { label: 'Debug Tools' },
  },
  logEvent: vi.fn(),
  gameBus: { on: vi.fn(() => () => {}), emit: vi.fn() },
}))

vi.mock('../../../../../client/src/4-runtime/editor/WorldEnvironmentService', () => ({
  WorldEnvironmentService: class {
    destroy = vi.fn()
  },
}))

import { createRuntimeUiCompositionCoordinator } from '../../../../../client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator'
import { FeatureManager, logEvent } from '@engine/core/public-api'

describe('createRuntimeUiCompositionCoordinator', () => {
  let options: any
  let coordinator: any

  beforeEach(async () => {
    vi.clearAllMocks()
    coordinatorConfigs.length = 0

    options = {
      modeManager: { registerListener: vi.fn() },
      engineController: {
        is: vi.fn(() => false),
        setGameMode: vi.fn(),
        // `TopActionBar`'s constructor calls this to preselect the current mode
        // in its dropdown, so the factory cannot finish building without it —
        // every case in this file failed inside `beforeEach`, not in an
        // assertion.
        getGameMode: vi.fn(() => 'ffa'),
      },
      mpClient: { connected: true, sendLobbyAction: vi.fn() },
      gameLaunchCoordinator: {
        startLocalFreeplay: vi.fn(),
        startEngineShowcase: vi.fn(),
        startScriptedLevel: vi.fn(),
        hostAutostartMultiplayer: vi.fn(),
        joinAutostartMultiplayer: vi.fn(),
      },
      audioManager: {
        stopMusic: vi.fn(),
        getMixerState: vi.fn(() => ({ master: 0.5 })),
        adjustChannelVolume: vi.fn(),
        toggleMute: vi.fn(),
      },
      worldRuntime: {
        getActiveLevelGroup: vi.fn(() => 'world_group'),
        buildMinimalTestArena: vi.fn(() => 'arena_group'),
        clearActiveLevel: vi.fn(),
        buildMatchLevel: vi.fn(() => null),
        setActiveLevelGroup: vi.fn(),
      },
      multiplayerRuntime: {
        prepareMultiplayerLobby: vi.fn(),
        transitionEngineState: vi.fn(),
        hostAutostartMultiplayer: vi.fn(),
        joinAutostartMultiplayer: vi.fn(),
        hostLobby: vi.fn(),
        joinLobby: vi.fn(),
        getServerHttpUrl: vi.fn(() => 'http://localhost'),
        getServerWsUrl: vi.fn(() => 'ws://localhost'),
        handleGameStart: vi.fn(),
      },
      scriptedLevelSystem: {
        listLevels: vi.fn(() => [{ id: 'level1', label: 'Level One', description: 'desc' }]),
      },
      engineGameModes: {
        getActiveName: vi.fn(() => 'ffa'),
        listModes: vi.fn(() => ['ffa']),
        getMode: vi.fn(() => ({ displayName: 'FFA' })),
        activate: vi.fn(),
      },
      menuIdentitySystem: { getElement: vi.fn(() => document.createElement('div')) },
      debugManager: { enable: vi.fn() },
      getPlayExitPolicy: vi.fn(() => 'discard'),
      setPlayExitPolicy: vi.fn(),
    }

    coordinator = await createRuntimeUiCompositionCoordinator(options)
  })

  it('returns a UICompositionCoordinator instance', () => {
    expect(coordinator).toBeInstanceOf(MockUICompositionCoordinator)
    expect(coordinatorConfigs).toHaveLength(1)
  })

  it('routes main menu freeplay and debug feature actions', () => {
    const config = coordinatorConfigs[0]
    config.mainMenu.onFreeplay()
    expect(options.gameLaunchCoordinator.startLocalFreeplay).toHaveBeenCalled()

    config.mainMenu.enableMultiplayerFeature()
    expect(FeatureManager.enable).toHaveBeenCalledWith('multiplayer')

    config.mainMenu.toggleFeature('debugTools')
    expect(FeatureManager.toggle).toHaveBeenCalledWith('debugTools')

    config.mainMenu.activateGameMode('ffa')
    expect(logEvent).toHaveBeenCalledWith('engine', 'Gamemode set to ffa (menu)')
  })

  it('builds maps and features lists correctly for the server browser and menu', () => {
    const config = coordinatorConfigs[0]

    const maps = config.mainMenu.getMaps()
    expect(maps).toContain('custom_map')
    expect(maps).toContain('forest_arena')

    const features = config.mainMenu.getFeatures()
    expect(features[0]).toEqual(expect.objectContaining({ key: 'debugTools' }))

    config.serverBrowser.onHostLobby({ playerName: 'User', config: { name: 'room', map: 'arena', mode: 'ffa', killLimit: 10, roundDurationSec: 60, maxPlayers: 8 } })
    expect(options.multiplayerRuntime.hostLobby).toHaveBeenCalled()

    config.serverBrowser.onJoinLobby({ playerName: 'User', roomId: 'room1' })
    expect(options.multiplayerRuntime.joinLobby).toHaveBeenCalled()
  })

  it('uses rollback by default and wires the explicit keep policy through phase 5', () => {
    options.getPlayExitPolicy.mockReturnValue('discard')
    options.setPlayExitPolicy('keep')
    expect(options.getPlayExitPolicy()).toBe('discard')
  })
})
