import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { busListeners, gameBus, mockStateManager } = vi.hoisted(() => {
  type Listener = (payload: any) => void
  const listeners = new Map<string, Set<Listener>>()

  return {
    busListeners: listeners,
    gameBus: {
      emit: vi.fn((event: string, payload: any) => {
        for (const listener of listeners.get(event) ?? []) {
          listener(payload)
        }
      }),
      on: vi.fn((event: string, listener: Listener) => {
        const registered = listeners.get(event) ?? new Set<Listener>()
        registered.add(listener)
        listeners.set(event, registered)
        return () => {
          registered.delete(listener)
          if (registered.size === 0) {
            listeners.delete(event)
          }
        }
      }),
    },
    mockStateManager: {
      get: vi.fn(() => null),
      getRaw: vi.fn(() => undefined),
      set: vi.fn(),
    },
  }
})

vi.mock('../../../../../client/src/0-foundation/foundation/Engine', () => ({
  ensureGameplayUiActive: vi.fn(),
  getInventoryGridManager: vi.fn(() => null),
  getPlayController: vi.fn(() => ({ getMovementInput: vi.fn(() => null) })),
  getStateManagerInstance: vi.fn(() => mockStateManager),
  setRuntimePlayerId: vi.fn(),
  time: { now: vi.fn(() => 1000) },
}))

vi.mock('../../../../../client/src/1-kernel/core/EventBus', () => ({
  gameBus,
}))

vi.mock('../../../../../client/src/1-kernel/core/EventLogger', () => ({
  logEvent: vi.fn(),
}))

vi.mock('../../../../../client/src/1-kernel/core/InputContext', () => ({
  getContext: vi.fn(() => 'game'),
}))

vi.mock('../../../../../client/src/4-runtime/diagnostics/debug/RuntimeDiagnosticsCoordinator', () => ({
  RuntimeDiagnosticsCoordinator: class RuntimeDiagnosticsCoordinator {},
}))

vi.mock('../../../../../client/src/3-network/network/NetworkConnectionResolver', () => ({
  NetworkConnectionResolver: class NetworkConnectionResolver {
    resolveHttpUrl(): string {
      return 'http://localhost:3000'
    }

    resolveWebSocketUrl(): string {
      return 'ws://localhost:3000'
    }
  },
}))

vi.mock('../../../../../client/src/2-systems/gameplay/game/AvatarBuilder', () => ({
  normalizeAvatarAppearance: vi.fn((appearance: unknown) => appearance),
}))

vi.mock('../../../../../client/src/2-systems/ArchetypeDefinitions', () => ({
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID: 'default_archetype',
  resolveTropicalHorrorArchetypeId: vi.fn((id: string | null | undefined) => id ?? 'default_archetype'),
}))

import { setRuntimePlayerId } from '../../../../../client/src/0-foundation/foundation/Engine'
import { MultiplayerRuntimeCoordinator } from '../../../../../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator'

type Listener = (payload: any) => void

function createMpClient() {
  const handlers = new Map<string, Listener>()

  return {
    client: {
      connected: false,
      getLastAuthoritativeSnapshot: vi.fn(() => null),
      getLastLobbyState: vi.fn(() => null),
      getLastRoundState: vi.fn(() => null),
      getProtocolDiagnostics: vi.fn(() => ({ recentIncoming: [] })),
      inGame: false,
      markGameplayReady: vi.fn(),
      off: vi.fn((event: string) => {
        handlers.delete(event)
      }),
      on: vi.fn((event: string, handler: Listener) => {
        handlers.set(event, handler)
      }),
      playerId: null,
      requestFullSync: vi.fn(),
      roomId: null,
      sendAppearance: vi.fn(),
      sendLobbyAction: vi.fn(),
      sendMovementCommand: vi.fn(),
    },
    handlers,
  }
}

function makeCoordinator(overrides: Record<string, unknown> = {}) {
  const mp = createMpClient()
  const gameModeHandlers = new Map<string, Listener>()
  const bootstrapCoordinator = {
    isAwaitingAuthoritativeSpawn: vi.fn(() => false),
    isLocalPlayerDead: vi.fn(() => false),
  }

  const baseConfig = {
    engineController: {
      getRuntimeMode: vi.fn(() => 'editor'),
      is: vi.fn(() => false),
      requestSessionAuthorityIntent: vi.fn(),
      setAppState: vi.fn(() => true),
      setRuntimeMode: vi.fn(),
      state: 'boot',
      transition: vi.fn(() => true),
    },
    gameHUD: { getPlayerMode: vi.fn(() => 'menu') },
    gameModeManager: {
      getPlayers: vi.fn(() => []),
      getRound: vi.fn(() => ({ roundNumber: 1, status: 'active', timeRemainingMs: 10 })),
      off: vi.fn((event: string) => {
        gameModeHandlers.delete(event)
      }),
      on: vi.fn((event: string, handler: Listener) => {
        gameModeHandlers.set(event, handler)
      }),
    },
    healthSystem: {},
    hitFeedback: { showDamageTaken: vi.fn(), showHitMarker: vi.fn(), showKillConfirm: vi.fn(), showDeathScreen: vi.fn() },
    liveCullingSystem: { getDiagnostics: vi.fn(() => ({ active: true })) },
    mpClient: mp.client,
    networkSyncSystem: { clearLiveLocalInput: vi.fn() },
    overlayRuntime: {
      attachInGameModePanelClient: vi.fn(),
      buildRuntimeIssueSnapshot: vi.fn(() => ({ ok: true })),
      setInGameMode: vi.fn(),
      showServerBrowser: vi.fn(),
    },
    playerModelSystem: {
      getLocalAppearance: vi.fn(() => ({ bodyColor: 0, modelVariant: 'default' })),
      setLocalPlayerId: vi.fn(),
      syncFromPayload: vi.fn(),
    },
    runtimeDiagnosticsCoordinator: {
      getNetworkHealthWarnings: vi.fn(() => []),
      getRenderingHealthWarnings: vi.fn(() => []),
      getServerStatus: vi.fn(() => ({})),
    },
    weaponSystem: {},
    worldRuntime: {
      getActiveRuntimePlayerId: vi.fn(() => null),
      getLocalPlayerBootstrapCoordinator: vi.fn(() => bootstrapCoordinator),
      hardResetRuntimeState: vi.fn(),
    },
  }

  const config = {
    ...baseConfig,
    ...overrides,
  } as any

  if (overrides.engineController) {
    config.engineController = { ...baseConfig.engineController, ...(overrides.engineController as Record<string, unknown>) }
  }
  if (overrides.mpClient) {
    config.mpClient = { ...mp.client, ...(overrides.mpClient as Record<string, unknown>) }
  }
  if (overrides.playerModelSystem) {
    config.playerModelSystem = { ...baseConfig.playerModelSystem, ...(overrides.playerModelSystem as Record<string, unknown>) }
  }
  if (overrides.worldRuntime) {
    config.worldRuntime = { ...baseConfig.worldRuntime, ...(overrides.worldRuntime as Record<string, unknown>) }
  }

  return {
    config,
    coordinator: new MultiplayerRuntimeCoordinator(config),
    mpHandlers: mp.handlers,
  }
}

beforeEach(() => {
  busListeners.clear()
  mockStateManager.getRaw.mockReset()
  mockStateManager.getRaw.mockReturnValue(undefined)
  mockStateManager.get.mockReset()
  mockStateManager.get.mockReturnValue(null)
  mockStateManager.set.mockReset()
  vi.clearAllMocks()
})

afterEach(() => {
  busListeners.clear()
})

describe('MultiplayerRuntimeCoordinator', () => {
  it('transitions engine states using the engine controller', () => {
    const engineController = {
      getRuntimeMode: vi.fn(() => 'editor'),
      is: vi.fn((state: string) => state === 'boot'),
      requestSessionAuthorityIntent: vi.fn(),
      setAppState: vi.fn((next: string) => next === 'menu' || next === 'lobby'),
      setRuntimeMode: vi.fn(),
      state: 'boot',
      transition: vi.fn(() => false),
    }
    const { coordinator } = makeCoordinator({ engineController })

    expect(coordinator.transitionEngineState('menu', 'test')).toBe(true)
    expect(engineController.setAppState).toHaveBeenCalledWith('menu')

    engineController.is = vi.fn((state: string) => state === 'menu')
    expect(coordinator.transitionEngineState('lobby', 'test')).toBe(true)
    expect(engineController.setAppState).toHaveBeenCalledWith('lobby')
  })

  it('returns false when engine state transition prereqs fail', () => {
    const engineController = {
      getRuntimeMode: vi.fn(() => 'editor'),
      is: vi.fn((state: string) => state === 'boot'),
      requestSessionAuthorityIntent: vi.fn(),
      setAppState: vi.fn(() => false),
      setRuntimeMode: vi.fn(),
      state: 'boot',
      transition: vi.fn(() => false),
    }
    const { coordinator } = makeCoordinator({ engineController })

    expect(coordinator.transitionEngineState('lobby', 'test')).toBe(false)
    expect(engineController.setAppState).toHaveBeenCalledWith('menu')
  })

  it('tracks gameplay session activity from controller state', () => {
    const engineController = {
      getRuntimeMode: vi.fn(() => 'play'),
      is: vi.fn((state: string) => state === 'in_game'),
      requestSessionAuthorityIntent: vi.fn(),
      setAppState: vi.fn(() => true),
      setRuntimeMode: vi.fn(),
      state: 'in_game',
      transition: vi.fn(() => true),
    }
    const { config, coordinator } = makeCoordinator({ engineController })

    expect(coordinator.isGameplaySessionActive()).toBe(true)

    config.engineController.is.mockImplementation(() => false)
    expect(coordinator.isGameplaySessionActive()).toBe(false)
  })

  it('sets the runtime player id early when multiplayer connected arrives', () => {
    const playerModelSystem = {
      getLocalAppearance: vi.fn(() => ({ bodyColor: 0, modelVariant: 'default' })),
      setLocalPlayerId: vi.fn(),
      syncFromPayload: vi.fn(),
    }
    const { coordinator, mpHandlers } = makeCoordinator({
      mpClient: {
        playerId: 'player-abc',
      },
      playerModelSystem,
    })

    coordinator.setSessionLifecycleCoordinator({
      getRuntimeMetricsSessionId: vi.fn(() => null),
      handleConnected: vi.fn(),
      handleDisconnected: vi.fn(),
      handleInitializeRound: vi.fn(),
      handleLocalPlayerActualized: vi.fn(),
      handleLocalPlayerDeath: vi.fn(),
      handlePlayerRespawn: vi.fn(),
      handleRoundEnd: vi.fn(),
      setRuntimeMetricsSession: vi.fn(),
      shouldCaptureRuntimeMetrics: vi.fn(() => false),
    })

    coordinator.wire()

    const connectedHandler = mpHandlers.get('connected')
    expect(connectedHandler).toBeTypeOf('function')

    connectedHandler?.({ hosted: false, playerId: 'player-abc', roomId: 'room-123' })

    expect(playerModelSystem.setLocalPlayerId).toHaveBeenCalledWith('player-abc')
    expect(setRuntimePlayerId).toHaveBeenCalledWith('player-abc')
  })

  it('forwards LOCAL_PLAYER_ACTUALIZED events to the session lifecycle coordinator once wired', () => {
    const sessionLifecycleCoordinator = {
      getRuntimeMetricsSessionId: vi.fn(() => null),
      handleConnected: vi.fn(),
      handleDisconnected: vi.fn(),
      handleInitializeRound: vi.fn(),
      handleLocalPlayerActualized: vi.fn(),
      handleLocalPlayerDeath: vi.fn(),
      handlePlayerRespawn: vi.fn(),
      handleRoundEnd: vi.fn(),
      setRuntimeMetricsSession: vi.fn(),
      shouldCaptureRuntimeMetrics: vi.fn(() => false),
    }
    const { coordinator } = makeCoordinator()

    coordinator.setSessionLifecycleCoordinator(sessionLifecycleCoordinator)
    coordinator.wire()

    gameBus.emit('LOCAL_PLAYER_ACTUALIZED', {
      entityId: 'entity-123',
      forced: false,
      latencyMs: 12,
      playerId: 'player-123',
      source: 'test',
      tick: 42,
    })

    expect(sessionLifecycleCoordinator.handleLocalPlayerActualized).toHaveBeenCalledWith({
      entityId: 'entity-123',
      forced: false,
      latencyMs: 12,
      playerId: 'player-123',
      source: 'test',
      tick: 42,
    })
  })
})