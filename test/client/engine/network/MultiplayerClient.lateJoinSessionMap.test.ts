import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MultiplayerClient } from '../../../../client/src/3-network/network/MultiplayerClient'
import * as EnginePublicApi from '../../../../client/src/1-kernel/core/public-api'
import { SNAPSHOT_SCHEMA_VERSION } from '@shared/contracts'

const mockGameBusEmit = vi.fn()
const mockLogEvent = vi.fn()

class FakeWebSocket {
  static OPEN = 1
  public readyState = FakeWebSocket.OPEN
  public onopen: (() => void) | null = null
  public onmessage: ((event: { data: string }) => void) | null = null
  public onclose: (() => void) | null = null
  public onerror: (() => void) | null = null
  public send = vi.fn()
  public close = vi.fn()
  public url: string

  constructor(url: string) {
    this.url = url
    ;(FakeWebSocket.instances as FakeWebSocket[]).push(this)
  }

  static instances: FakeWebSocket[] = []
}

describe('MultiplayerClient session map resolution', () => {
  let client: any

  beforeEach(() => {
    FakeWebSocket.instances = []
    ;(globalThis as Record<string, unknown>).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn()
    vi.spyOn(EnginePublicApi.gameBus, 'emit').mockImplementation(mockGameBusEmit)
    vi.spyOn(EnginePublicApi, 'logEvent').mockImplementation(mockLogEvent)
    mockGameBusEmit.mockClear()
    mockLogEvent.mockClear()
    client = new MultiplayerClient()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as Record<string, unknown>).WebSocket
    delete (globalThis as Record<string, unknown>).fetch
  })

  const lateGameStart = (map: string) => {
    ;(client as any)._handleMessage(JSON.stringify({
      type: 'GAME_START',
      protocol: { snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION },
      late: true,
      playerId: 'player-late',
      sessionId: 'session-late',
      map,
      mode: 'aurelia_frontier',
    }))
  }

  it('resolves the session map from GAME_START for a late joiner, who has no lobby state', () => {
    // The regression: the local-spawning suppression predicate read only
    // `getLastLobbyState()?.selectedMap`. A late joiner never receives JOIN_ACK
    // or LOBBY_UPDATE, so that was null for exactly the player standing in a
    // server-simulated frontier — his client ran the singleplayer spawner
    // alongside the server's own pack.
    lateGameStart('aurelia_frontier')

    expect(client.getLastLobbyState()).toBeNull()
    expect(client.getSessionMap()).toBe('aurelia_frontier')
    expect(client.isFrontierSessionActive()).toBe(true)
  })

  it('reports no frontier session before any GAME_START', () => {
    client['_connected'] = true

    expect(client.getSessionMap()).toBeNull()
    expect(client.isFrontierSessionActive()).toBe(false)
  })

  it('reports no frontier session while disconnected, even with a game-start map on record', () => {
    lateGameStart('aurelia_frontier')
    expect(client.isFrontierSessionActive()).toBe(true)

    client['_connected'] = false
    expect(client.isFrontierSessionActive()).toBe(false)
  })

  it('keeps the local spawner for a connected non-frontier session', () => {
    // A horde match and a PvP round are both connected and both have no
    // server-side mob population — the local spawner is the right one there.
    ;(client as any)._handleMessage(JSON.stringify({
      type: 'LOBBY_UPDATE',
      lobby: { roomId: 'room-1', selectedMap: 'forest_arena', selectedMode: 'horde', players: [] },
    }))

    expect(client.isFrontierSessionActive()).toBe(false)
  })

  it('clears the game-start map with the rest of the session caches', () => {
    lateGameStart('aurelia_frontier')
    expect(client.getSessionMap()).toBe('aurelia_frontier')

    const ws = new FakeWebSocket('wss://example.com') as any
    client['_connected'] = true
    client['_inGame'] = true
    client['ws'] = ws
    client.disconnect()

    expect(client.getSessionMap()).toBeNull()
    expect(client.isFrontierSessionActive()).toBe(false)
  })
})
