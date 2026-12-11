import { describe, expect, it, vi, afterEach } from 'vitest'

vi.mock('../../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../client/src/4-runtime/runtime/foundation/Engine')>()
  return {
    ...actual,
    setRuntimePlayerId: vi.fn(),
  }
})

import { setRuntimePlayerId } from '../../../../../client/src/4-runtime/runtime/foundation/Engine'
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
      gameHUD: { getPlayerMode: vi.fn(() => 'menu'), showNotification: vi.fn() },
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
      is: vi.fn((state: string): boolean => state === 'boot'),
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
    const engineController = { is: vi.fn((state: string): boolean => state === 'in_game'), transition: vi.fn(() => true), state: 'in_game' }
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

  /**
   * PLAY ONLINE â€” the MMORPG entry. Character screen â†’ the shared frontier,
   * with no lobby and no hosting decision in between.
   *
   * The two halves are the whole design and each has a failure mode worth
   * pinning: joining the wrong room (an arena, a horde lobby â€” anything the
   * first-waiting rule would pick) and never joining at all (hosting a second
   * room because the shared one was not found by map).
   */
  describe('playOnline', () => {
    const playOnlineClient = () => ({
      connected: false,
      inGame: false,
      playerId: null,
      on: vi.fn(),
      off: vi.fn(),
      setPendingJoinAppearance: vi.fn(),
      setPendingJoinArchetypeId: vi.fn(),
      // `stageOwnedCharacter` reaches for this on every join path. A stub
      // without it failed with an unhandled rejection INSIDE the playOnline
      // coroutine, which reads as "joinRoom was never called" rather than as
      // the missing method it is.
      setPendingCharacterId: vi.fn(),
      fetchServers: vi.fn(async () => [] as Array<Record<string, unknown>>),
      joinRoom: vi.fn(),
      hostRoom: vi.fn(),
      setReady: vi.fn(),
      sendAppearance: vi.fn(),
    })

    const makePlayOnlineCoordinator = (mpClient: Record<string, unknown>) =>
      makeCoordinator({
        mpClient,
        playerModelSystem: {
          syncFromPayload: vi.fn(),
          getLocalAppearance: vi.fn(() => ({ modelVariant: 'default', bodyColor: 0 })),
          clearAll: vi.fn(),
          setLocalPlayerId: vi.fn(),
        },
        worldRuntime: {
          getLocalPlayerBootstrapCoordinator: vi.fn(() => ({
            isAwaitingAuthoritativeSpawn: vi.fn(() => false),
            isLocalPlayerDead: vi.fn(() => false),
          })),
          hardResetRuntimeState: vi.fn(),
        },
      })

    /** `wire()` refuses to run without a lifecycle coordinator attached. */
    const attachLifecycle = (coordinator: MultiplayerRuntimeCoordinator) =>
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

    it('joins the existing shared frontier room by map, not the first room', async () => {
      const mpClient = playOnlineClient()
      mpClient.fetchServers = vi.fn(async () => [
        { id: 'lobby_4', name: 'Somebodys Arena', map: 'forest_arena', status: 'waiting', players: 1 },
        { id: 'lobby_9', name: 'Aurelia Frontier', map: 'aurelia_frontier', status: 'in_game', players: 3 },
      ])
      const coordinator = makePlayOnlineCoordinator(mpClient)

      coordinator.playOnline({ playerName: 'Kestrel' })
      await vi.waitFor(() => expect(mpClient.joinRoom).toHaveBeenCalled(), { timeout: 10_000 })

      // The frontier room, late-join allowed â€” the shared world is usually
      // already running, and that is the point of it being shared.
      expect(mpClient.joinRoom).toHaveBeenCalledWith(expect.any(String), 'Kestrel', 'lobby_9', true)
      expect(mpClient.hostRoom).not.toHaveBeenCalled()
    })

    it('hosts the shared world when nobody has yet, so the next player joins it', async () => {
      const mpClient = playOnlineClient()
      mpClient.fetchServers = vi.fn(async () => [
        { id: 'lobby_4', name: 'Somebodys Arena', map: 'forest_arena', status: 'waiting', players: 1 },
      ])
      const coordinator = makePlayOnlineCoordinator(mpClient)

      coordinator.playOnline({ playerName: 'Kestrel' })
      await vi.waitFor(() => expect(mpClient.hostRoom).toHaveBeenCalled(), { timeout: 10_000 })

      const payload = mpClient.hostRoom.mock.calls[0]?.[2] as Record<string, unknown>
      expect(payload.name).toBe('Aurelia Frontier')
      expect(payload.map).toBe('aurelia_frontier')
      // A world, not a match â€” a round would end and destroy the shared room.
      expect(payload.persistent).toBe(true)
      expect(mpClient.joinRoom).not.toHaveBeenCalled()
    })

    it('coalesces a concurrent second playOnline onto the in-flight attempt instead of disconnecting the first socket', async () => {
      const mpClient = playOnlineClient()
      const coordinator = makePlayOnlineCoordinator(mpClient)

      const first = coordinator.playOnline({ playerName: 'Kestrel' })
      const second = coordinator.playOnline({ playerName: 'Kestrel' })

      // The menu handler and the hub launch's connectToPersistentHub can race
      // for the same launch. Without single-flight, the second attempt's
      // prepareMultiplayerLobby disconnects the socket the first just joined
      // on (JOIN_ACK → close 1005).
      expect(second).toBe(first)
      await vi.waitFor(() => expect(mpClient.hostRoom).toHaveBeenCalled(), { timeout: 10_000 })
      expect(mpClient.hostRoom).toHaveBeenCalledTimes(1)
      expect(mpClient.joinRoom).not.toHaveBeenCalled()
    })

    it('readies up for the player when the shared world had to be hosted', async () => {
      const mpClient = playOnlineClient()
      const coordinator = makePlayOnlineCoordinator(mpClient)
      attachLifecycle(coordinator)
      coordinator.wire()

      coordinator.playOnline({ playerName: 'Kestrel' })
      await vi.waitFor(() => expect(mpClient.hostRoom).toHaveBeenCalled(), { timeout: 10_000 })

      const connectedHandler = (mpClient.on as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[0] === 'connected')?.[1]
      expect(connectedHandler).toBeTypeOf('function')
      connectedHandler({ playerId: 'player-abc', roomId: 'lobby_9', hosted: true })

      // A flow that ends at a character screen must not also require a press
      // in a lobby the player is never shown.
      expect(mpClient.setReady).toHaveBeenCalledWith(true)
    })

    it('does not latch the auto-ready across a later ordinary join', async () => {
      const mpClient = playOnlineClient()
      const coordinator = makePlayOnlineCoordinator(mpClient)
      attachLifecycle(coordinator)
      coordinator.wire()

      coordinator.playOnline({ playerName: 'Kestrel' })
      await vi.waitFor(() => expect(mpClient.hostRoom).toHaveBeenCalled(), { timeout: 10_000 })

      // The attempt fails before JOIN_ACK â€” the latch must clear, or the next
      // join (an ordinary one through the server browser) is readied up
      // without the player asking.
      const disconnectedHandler = (mpClient.on as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[0] === 'disconnected')?.[1]
      disconnectedHandler({ reason: 'connection_lost' })

      const connectedHandler = (mpClient.on as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[0] === 'connected')?.[1]
      connectedHandler({ playerId: 'player-abc', roomId: 'lobby_4', hosted: false })

      expect(mpClient.setReady).not.toHaveBeenCalled()
    })
  })

  /**
   * `prepareMultiplayerLobby` is the pre-handshake reset. The world it clears
   * belongs to the MENU, where no level is mounted yet. A launch that connects
   * after its build owns a live world and must say so — otherwise the reset
   * detaches the level group and the player spawns into the sky.
   *
   * Both cases are pinned: a suite that only proved the skip would pass if the
   * reset disappeared from every path, including the menu ones that need it.
   */
  describe('prepareMultiplayerLobby', () => {
    const makeLobbyCoordinator = () => {
      const worldRuntime = {
        getLocalPlayerBootstrapCoordinator: vi.fn(() => ({
          isAwaitingAuthoritativeSpawn: vi.fn(() => false),
          isLocalPlayerDead: vi.fn(() => false),
        })),
        hardResetRuntimeState: vi.fn(),
      }
      const playerModelSystem = {
        clearAll: vi.fn(),
        syncFromPayload: vi.fn(),
        getLocalAppearance: vi.fn(() => ({ modelVariant: 'default', bodyColor: 0 })),
      }
      const mpClient = { connected: true, inGame: false, playerId: null, disconnect: vi.fn(), on: vi.fn(), off: vi.fn() }
      return { coordinator: makeCoordinator({ worldRuntime, playerModelSystem, mpClient }), worldRuntime, playerModelSystem, mpClient }
    }

    it('resets the runtime for a host started from the menu', () => {
      const { coordinator, worldRuntime } = makeLobbyCoordinator()

      coordinator.prepareMultiplayerLobby('host_lobby')

      expect(worldRuntime.hardResetRuntimeState).toHaveBeenCalledWith('multiplayer_lobby:host_lobby', { allowInGame: true, preserveWorld: false })
    })

    it('preserves the world but still resets the player when told it is live', () => {
      const { coordinator, worldRuntime, playerModelSystem, mpClient } = makeLobbyCoordinator()

      coordinator.prepareMultiplayerLobby('play_online', { preserveActiveWorld: true })

      // The reset still runs — a launch that owns a fresh world needs a clean
      // player to spawn into it — but the world-teardown steps are gated off
      // via `preserveWorld`, so the level the caller just mounted survives.
      expect(worldRuntime.hardResetRuntimeState).toHaveBeenCalledWith('multiplayer_lobby:play_online', { allowInGame: true, preserveWorld: true })
      expect(playerModelSystem.clearAll).toHaveBeenCalled()
      expect(mpClient.disconnect).toHaveBeenCalled()
    })

    it('threads preserveActiveWorld through playOnline', async () => {
      const mpClient = {
        connected: false,
        inGame: false,
        playerId: null,
        on: vi.fn(),
        off: vi.fn(),
        setPendingJoinAppearance: vi.fn(),
        setPendingJoinArchetypeId: vi.fn(),
        setPendingCharacterId: vi.fn(),
        fetchServers: vi.fn(async () => [] as Array<Record<string, unknown>>),
        joinRoom: vi.fn(),
        hostRoom: vi.fn(),
        setReady: vi.fn(),
        sendAppearance: vi.fn(),
      }
      const { coordinator, worldRuntime } = makeLobbyCoordinator()
      ;(coordinator as any).mpClient = mpClient

      coordinator.playOnline({ playerName: 'Kestrel', preserveActiveWorld: true })
      await vi.waitFor(() => expect(mpClient.hostRoom).toHaveBeenCalled(), { timeout: 10_000 })

      expect(worldRuntime.hardResetRuntimeState).toHaveBeenCalledWith('multiplayer_lobby:play_online', { allowInGame: true, preserveWorld: true })
    })
  })
})
