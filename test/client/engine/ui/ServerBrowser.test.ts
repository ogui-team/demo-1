import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { ServerBrowser } from '../../../../client/src/4-runtime/ui/ServerBrowser'
import type { ServerInfo, LobbyState } from '../../../../client/src/3-network/network/MultiplayerClient'
import { NetworkConnectionResolver } from '../../../../client/src/3-network/network/NetworkConnectionResolver'

describe('ServerBrowser', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    window.localStorage.clear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    // `vi.runAllTimers()` cannot be used for teardown here. `ServerBrowser`
    // owns a 5s refresh poll (`_startAutoRefresh`), so a live interval makes
    // `runAllTimers` spin until Vitest aborts at 10000 timers. That abort is
    // reported against this line, which buries whatever assertion actually
    // failed: an early `expect` throw skips the test's own `destroy()`, the
    // interval survives, and teardown masks the real error.
    //
    // No test depends on timers being flushed — `reopenToServerList` is called
    // with `refresh = false`, and the fake client resolves via microtasks.
    // Clearing discards pending timers without executing an unbounded chain.
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  class FakeServerBrowserClient {
    playerId = 'player1'
    private listeners = new Map<string, Set<Function>>()
    lastLobbyState: LobbyState | null = null
    lastJoin?: { wsUrl: string; playerName: string; roomId?: string; allowLateJoin?: boolean }
    lastHost?: { wsUrl: string; playerName: string; config: unknown }
    lastReady?: boolean
    lastAction?: { action: string; data: unknown }
    disconnected = false

    on(event: string, callback: Function): void {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set())
      this.listeners.get(event)?.add(callback)
    }

    // Required by `ServerBrowser.destroy()`. The real client has it; without it
    // the test double would make teardown throw and hide the assertion result.
    off(event: string, callback: Function): void {
      this.listeners.get(event)?.delete(callback)
    }

    emit(event: string, data: unknown): void {
      this.listeners.get(event)?.forEach((callback) => callback(data))
    }

    getLastLobbyState(): LobbyState | null {
      return this.lastLobbyState
    }

    async fetchServers(): Promise<ServerInfo[]> {
      return [
        {
          id: 'server1',
          name: 'Test Server',
          map: 'forest_arena',
          mode: 'ffa',
          players: 1,
          maxPlayers: 8,
          status: 'waiting',
          killLimit: 10,
          roundDurationSec: 180,
          ping: 45,
        },
      ]
    }

    joinRoom(wsUrl: string, playerName: string, roomId?: string, allowLateJoin?: boolean): void {
      this.lastJoin = { wsUrl, playerName, roomId, allowLateJoin }
    }

    hostRoom(wsUrl: string, playerName: string, config: unknown): void {
      this.lastHost = { wsUrl, playerName, config }
    }

    setReady(ready: boolean): void {
      this.lastReady = ready
    }

    sendLobbyAction(action: string, data: unknown): void {
      this.lastAction = { action, data }
    }

    disconnect(): void {
      this.disconnected = true
    }
  }

  it('renders server list and handles refresh without network fetch', async () => {
    const fakeClient = new FakeServerBrowserClient()
    const browser = new ServerBrowser(
      {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
      },
      fakeClient as any,
    )

    await browser.reopenToServerList('Disconnected', false)
    // Mixed case, matching Scoreboard and TopActionBar. `text-transform:
    // uppercase` on the header is CSS and never reaches `textContent`.
    expect(document.body.textContent).toContain('Server browser')
    expect(document.body.textContent).toContain('Disconnected')

    ;(browser as any).servers = await fakeClient.fetchServers()
    ;(browser as any)._renderServerList()

    expect(document.body.textContent).toContain('Test Server')
    expect(document.body.textContent).toContain('JOIN')

    ;(browser as any)._handleAction('join')
    expect(fakeClient.lastJoin?.wsUrl).toBe(new NetworkConnectionResolver().resolveWebSocketUrl())
    expect(fakeClient.lastJoin?.roomId).toBe('server1')

    browser.destroy()
    expect(document.body.contains((browser as any).root)).toBe(false)
  })

  it('updates lobby view when the client emits connected and lobby_update events', () => {
    const fakeClient = new FakeServerBrowserClient()
    const browser = new ServerBrowser(
      {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
      },
      fakeClient as any,
    )

    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: false })
    expect(document.body.textContent).toContain('Connected to room1 as player1')
    expect(document.body.textContent).toContain('LOBBY')

    fakeClient.emit('lobby_update', {
      players: [{ id: 'player1', name: 'Alice', ping: 22, ready: true, isHost: true }],
      selectedMap: 'forest_arena',
      selectedMode: 'ffa',
      status: 'waiting',
      countdown: 0,
      maxPlayers: 1,
    } as LobbyState)

    expect(document.body.textContent).toContain('READY')
    browser.destroy()
  })

  it('filters synthetic auto entries before join selection', async () => {
    const fakeClient = new FakeServerBrowserClient()
    fakeClient.fetchServers = vi.fn(async () => ([
      {
        id: 'auto',
        name: 'Default Server',
        map: 'map_default',
        mode: 'ffa',
        players: 0,
        maxPlayers: 8,
        status: 'waiting',
        killLimit: 10,
        roundDurationSec: 180,
        ping: 0,
      },
      {
        id: 'server2',
        name: 'Hosted Match',
        map: 'forest_arena',
        mode: 'ffa',
        players: 1,
        maxPlayers: 8,
        status: 'waiting',
        killLimit: 10,
        roundDurationSec: 180,
        ping: 42,
      },
    ]))

    const browser = new ServerBrowser(
      {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
      },
      fakeClient as any,
    )

    await browser.refreshServers()
    ;(browser as any)._handleAction('join')

    expect(fakeClient.lastJoin?.roomId).toBe('server2')
    browser.destroy()
  })

  it('requires explicit join-in-progress action for in-game rooms', async () => {
    const fakeClient = new FakeServerBrowserClient()
    fakeClient.fetchServers = vi.fn(async () => ([
      {
        id: 'live-room',
        name: 'Live Match',
        map: 'forest_arena',
        mode: 'ffa',
        players: 2,
        maxPlayers: 8,
        status: 'in_game',
        killLimit: 10,
        roundDurationSec: 180,
        ping: 31,
      },
      {
        id: 'waiting-room',
        name: 'Waiting Match',
        map: 'forest_arena',
        mode: 'ffa',
        players: 1,
        maxPlayers: 8,
        status: 'waiting',
        killLimit: 10,
        roundDurationSec: 180,
        ping: 22,
      },
    ]))

    const browser = new ServerBrowser(
      {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
      },
      fakeClient as any,
    )

    await browser.refreshServers()
    expect((browser as any).servers.map((server: ServerInfo) => server.id)).toEqual(['live-room', 'waiting-room'])

    ;(browser as any)._handleAction('join')
    expect(fakeClient.lastJoin).toBeUndefined()

    ;(browser as any)._handleAction('join_in_progress')
    expect(fakeClient.lastJoin?.roomId).toBe('live-room')
    expect(fakeClient.lastJoin?.allowLateJoin).toBe(true)
    browser.destroy()
  })
})
