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

import { LifecycleOrchestrator } from '../../client/src/4-runtime/debug/LifecycleOrchestrator'
import { Logger } from '../../client/src/4-runtime/debug/Logger'
import { gameBus } from '../../client/src/1-kernel/core/EventBus'

describe('LifecycleOrchestrator', () => {
  let config: any
  let orchestrator: LifecycleOrchestrator
  let warnSpy: ReturnType<typeof vi.spyOn>
  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    gameBus.clear()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    config = {
      getLocalPlayerId: () => 'player-1',
      getLocalPlayerEntity: () => null,
      hasFullNetworkSync: () => false,
      isStateHydrated: () => true,
    }

    orchestrator = new LifecycleOrchestrator(config)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    gameBus.clear()
  })

  it('starts in BOOT and transitions to NETWORK_SYNC', () => {
    expect(orchestrator.getPhase()).toBe('BOOT')
    expect(orchestrator.tryTransitionTo('NETWORK_SYNC')).toBe(true)
    expect(orchestrator.getPhase()).toBe('NETWORK_SYNC')
  })

  it('blocks SPAWN_READY when state hydration is incomplete', () => {
    config.isStateHydrated = () => false
    Logger.verbose = true
    orchestrator = new LifecycleOrchestrator(config)

    expect(orchestrator.tryTransitionTo('SPAWN_READY')).toBe(false)
    expect(warnSpy).toHaveBeenCalled()
  })

  it('transitions to SPAWN_READY when FULL_SYNC_DATA arrives and sync is confirmed', () => {
    config.hasFullNetworkSync = () => true
    gameBus.emit('FULL_SYNC_DATA', { playerId: 'player-1', tick: 1, entityCount: 0, timestamp: 0 })

    expect(orchestrator.getPhase()).toBe('SPAWN_READY')
  })

  it('moves to PLAY_ACTIVE after snapshot verify and buffer hydration', () => {
    const entity = { id: 'entity-1' }
    config.getLocalPlayerEntity = () => entity
    config.hasFullNetworkSync = () => true
    config.isStateHydrated = () => true
    orchestrator = new LifecycleOrchestrator(config)

    const lifecycleChanged = vi.fn()
    gameBus.on('LIFECYCLE_CHANGED', lifecycleChanged)

    gameBus.emit('SYNC_VERIFIED', {
      playerId: 'player-1',
      tick: 123,
      networkEntityId: 'entity-1',
      timestamp: 0,
      reason: 'test',
    })

    expect(orchestrator.getPhase()).toBe('BOOT')
    expect(lifecycleChanged).not.toHaveBeenCalled()

    gameBus.emit('FORCE_BUFFER_HYDRATION', {
      playerId: 'player-1',
      tick: 123,
      networkEntityId: 'entity-1',
      timestamp: 0,
      reason: 'test',
    })

    expect(orchestrator.getPhase()).toBe('PLAY_ACTIVE')
    expect(lifecycleChanged).toHaveBeenCalled()
  })

  it('falls back to PLAY_ACTIVE when LOCAL_PLAYER_ACTUALIZED is received for the local player', () => {
    config.getLocalPlayerEntity = () => ({ id: 'entity-2' })
    config.hasFullNetworkSync = () => true
    config.isStateHydrated = () => true
    orchestrator = new LifecycleOrchestrator(config)

    gameBus.emit('LOCAL_PLAYER_ACTUALIZED', {
      playerId: 'player-1',
      entityId: 'entity-2',
      tick: null,
      forced: false,
      latencyMs: null,
      source: 'auth',
    })

    expect(orchestrator.getPhase()).toBe('PLAY_ACTIVE')
  })

  it('returns debug dump state and resets cleanly', () => {
    config.hasFullNetworkSync = () => true
    gameBus.emit('FULL_SYNC_DATA', { playerId: 'player-1', tick: 1, entityCount: 0, timestamp: 0 })

    const dump = orchestrator.debugDump()
    expect(dump.currentPhase).toBe('SPAWN_READY')
    expect(dump.playerId).toBe('player-1')
    expect(dump.checkpointCount).toBeGreaterThanOrEqual(1)

    orchestrator.reset()
    expect(orchestrator.getPhase()).toBe('BOOT')
    expect(orchestrator.getCheckpoints()).toHaveLength(0)
  })
})
