/**
 * The client must READ the server's tick rate, not assume 60.
 *
 * WHAT THIS PINS
 * --------------
 * `NetworkManager` used to carry the literal `1 / 60` with the comment
 * "Fixed to 60Hz (16.67ms) to match server kernel tick" — the assumption
 * this task exists to remove. The server's rate now travels in the
 * handshake's `simulation` block, and the client reads it defensively: the
 * block is OPTIONAL, a missing block leaves the client on 60, and a garbage
 * value is ignored rather than believed.
 *
 * "Defensively" is the load-bearing word. The envelope arrives as
 * `JSON.parse` output, so every field is `unknown` — absent, null, a
 * string, a number, an object of the wrong shape. A reader that throws on
 * the wrong shape is a reader that takes the whole handshake down, and a
 * reader that clamps is a reader that invents a number the server never
 * sent.
 */

import { describe, expect, it, vi } from 'vitest'
import { Entity } from '../../client/src/1-kernel/core/Entity'
import {
  DEFAULT_SERVER_TICK_RATE_HZ,
  NetworkManager,
  readSimulationProfile,
} from '../../client/src/3-network/network/NetworkManager'
import type { PlayerNetworkState } from '../../client/src/3-network/network/NetworkRuntimeContracts'

class FakeTransport {
  public sentStates: PlayerNetworkState[] = []
  private stateCallback: ((state: PlayerNetworkState) => void) | null = null

  sendState(state: PlayerNetworkState): void {
    this.sentStates.push(state)
  }

  onStateReceived(callback: (state: PlayerNetworkState) => void): void {
    this.stateCallback = callback
  }

  disconnect(): void {
    this.sentStates = []
    this.stateCallback = null
  }

  triggerState(state: PlayerNetworkState): void {
    this.stateCallback?.(state)
  }
}

function makeManager(localPlayer = true): {
  manager: NetworkManager
  transport: FakeTransport
  entityManager: any
} {
  const transport = new FakeTransport()
  const localEntity = new Entity('local-1', 'player', {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
  })
  localEntity.addComponent({ name: 'localPlayer', data: {} })
  const entityManager = {
    getEntities: vi.fn(() => (localPlayer ? [localEntity] : [])),
    createEntity: vi.fn(),
    destroyEntity: vi.fn(),
  }
  const manager = new NetworkManager(entityManager, transport as any, 'local-1', false)
  return { manager, transport, entityManager }
}

describe('readSimulationProfile — the defensive handshake read', () => {
  it('reads the tick rate out of the simulation block', () => {
    const profile = readSimulationProfile({
      snapshotSchemaVersion: 3,
      simulation: {
        tickRateHz: 20,
        maxPackActors: 512,
        relevanceRadiusM: 64,
        snapshotSchemaVersion: 3,
      },
    })

    expect(profile.tickRateHz).toBe(20)
    expect(profile.maxPackActors).toBe(512)
    expect(profile.relevanceRadiusM).toBe(64)
    expect(profile.snapshotSchemaVersion).toBe(3)
  })

  it('reports nothing at all for a handshake that carries no simulation block', () => {
    // The case that has to compose with the server branch: a server built
    // before the block existed, or a client talking to an older server.
    expect(readSimulationProfile(undefined)).toEqual({})
    expect(readSimulationProfile({})).toEqual({})
    expect(readSimulationProfile({ snapshotSchemaVersion: 3 })).toEqual({})
  })

  it('ignores a simulation block that is not an object', () => {
    expect(readSimulationProfile({ simulation: null })).toEqual({})
    expect(readSimulationProfile({ simulation: 20 })).toEqual({})
    expect(readSimulationProfile({ simulation: 'twenty' })).toEqual({})
    expect(readSimulationProfile({ simulation: [20] })).toEqual({})
  })

  it('rejects a tick rate that is not a usable number', () => {
    // Each of these is a way the wire can carry something that is not a
    // tick rate. None of them may become the client's tick rate.
    const rejected: unknown[] = ['20', null, undefined, {}, [], Number.NaN, 0, -20, 1000]
    for (const value of rejected) {
      const profile = readSimulationProfile({ simulation: { tickRateHz: value } })
      expect(profile.tickRateHz, `tickRateHz=${String(value)}`).toBeUndefined()
    }
  })

  it('accepts the flat alias but prefers the simulation block', () => {
    expect(readSimulationProfile({ tickRateHz: 30 }).tickRateHz).toBe(30)
    expect(
      readSimulationProfile({ tickRateHz: 30, simulation: { tickRateHz: 20 } }).tickRateHz,
    ).toBe(20)
  })
})

describe('NetworkManager — the server tick rate', () => {
  it('starts on the documented default', () => {
    const { manager } = makeManager()
    expect(manager.getServerTickRateHz()).toBe(DEFAULT_SERVER_TICK_RATE_HZ)
    expect(DEFAULT_SERVER_TICK_RATE_HZ).toBe(60)
  })

  it('adopts the tick rate from the handshake', () => {
    const { manager } = makeManager()
    const profile = manager.applyServerHandshake({ simulation: { tickRateHz: 20 } })

    expect(profile.tickRateHz).toBe(20)
    expect(manager.getServerTickRateHz()).toBe(20)
  })

  it('keeps the default when the handshake carries no simulation block, and says so', () => {
    const { manager } = makeManager()
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})

    const profile = manager.applyServerHandshake({ snapshotSchemaVersion: 3 })

    expect(profile.tickRateHz).toBeUndefined()
    expect(manager.getServerTickRateHz()).toBe(DEFAULT_SERVER_TICK_RATE_HZ)
    // A client that quietly assumes 60 against a 20 Hz server is
    // indistinguishable from "the tick rate change did not work".
    expect(info).toHaveBeenCalled()
    info.mockRestore()
  })

  it('ignores an out-of-range tick rate instead of clamping it', () => {
    const { manager } = makeManager()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    manager.setServerTickRateHz(0)
    expect(manager.getServerTickRateHz()).toBe(DEFAULT_SERVER_TICK_RATE_HZ)

    manager.setServerTickRateHz(10_000)
    expect(manager.getServerTickRateHz()).toBe(DEFAULT_SERVER_TICK_RATE_HZ)

    manager.setServerTickRateHz(20)
    expect(manager.getServerTickRateHz()).toBe(20)
    warn.mockRestore()
  })

  it('sends the local state at the SERVER rate, not at 60 Hz', () => {
    const { manager, transport } = makeManager()
    manager.applyServerHandshake({ simulation: { tickRateHz: 20 } })

    // One second of 60 fps frames against a 20 Hz server.
    for (let i = 0; i < 60; i += 1) {
      manager.update(1 / 60)
    }

    // 20, not 60: the old code sent at a hardcoded 60 Hz whatever the server
    // was doing, which is three times the bandwidth for state the server has
    // already superseded.
    expect(transport.sentStates.length).toBe(20)
  })

  it('sends the local state at 60 Hz when the server says nothing', () => {
    const { manager, transport } = makeManager()

    for (let i = 0; i < 60; i += 1) {
      manager.update(1 / 60)
    }

    expect(transport.sentStates.length).toBe(60)
  })
})

describe('NetworkManager — remote player interpolation', () => {
  const SPEED = 6 // m/s along +X

  function stateAt(x: number): PlayerNetworkState {
    return {
      playerId: 'remote-1',
      position: { x, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      timestamp: 0,
    }
  }

  it('does not JUMP when a state arrives: the rendered position is continuous', () => {
    const { manager, transport } = makeManager()
    manager.applyServerHandshake({ simulation: { tickRateHz: 20 } })

    // The server ticks at 20 Hz; the client renders at 60 fps.
    let serverTime = 0
    const frameDt = 1 / 60
    let previous = manager.getRemotePlayerPosition('remote-1')
    let maxJump = 0

    for (let frame = 0; frame < 120; frame += 1) {
      serverTime += frameDt
      if (frame % 3 === 0) {
        transport.triggerState(stateAt(SPEED * serverTime))
      }
      manager.update(frameDt)

      const current = manager.getRemotePlayerPosition('remote-1')
      if (current && previous) {
        // The distance covered between two CONSECUTIVE frames. A jump would
        // show up here as a frame that covers far more than one frame of
        // travel.
        maxJump = Math.max(maxJump, Math.abs(current.x - previous.x))
      }
      previous = current
    }

    // One frame of travel at 6 m/s and 60 fps is 0.1 m. The old code jumped
    // forward by a whole inter-packet distance (0.3 m at 20 Hz) on every
    // arrival, so this bound is what says "the player moves, it does not
    // teleport".
    expect(maxJump).toBeLessThanOrEqual(SPEED * frameDt * 1.5)
  })

  it('interpolates towards the newest state instead of snapping to it', () => {
    const { manager, transport } = makeManager()
    // A 20 Hz server, so the interpolation window is 50 ms and a 60 fps
    // frame covers only a third of it. At 60 Hz the window is one frame and
    // the ramp legitimately completes in that frame.
    manager.applyServerHandshake({ simulation: { tickRateHz: 20 } })

    transport.triggerState(stateAt(0))
    transport.triggerState(stateAt(1))

    // One frame in: the rendered position must be ON THE WAY to 1, not
    // already there.
    manager.update(1 / 60)
    const position = manager.getRemotePlayerPosition('remote-1')
    expect(position).toBeDefined()
    expect(position!.x).toBeGreaterThan(0)
    expect(position!.x).toBeLessThan(1)
  })

  it('reports the rendered position for a player it has never heard of', () => {
    const { manager } = makeManager()
    expect(manager.getRemotePlayerPosition('nobody')).toBeUndefined()
  })
})
