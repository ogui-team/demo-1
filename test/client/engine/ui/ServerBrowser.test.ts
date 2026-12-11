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

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { ServerBrowser } from '../../../../client/src/4-runtime/ui/ServerBrowser'
import type { ServerInfo, LobbyState } from '../../../../client/src/3-network/network/MultiplayerClient'
import { NetworkConnectionResolver } from '../../../../client/src/3-network/network/NetworkConnectionResolver'
import { createDefaultCharacterProfile } from '../../../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts'
import {
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  getTropicalHorrorArchetype,
} from '../../../../client/src/2-systems/ArchetypeDefinitions'
import { saveFrontierCharacterProfile } from '../../../../client/src/4-runtime/ui/AureliaAttributeAllocator'

// The altar default's label is a contract value, not a literal: the class
// roster was renamed once already, and a test that pins the old spelling
// fails for a rename instead of for the behaviour it guards.
const defaultAltarClassLabel = getTropicalHorrorArchetype(DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID)
  .stats.classLabel.toUpperCase()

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

  it('ignores a deliberate disconnected_by_client relaunch but reopens the list on a real disconnect', async () => {
    // Regression: `prepareMultiplayerLobby` disconnects the previous socket
    // on purpose before every host/join relaunch, and `disconnect()` emits
    // `disconnected` synchronously with reason 'disconnected_by_client'.
    // This handler used to ignore the payload and reopen the server list
    // over the launch — "I log in, then I have to connect again". A real
    // socket loss must still return the player to the list.
    const fakeClient = new FakeServerBrowserClient()
    const browser = new ServerBrowser(
      {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
      },
      fakeClient as any,
    )

    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: false })
    fakeClient.emit('lobby_update', {
      players: [{ id: 'player1', name: 'Alice', ping: 22, ready: true, isHost: true }],
      selectedMap: 'forest_arena',
      selectedMode: 'ffa',
      status: 'waiting',
      countdown: 0,
      maxPlayers: 1,
    } as LobbyState)

    fakeClient.emit('disconnected', { reason: 'disconnected_by_client' })
    expect((browser as any).screen).toBe('lobby')
    expect(document.body.textContent).not.toContain('Disconnected')

    fakeClient.emit('disconnected', { reason: 'connection_closed' })
    // `reopenToServerList` sets the screen synchronously, then refreshes —
    // the status text races from 'Disconnected' to 'Refreshing…', so the
    // screen is the durable claim here.
    expect((browser as any).screen).toBe('list')

    browser.destroy()
  })

  it('offers bot seats only for the Free For All host mode', async () => {
    const fakeClient = new FakeServerBrowserClient()
    const browser = new ServerBrowser(
      {
        httpUrl: 'http://localhost:8080',
        wsUrl: 'ws://localhost:8080',
      },
      fakeClient as any,
    )

    await browser.showHostDialogPreset({ mode: 'horde', botCount: 4 })
    const botCount = document.querySelector<HTMLInputElement>('[data-host-field="botCount"]')
    expect(botCount?.disabled).toBe(true)
    expect(botCount?.value).toBe('0')

    await browser.showHostDialogPreset({ mode: 'ffa', botCount: 3 })
    const ffaBotCount = document.querySelector<HTMLInputElement>('[data-host-field="botCount"]')
    expect(ffaBotCount?.disabled).toBe(false)
    expect(ffaBotCount?.value).toBe('3')

    browser.destroy()
  })

  it('does not let a refresh in flight paint the server list over a joined lobby', async () => {
    // THE RACE THIS LOCKS.
    //
    // `openMultiplayer` disconnects before showing, and `disconnect()` emits
    // `disconnected` SYNCHRONOUSLY, which lands in `reopenToServerList` →
    // `refreshServers`. So a server-list fetch is normally still in flight when the
    // player's `JOIN_ACK` arrives and the screen becomes the lobby. When the fetch
    // resolved afterwards it re-rendered the LIST — which is what "hosting bounced me
    // back to the lobby screen but not the actual lobby" looked like: a lobby the
    // player was in, showing rooms instead of the room.
    const fakeClient = new FakeServerBrowserClient()

    // A fetch that resolves only when the test says so, which is the whole point:
    // `Promise.resolve()` here would settle before the ack and prove nothing.
    let releaseFetch: (() => void) | null = null
    fakeClient.fetchServers = vi.fn(() => new Promise((resolve) => {
      releaseFetch = () => resolve([])
    })) as never

    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )

    const refreshing = browser.refreshServers()

    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })
    expect(document.body.textContent).toContain('LOBBY')

    releaseFetch!()
    await refreshing

    // Still the room, not the list. The status line matters as much as the body: it is
    // what told the player "1 server(s) available" while they stood in a room.
    expect(document.body.textContent).toContain('LOBBY')
    expect(document.body.textContent).not.toContain('server(s) available')
    browser.destroy()
  })

  it('reveals itself when the ack arrives while it is hidden', () => {
    // A `JOIN_ACK` means there IS a room. Rendering that room into a hidden root is
    // indistinguishable, from the player's side, from having no lobby at all — so the
    // ack reveals the component rather than trusting that something else already did.
    const fakeClient = new FakeServerBrowserClient()
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )

    // Never shown: constructed, then hidden, exactly as a menu path that lost a race
    // would leave it.
    browser.hide()
    const root = document.body.querySelector('div') as HTMLElement
    expect(root.style.display).toBe('none')

    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })

    expect(root.style.display).toBe('flex')
    expect(document.body.textContent).toContain('LOBBY')
    browser.destroy()
  })

  it('shows the player their own character in the lobby', () => {
    // The character is a SERVER fact — `stageOwnedCharacter` uploads it before the
    // socket opens and `characterStore` freezes it at `HOST_GAME` — and the lobby is
    // the one place in the flow where a player can see which one they are about to
    // enter a session with. A screen that says "ROOM lobby_1" and nothing about who
    // you are has the same anonymity as random matchmaking.
    const fakeClient = new FakeServerBrowserClient()
    fakeClient.playerId = 'player1'
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )

    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })
    fakeClient.emit('lobby_update', {
      roomId: 'room1',
      players: [{ id: 'player1', name: 'Alice', ping: 22, ready: true, isHost: true }],
      selectedMap: 'forest_arena',
      selectedMode: 'ffa',
      status: 'waiting',
      countdown: 0,
      maxPlayers: 4,
    } as LobbyState)

    expect(document.body.textContent).toContain('YOUR CHARACTER')
    expect(document.body.textContent).toContain('Alice')
    // Ready/host state travels with the name, because "who am I" and "am I ready" are
    // the two things a lobby has to answer.
    expect(document.body.textContent).toContain('READY')
    expect(document.body.textContent).toContain('HOST')
    browser.destroy()
  })

  it('keeps the character panel when the browser will not give a WebGL context', () => {
    // `InventoryCharacterView.create()` returns null in that case, and a lobby that
    // cannot render a picture must still be a lobby — the panel carries the facts.
    const fakeClient = new FakeServerBrowserClient()
    fakeClient.playerId = 'player1'
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )

    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: false })
    fakeClient.emit('lobby_update', {
      players: [{ id: 'player1', name: 'Bob', ping: 40, ready: false, isHost: false }],
      selectedMap: 'forest_arena',
      selectedMode: 'ffa',
      status: 'waiting',
      countdown: 0,
      maxPlayers: 4,
    } as LobbyState)

    const panel = document.getElementById('lobby-own-character')
    expect(panel).not.toBeNull()
    expect(panel!.textContent).toContain('Bob')
    expect(panel!.textContent).toContain('NOT READY')
    browser.destroy()
  })

  it('does not leave a paper doll running when the lobby re-renders', () => {
    // Every `lobby_update` re-renders the panel. An offscreen `WebGLRenderer` left
    // running behind a replaced panel keeps its own animation frame alive and costs a
    // frame per tick for as long as the tab lives.
    const fakeClient = new FakeServerBrowserClient()
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )
    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })

    const doll = (browser as unknown as { _lobbyCharacter: { stop: () => void; dispose: () => void } | null })
      ._lobbyCharacter
    let released = 0
    if (doll !== null) {
      doll.stop = () => { released += 1 }
      doll.dispose = () => { released += 1 }
    }

    fakeClient.emit('lobby_update', {
      players: [{ id: 'player1', name: 'Alice', ping: 22, ready: true, isHost: true }],
      selectedMap: 'forest_arena',
      selectedMode: 'ffa',
      status: 'waiting',
      countdown: 0,
      maxPlayers: 4,
    } as LobbyState)

    // Zero when no context was available (nothing to leak) and two per live doll
    // otherwise — `stop` and `dispose`, never one without the other.
    expect([0, 2]).toContain(released)
    browser.destroy()
  })

  it('keeps the paper doll inside its own box', () => {
    // THE REGRESSION THIS LOCKS.
    //
    // `#inv-character` is `position: absolute; inset: 0`, which resolves against the
    // NEAREST POSITIONED ancestor. The inventory panel's container is positioned, so
    // the doll fills the panel and looks right. In an unpositioned holder it escapes,
    // stretches to the lobby's content box and paints over the entire lobby — a
    // 96×128 preview that became a full-screen blocker.
    //
    // Asserted on the holder's own style, because the doll is only created when the
    // browser issues a WebGL context and this harness has none. The declaration is the
    // contract; the rendering is a consequence of it.
    const fakeClient = new FakeServerBrowserClient()
    fakeClient.playerId = 'player1'
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )

    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })

    const panel = document.getElementById('lobby-own-character')!
    const holders = Array.from(panel.querySelectorAll('div'))
      .filter((el) => el.style.width === '96px')
    expect(holders.length).toBe(1);
    (expect as any)(holders[0].style.position).toBe('relative')
    expect(holders[0].style.overflow).toBe('hidden')
    browser.destroy()
  })

  it('keeps the panel the same width whether or not a preview can render', () => {
    // The holder is created unconditionally, so the panel does not change width
    // depending on a capability the player cannot see or change — and an empty box
    // says so instead of reading as a load that never finishes.
    const fakeClient = new FakeServerBrowserClient()
    fakeClient.playerId = 'player1'
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )
    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })

    const panel = document.getElementById('lobby-own-character')!
    expect(panel.textContent).toContain('no preview')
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

describe('ServerBrowser frontier lobby', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    window.localStorage.clear()
  })

  afterEach(() => {
    document.body.replaceChildren()
  })

  class FakeLobbyClient {
    playerId = 'player1'
    lastJoin?: { wsUrl: string; playerName: string; roomId?: string; allowLateJoin?: boolean }
    private listeners = new Map<string, Set<Function>>()

    on(event: string, callback: Function): void {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set())
      this.listeners.get(event)?.add(callback)
    }
    off(event: string, callback: Function): void {
      this.listeners.get(event)?.delete(callback)
    }
    emit(event: string, data: unknown): void {
      this.listeners.get(event)?.forEach((callback) => callback(data))
    }
    getLastLobbyState(): LobbyState | null { return null }

    async fetchServers(): Promise<ServerInfo[]> {
      return [{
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
      }]
    }

    joinRoom(wsUrl: string, playerName: string, roomId?: string, allowLateJoin?: boolean): void {
      this.lastJoin = { wsUrl, playerName, roomId, allowLateJoin }
    }
    hostRoom(): void { /* unused */ }
    setReady(): void { /* unused */ }
    sendLobbyAction(): void { /* unused */ }
    disconnect(): void { /* unused */ }
  }

  function makeBrowser() {
    const fakeClient = new FakeLobbyClient()
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      fakeClient as any,
    )
    return { fakeClient, browser }
  }

  function enterLobby(fakeClient: FakeLobbyClient, lobby: Partial<LobbyState>): void {
    fakeClient.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })
    fakeClient.emit('lobby_update', {
      players: [],
      selectedMap: 'aurelia_frontier',
      selectedMode: 'ffa',
      status: 'waiting',
      countdown: 0,
      ...lobby,
    } as LobbyState)
  }

  it('shows the frontier sheet class in the roster, not the altar default', () => {
    // THE REGRESSION THIS LOCKS.
    //
    // The roster's class column rendered the tropical-horror ALTAR pick
    // (`archetypeId` — an appearance axis) for every room. On the frontier the
    // class that decides what the server spawns is the sheet's
    // `frontierArchetypeId`, which the server already broadcasts. A frontier
    // lobby that showed the altar half listed every player as RAVAGER next to
    // a character sheet that said Ranger.
    const { fakeClient, browser } = makeBrowser()
    enterLobby(fakeClient, {
      players: [
        { id: 'p1', name: 'Ashthorpe', ping: 0, ready: false, isHost: true, frontierArchetypeId: 'ranger' },
        { id: 'p2', name: 'Player_02ak', ping: 0, ready: true, isHost: false, frontierArchetypeId: null },
      ],
    })

    const text = document.body.textContent ?? ''
    expect(text).toContain('RANGER')
    expect(text).toContain('NO SHEET')
    expect(text).not.toContain(defaultAltarClassLabel)
    // The header names the axis it shows: a frontier lobby has classes, not rituals.
    expect(text).toContain('Class')
    expect(text).not.toContain('Ritual')
    browser.destroy()
  })

  it('keeps the altar class label for non-frontier rooms', () => {
    // The legitimate case that must stay clean: outside the frontier the altar
    // pick IS the only class a player has, and the roster has always shown it.
    const { fakeClient, browser } = makeBrowser()
    enterLobby(fakeClient, {
      selectedMap: 'forest_arena',
      players: [
        { id: 'p1', name: 'Alice', ping: 22, ready: true, isHost: true },
      ],
    })

    const text = document.body.textContent ?? ''
    expect(text).toContain(defaultAltarClassLabel)
    expect(text).toContain('Ritual')
    browser.destroy()
  })

  it('shows OPEN WORLD for a persistent room instead of a round timer', () => {
    // A persistent frontier has no kill limit and no round clock. Printing
    // `LIMIT 10 | TIME 180s` described a ruleset the room does not run — the
    // host config carries those numbers only because the contract cannot
    // express "unset".
    const { fakeClient, browser } = makeBrowser()
    enterLobby(fakeClient, {
      persistent: true,
      roundDurationSec: 180,
      killLimit: 10,
      players: [{ id: 'p1', name: 'Ashthorpe', ping: 0, ready: false, isHost: true }],
    })

    const text = document.body.textContent ?? ''
    expect(text).toContain('OPEN WORLD')
    expect(text).not.toContain('TIME 180')
    expect(text).not.toContain('LIMIT 10')
    browser.destroy()
  })

  it('names a joining player from the saved character sheet', async () => {
    // THE REGRESSION THIS LOCKS.
    //
    // The character-HOST path enters its room as `profile.name`; the join path
    // auto-generated a `Player_xxxx` handle instead of reading the same sheet.
    // Two names for one player — and the joiner's character, which they had
    // built and named, was invisible in the roster.
    saveFrontierCharacterProfile({
      ...createDefaultCharacterProfile('ranger', false, Date.now(), 'test-session'),
      name: 'Vaelen',
    })
    const { fakeClient, browser } = makeBrowser()

    await browser.refreshServers()
    ;(browser as any)._handleAction('join')
    expect(fakeClient.lastJoin?.playerName).toBe('Vaelen')
    browser.destroy()
  })

  it('falls back to a generated handle when no sheet exists', async () => {
    // A browser with no sheet is an honest account of what that player brings:
    // no character, just a presence. The handle stays, but only as the
    // fallback — never in front of a real name.
    const { fakeClient, browser } = makeBrowser()

    await browser.refreshServers()
    ;(browser as any)._handleAction('join')
    expect(fakeClient.lastJoin?.playerName).toMatch(/^Player_[a-z0-9]{4}$/)
    browser.destroy()
  })
})
