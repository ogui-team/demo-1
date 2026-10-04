import { describe, expect, it, vi, afterEach } from 'vitest'

vi.mock('../../../../../client/src/0-foundation/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../client/src/0-foundation/foundation/Engine')>()
  return {
    ...actual,
    setRuntimePlayerId: vi.fn(),
  }
})

import { setRuntimePlayerId } from '../../../../../client/src/0-foundation/foundation/Engine'
import { MultiplayerRuntimeCoordinator } from '../../../../../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator'

afterEach(() => {
  vi.clearAllMocks()
})

describe('MultiplayerRuntimeCoordinator', () => {
  const makeCoordinator = (overrides: Record<string, unknown> = {}) => {
    const baseConfig = {
      engineController: { is: vi.fn(() => false), transition: vi.fn(() => true), state: 'boot' },
      mpClient: { connected: false, inGame: false, playerId: null, on: vi.fn(), off: vi.fn() },
      // `wire()` calls `setReplicatedStateFactory` (MultiplayerRuntimeCoordinator.ts:703)
      // on its way through, and the stub offered only `clearLiveLocalInput`, so the
      // case failed with `setReplicatedStateFactory is not a function` before ever
      // reaching an assertion.
      networkSyncSystem: { clearLiveLocalInput: vi.fn(), setReplicatedStateFactory: vi.fn() },
      playerModelSystem: { syncFromPayload: vi.fn(), getLocalAppearance: vi.fn(() => ({ modelVariant: 'default', bodyColor: 0 })) },
      weaponSystem: {},
      healthSystem: {},
      gameModeManager: { on: vi.fn(), off: vi.fn() },
      gameHUD: { getPlayerMode: vi.fn(() => 'menu') },
      worldRuntime: { getLocalPlayerBootstrapCoordinator: vi.fn(() => ({ isAwaitingAuthoritativeSpawn: vi.fn(() => false), isLocalPlayerDead: vi.fn(() => false) })) },
      runtimeDiagnosticsCoordinator: {},
      liveCullingSystem: { getDiagnostics: vi.fn(() => ({ active: true })) },
      hitFeedback: { showHitMarker: vi.fn(), showDamageTaken: vi.fn(), showKillConfirm: vi.fn(), showDeathScreen: vi.fn() },
      overlayRuntime: { setInGameMode: vi.fn(), attachInGameModePanelClient: vi.fn(), showServerBrowser: vi.fn(), reopenServerBrowserToList: vi.fn(), prewarmPersistedServerBrowser: vi.fn(), buildRuntimeIssueSnapshot: vi.fn(() => ({ ok: true })) },
    }

    return new MultiplayerRuntimeCoordinator({ ...baseConfig, ...overrides } as any)
  }

  it('transitions engine states using the engine controller', () => {
    const engineController = {
      is: vi.fn((state: string) => state === 'boot'),
      transition: vi.fn((next: string) => next === 'menu' || next === 'lobby'),
      state: 'boot',
    }
    const coordinator = makeCoordinator({ engineController })

    expect(coordinator.transitionEngineState('menu', 'test')).toBe(true)
    expect(engineController.transition).toHaveBeenCalledWith('menu')

    engineController.is = vi.fn((state: string) => state === 'menu')
    expect(coordinator.transitionEngineState('lobby', 'test')).toBe(true)
    expect(engineController.transition).toHaveBeenCalledWith('lobby')
  })

  it('returns false when engine state transition prereqs fail', () => {
    const engineController = {
      is: vi.fn((state: string) => state === 'boot'),
      transition: vi.fn(() => false),
      state: 'boot',
    }
    const coordinator = makeCoordinator({ engineController })

    expect(coordinator.transitionEngineState('lobby', 'test')).toBe(false)
    expect(engineController.transition).toHaveBeenCalledWith('menu')
  })

  it('tracks gameplay session activity from controller state', () => {
    const gameHUD = { getPlayerMode: vi.fn(() => 'play') }
    const engineController = { is: vi.fn((state: string) => state === 'in_game'), transition: vi.fn(() => true), state: 'in_game' }
    const mpClient = { connected: false, inGame: false, playerId: null }
    const coordinator = makeCoordinator({ gameHUD, engineController, mpClient })

    expect(coordinator.isGameplaySessionActive()).toBe(true)

    engineController.is = vi.fn(() => false)
    expect(coordinator.isGameplaySessionActive()).toBe(false)
  })

  it('sets the runtime player id early when multiplayer connected arrives', () => {
    const playerModelSystem = { setLocalPlayerId: vi.fn(), getLocalAppearance: vi.fn(() => ({ modelVariant: 'default', bodyColor: 0 })) }
    const mpClient = {
      connected: false,
      inGame: false,
      playerId: 'player-abc',
      on: vi.fn(),
      off: vi.fn(),
      sendAppearance: vi.fn(),
    }
    const coordinator = makeCoordinator({ playerModelSystem, mpClient })

    coordinator.setSessionLifecycleCoordinator({
      handleLocalPlayerActualized: vi.fn(),
      handleConnected: vi.fn(),
      handleDisconnected: vi.fn(),
      handleLocalPlayerDeath: vi.fn(),
      handlePlayerRespawn: vi.fn(),
      handleRoundEnd: vi.fn(),
      handleInitializeRound: vi.fn(),
      setRuntimeMetricsSession: vi.fn(),
      getRuntimeMetricsSessionId: vi.fn(() => null),
      shouldCaptureRuntimeMetrics: vi.fn(() => false),
    })

    coordinator.wire()

    const connectedHandler = (mpClient.on as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[0] === 'connected')?.[1]
    expect(connectedHandler).toBeTypeOf('function')

    connectedHandler({ playerId: 'player-abc', roomId: 'room-123', hosted: false })

    expect(playerModelSystem.setLocalPlayerId).toHaveBeenCalledWith('player-abc')
    expect(setRuntimePlayerId).toHaveBeenCalledWith('player-abc')
  })
})
