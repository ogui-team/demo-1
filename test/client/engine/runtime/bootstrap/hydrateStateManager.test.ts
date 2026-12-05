import { describe, expect, it, vi } from 'vitest'
import { hydrateStateManager, setRuntimePlayerIdInState } from '../../../../../client/src/4-runtime/runtime/bootstrap/hydrateStateManager'
import type { StateManager } from '../../../../../client/src/4-runtime/runtime/foundation/state/StateManager'

/**
 * The stubs below carry only the three members these two functions read. The
 * production type is a full class, so the narrow stub crosses the boundary
 * through `unknown` rather than the test re-implementing the class.
 */
const asStateManager = (stub: unknown): StateManager => stub as StateManager

describe('hydrateStateManager', () => {
  it('hydrates default state keys in the state manager', () => {
    const stateManager = {
      values: new Map<string, unknown>(),
      set: vi.fn(function (this: any, key: string, value: unknown) {
        this.values.set(key, value)
      }),
      getRaw: vi.fn(() => null),
    }

    hydrateStateManager(asStateManager(stateManager))

    expect(stateManager.set).toHaveBeenCalledWith('players.local.health', 100)
    expect(stateManager.set).toHaveBeenCalledWith('ui.inventory.open', false)
    expect(stateManager.set).toHaveBeenCalledWith('physics.gravity', -9.81)
    expect(stateManager.values.get('multiplayer.isConnected')).toBe(false)

    // `game.mode` and `hud.visible` are NOT hydrated here, and their absence is
    // the contract rather than an omission. They are runtime authority state:
    // `EngineController` owns them, and writing defaults during bootstrap would
    // put a second, never-updated copy of the same two facts into the store.
    // This used to assert `game.mode === 'freeplay'` and `hud.visible === true`,
    // which is what a pre-EngineController version of this file did.
    expect(stateManager.set).not.toHaveBeenCalledWith('game.mode', expect.anything())
    expect(stateManager.set).not.toHaveBeenCalledWith('hud.visible', expect.anything())
  })

  it('updates runtime player id and local player id when setRuntimePlayerIdInState is called', () => {
    const stateManager = {
      values: new Map<string, unknown>([['multiplayer.playerId', null]]),
      set: vi.fn(function (this: any, key: string, value: unknown) {
        this.values.set(key, value)
      }),
      getRaw: vi.fn(function (this: any, key: string) {
        return this.values.get(key)
      }),
    }

    setRuntimePlayerIdInState(asStateManager(stateManager), 'player1')
    expect(stateManager.set).toHaveBeenCalledWith('multiplayer.playerId', 'player1')
    expect(stateManager.set).toHaveBeenCalledWith('players.local.id', 'player1')

    stateManager.values.set('multiplayer.playerId', 'player1')
    stateManager.set.mockClear()
    setRuntimePlayerIdInState(asStateManager(stateManager), 'player1')
    expect(stateManager.set).not.toHaveBeenCalled()

    setRuntimePlayerIdInState(asStateManager(stateManager), null)
    expect(stateManager.set).toHaveBeenCalledWith('multiplayer.playerId', null)
    expect(stateManager.set).toHaveBeenCalledWith('players.local.id', null)
  })
})
