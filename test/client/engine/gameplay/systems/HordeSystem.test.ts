import { beforeEach, describe, expect, it, vi } from 'vitest'

const { gameBus, state, timeState } = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: any) => void>>()
  const state = new Map<string, unknown>()
  const gameBus = {
    emit: vi.fn((event: string, payload: any) => {
      for (const listener of listeners.get(event) ?? []) {
        listener(payload)
      }
    }),
    on: vi.fn((event: string, listener: (payload: any) => void) => {
      const registrations = listeners.get(event) ?? new Set<(payload: any) => void>()
      registrations.add(listener)
      listeners.set(event, registrations)
      return () => {
        registrations.delete(listener)
        if (registrations.size === 0) {
          listeners.delete(event)
        }
      }
    }),
    reset: () => {
      listeners.clear()
      gameBus.emit.mockClear()
      gameBus.on.mockClear()
    },
  }

  return {
    gameBus,
    state,
    timeState: { now: 0 },
  }
})

vi.mock('@engine/1-kernel/core/public-api', () => ({
  gameBus,
}))

vi.mock('../../../../../client/src/0-foundation/foundation/Engine', () => ({
  getRuntimePlayerId: vi.fn(() => 'local_player'),
  getStateManagerInstance: vi.fn(() => ({
    getRaw: (path: string) => state.get(path),
    set: vi.fn(),
  })),
  time: {
    now: vi.fn(() => timeState.now),
  },
}))

import { HordeSystem } from '../../../../../client/src/2-systems/gameplay/systems/HordeSystem'

describe('HordeSystem', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gameBus.reset()
    state.clear()
    timeState.now = 0
    state.set('gameplay.active', true)
    state.set('game.mode', 'horde')
  })

  it('does not fast-forward wave numbers when a wave fails to spawn enemies', () => {
    const spawnSystem = {
      spawnEnemy: vi.fn(() => null),
    }
    const horde = new HordeSystem({ spawnSystem: spawnSystem as any })

    horde.update(0.016)
    gameBus.emit('hordeStartRequested', {})
    for (let i = 0; i < 50; i += 1) {
      timeState.now += 0.25
      horde.update(0.25)
    }

    const encounter = horde.getEncounterState()
    expect(spawnSystem.spawnEnemy).toHaveBeenCalled()
    expect(encounter.wave).toBe(0)
    expect(encounter.nextWaveTimer).toBeGreaterThan(0)
    expect(encounter.active).toBe(true)
    expect(encounter.started).toBe(true)

    horde.dispose()
  })

  it('starts wave one when enemies spawn successfully', () => {
    let nextHandle = 100
    const spawnSystem = {
      spawnEnemy: vi.fn(() => {
        nextHandle += 1
        return nextHandle
      }),
    }
    const horde = new HordeSystem({ spawnSystem: spawnSystem as any })

    horde.update(0.016)
    gameBus.emit('hordeStartRequested', {})

    const encounter = horde.getEncounterState()
    expect(encounter.wave).toBe(1)
    expect(encounter.enemiesRemaining).toBeGreaterThan(0)
    expect(encounter.status).toBe('active')

    horde.dispose()
  })
})