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

import { describe, expect, it, vi } from 'vitest'
import { setupGameModeContext } from '@engine/runtime/bootstrap/gameModeContextSetup'

describe('GameModeContextSetup', () => {
  it('builds a game mode context with score and snapshot helpers', () => {
    const capturedContext: any = {}
    const engineGameModes = {
      setContext: vi.fn((ctx: any) => { capturedContext.ctx = ctx }),
      registerMode: vi.fn(),
    }

    const stateStore = new Map<string, unknown>()
    const stateManager = {
      get: vi.fn((key: string) => stateStore.get(key)),
      set: vi.fn((key: string, value: unknown) => stateStore.set(key, value)),
      update: vi.fn((updates: Record<string, unknown>) => {
        Object.entries(updates).forEach(([k, v]) => stateStore.set(k, v))
      }),
    }

    const worldRuntime = {
      getActiveRuntimePlayerId: vi.fn(() => 'player-1'),
      getLocalFreeplayPlayerId: vi.fn(() => 'player-1'),
      ensurePlayerRuntimeState: vi.fn(),
      syncLocalPlayerToAuthoritativeSpawn: vi.fn(),
      getLocalPlayerBootstrapCoordinator: vi.fn(() => ({ setLocalPlayerDead: vi.fn() })),
    }

    const healthSystem = {
      getHp: vi.fn(() => 80),
    }

    const spawnSystem = {
      findSpawnPosition: vi.fn(() => ({ x: 1, y: 2, z: 3 })),
    }

    const playerModelSystem = {
      handleRespawn: vi.fn(),
    }

    const gameModeManager = {
      getPlayers: vi.fn(() => [{ id: 'player-1', name: 'Test', kills: 0, deaths: 0, health: 80 }]),
      getRound: vi.fn(() => ({ status: 'running', roundNumber: 1, winnerId: null })),
      getLifecycleState: vi.fn(() => 'PLAY_ACTIVE'),
    }

    setupGameModeContext({
      engineGameModes: engineGameModes as any,
      gameModeManager: gameModeManager as any,
      worldRuntime: worldRuntime as any,
      healthSystem: healthSystem as any,
      spawnSystem: spawnSystem as any,
      playerModelSystem: playerModelSystem as any,
      stateManager: stateManager as any,
    })

    expect(engineGameModes.setContext).toHaveBeenCalled()
    // Names, not a count. This asserted `toHaveBeenCalledTimes(6)` while the
    // setup registered seven, so every mode added since the test was written
    // turned a green line red and nobody learned WHICH one changed — the count
    // fails identically whether you gained a mode or lost one. The set of ids
    // says the same thing and localises the difference to a diff.
    const registeredIds = (engineGameModes.registerMode as unknown as ReturnType<typeof vi.fn>)
      .mock.calls.map((call) => (call[0] as { name: string }).name)
    expect(new Set(registeredIds)).toEqual(new Set([
      'freeplay',
      'horde',
      'drift_bomb',
      'deathmatch',
      'aurelia_frontier',
      'sandbox',
      'round',
      'ffa',
    ]))
    expect(capturedContext.ctx).toBeDefined()

    const ctx = capturedContext.ctx
    const players = ctx.getPlayers()
    expect(players[0].id).toBe('player-1')

    ctx.addScore('player-1', 5)
    expect(stateManager.get('game.localScores.player-1')).toBe(5)

    ctx.setScore('player-1', 10)
    expect(stateManager.get('game.localScores.player-1')).toBe(10)

    ctx.broadcastEvent('test', { foo: 'bar' })
    expect(stateManager.get('game.modeRuntime.lastEvent')).toBeDefined()

    ctx.endMatch('player-1', 'win')
    expect(stateManager.get('game.modeRuntime.winnerId')).toBe('player-1')

    const snapshot = ctx.captureSnapshot()
    expect(snapshot.runtimePlayerId).toBe('player-1')

    const fakeCamera = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }
    ;(globalThis as any).window = { location: { search: '' } }
    expect(() => ctx.restoreSnapshot(snapshot)).not.toThrow()
  })
})
