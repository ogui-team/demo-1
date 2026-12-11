// @vitest-environment happy-dom
//
// THE READY ACTION NAME IS THE WIRE CONTRACT THAT STARTS THE MATCH.
//
// `setReady` is the only thing that readies a player up. The server admits a
// lobby action only if its name is in the `lobbyActions` set in
// `server/src/index.ts`, and `LobbyManager.handleLobbyAction` flips
// `actor.ready` and runs `_checkAllReady` only for the name `'LOBBY_READY'`.
//
// A WIP pass changed this to a bare `'READY'`. That name is in neither place,
// so the action fell through to `sessions.get(sessionId)?.handleAction(...)`
// and — while the room is still `'waiting'` and no session exists — was dropped
// in silence. The player never became ready, the countdown never started, no
// `GAME_START` was sent, and the client's sync gate stayed `'locked'` for the
// whole session: input blocked, player unable to move.
//
// This test fails if the action name is ever changed away from `'LOBBY_READY'`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MultiplayerClient } from '../../../../client/src/3-network/network/MultiplayerClient'
import * as EnginePublicApi from '../../../../client/src/1-kernel/core/public-api'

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
  }
}

describe('MultiplayerClient.setReady wire action', () => {
  let client: any

  beforeEach(() => {
    ;(globalThis as Record<string, unknown>).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      headers: { get: () => 'application/json' },
    }) as any
    vi.spyOn(EnginePublicApi.gameBus, 'emit').mockImplementation(() => {})
    vi.spyOn(EnginePublicApi, 'logEvent').mockImplementation(() => {})
    client = new MultiplayerClient()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as Record<string, unknown>).WebSocket
    delete (globalThis as Record<string, unknown>).fetch
  })

  function readyClient(): FakeWebSocket {
    const ws = new FakeWebSocket('wss://example.com') as any
    client['ws'] = ws
    client['_connected'] = true
    return ws
  }

  it('sends the ready action under the name the server switches on (LOBBY_READY)', () => {
    const ws = readyClient()

    client.setReady(true)

    expect(ws.send).toHaveBeenCalledTimes(1)
    const frame = JSON.parse(ws.send.mock.calls[0][0])
    expect(frame.type).toBe('ACTION')
    expect(frame.action).toBe('LOBBY_READY')
    expect(frame.data).toEqual({ ready: true })
  })

  it('never sends a bare READY action (the dropped name)', () => {
    const ws = readyClient()

    client.setReady(false)

    const frame = JSON.parse(ws.send.mock.calls[0][0])
    expect(frame.action).not.toBe('READY')
    expect(frame.data).toEqual({ ready: false })
  })
})