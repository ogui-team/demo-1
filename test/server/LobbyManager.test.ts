import { LobbyManager } from '../../server/src/system/LobbyManager'
import type { RoomCreateOptions } from '../../server/src/sessionContracts'
import { WebSocket } from 'ws'
import { cloneTropicalHorrorArchetypeAppearance } from '@shared/contracts'

describe('LobbyManager', () => {
  let lobby: LobbyManager
  let ws1: any
  let ws2: any

  beforeEach(() => {
    lobby = new LobbyManager()
    ws1 = { readyState: WebSocket.OPEN, send: vi.fn() }
    ws2 = { readyState: WebSocket.OPEN, send: vi.fn() }
  })

  it('creates and retrieves rooms with defaults', () => {
    const room = lobby.createRoom()

    expect(room.id).toMatch(/^lobby_\d+$/)
    expect(room.maxPlayers).toBeGreaterThanOrEqual(2)
    expect(room.name).toBe(`Server ${room.id}`)
    expect(room.players.size).toBe(0)
  })

  it('joins a player and assigns the first player as host', () => {
    const room = lobby.createRoom({ maxPlayers: 4 })
    const success = lobby.joinRoom(ws1, room.id, 'p1', 'Alice')

    expect(success).toBe(true)
    expect(room.players.get('p1')?.isHost).toBe(true)
    expect(room.hostId).toBe('p1')
  })

  it('prevents join when room is full or in game', () => {
    const room = lobby.createRoom({ maxPlayers: 2 })
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    lobby.joinRoom(ws2, room.id, 'p2', 'Bob')

    const ws3 = { readyState: WebSocket.OPEN, send: vi.fn() }
    const notJoined = lobby.joinRoom(ws3, room.id, 'p3', 'Carol')

    expect(notJoined).toBe(false)
  })

  it('transfers host when host leaves', () => {
    const room = lobby.createRoom({ maxPlayers: 4 })
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    lobby.joinRoom(ws2, room.id, 'p2', 'Bob')

    lobby.leaveRoom(ws1)

    expect(room.players.has('p1')).toBe(false)
    expect(room.players.get('p2')?.isHost).toBe(true)
    expect(room.hostId).toBe('p2')
  })

  it('deletes room when all players leave', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')

    lobby.leaveRoom(ws1)

    expect(lobby.getRoom(room.id)).toBeUndefined()
  })

  it('handles lobby actions only for valid room and actor', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')

    lobby.handleLobbyAction(ws1, 'LOBBY_READY', { ready: true })

    expect(room.players.get('p1')?.ready).toBe(true)
  })

  it('updates ping for the correct player', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    lobby.updatePing(ws1, 123)

    expect(room.players.get('p1')?.ping).toBe(123)
  })

  it('prunes disconnected rooms and players', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    ws1.readyState = WebSocket.CLOSED

    lobby.pruneDisconnectedRooms()

    expect(lobby.getRoom(room.id)).toBeUndefined()
  })

  it('starts countdown when all players become ready and picks the voted map', () => {
    vi.useFakeTimers()
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    lobby.joinRoom(ws2, room.id, 'p2', 'Bob')

    lobby.handleLobbyAction(ws1, 'LOBBY_MAP', { mapId: 'forest_arena' })
    lobby.handleLobbyAction(ws2, 'MAP_VOTE', { mapId: 'freeplay_test' })
    lobby.handleLobbyAction(ws1, 'LOBBY_READY', { ready: true })
    lobby.handleLobbyAction(ws2, 'LOBBY_READY', { ready: true })

    expect(room.status).toBe('countdown')
    vi.advanceTimersByTime(3100)

    expect(room.status).toBe('in_game')
    expect(room.selectedMap).toBe('freeplay_test')
    vi.useRealTimers()
  })

  it('allows the host to update room settings and preserves bounds', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')

    lobby.handleLobbyAction(ws1, 'LOBBY_SETTINGS', {
      name: 'Custom Room',
      killLimit: 20,
      roundDurationSec: 120,
      maxPlayers: 4,
    })

    expect(room.name).toBe('Custom Room')
    expect(room.killLimit).toBe(20)
    expect(room.roundDurationSec).toBe(120)
    expect(room.maxPlayers).toBe(4)
  })

  it('allows the host to set RTS lobby mode', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')

    lobby.handleLobbyAction(ws1, 'LOBBY_MODE', { mode: 'rts' })

    expect(room.selectedMode).toBe('rts')
  })

  it('updates player team when LOBBY_TEAM is sent in team-based lobbies', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    room.selectedMode = 'rts'

    lobby.handleLobbyAction(ws1, 'LOBBY_TEAM', { team: 'attacker' })

    expect(room.players.get('p1')?.team).toBe('attacker')
  })

  it('forces start immediately when host requests it', () => {
    vi.useFakeTimers()
    const started: any[] = []
    lobby.onGameStart((room) => started.push(room))
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')

    lobby.handleLobbyAction(ws1, 'LOBBY_FORCE_START', {})
    vi.advanceTimersByTime(1000)

    expect(room.status).toBe('in_game')
    expect(started).toHaveLength(1)
    vi.useRealTimers()
  })

  it('cancels countdown when a ready player becomes unready', () => {
    vi.useFakeTimers()
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    lobby.joinRoom(ws2, room.id, 'p2', 'Bob')

    lobby.handleLobbyAction(ws1, 'LOBBY_READY', { ready: true })
    lobby.handleLobbyAction(ws2, 'LOBBY_READY', { ready: true })
    expect(room.status).toBe('countdown')

    lobby.handleLobbyAction(ws2, 'LOBBY_READY', { ready: false })
    expect(room.status).toBe('waiting')
    expect(room.countdown).toBe(-1)
    vi.useRealTimers()
  })

  it('reuses an existing waiting room when getOrCreateRoom is called', () => {
    const existingRoom = lobby.createRoom({ maxPlayers: 4 })
    lobby.joinRoom(ws1, existingRoom.id, 'p1', 'Alice')

    const reusedRoom = lobby.getOrCreateRoom('map_default', 'ffa')

    expect(reusedRoom.id).toBe(existingRoom.id)
    expect(reusedRoom.players.size).toBe(1)
  })

  it('prevents non-hosts from changing map settings or forcing start', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    lobby.joinRoom(ws2, room.id, 'p2', 'Bob')

    lobby.handleLobbyAction(ws2, 'LOBBY_MAP', { mapId: 'forest_arena' })
    lobby.handleLobbyAction(ws2, 'LOBBY_FORCE_START', {})

    expect(room.selectedMap).not.toBe('forest_arena')
    expect(room.status).toBe('waiting')
  })

  it('returns the correct room for a websocket and lists all open rooms', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')

    expect(lobby.getRoomForWs(ws1)?.id).toBe(room.id)
    expect(lobby.listRooms().map((roomItem) => roomItem.id)).toContain(room.id)
  })

  it('falls back to archetype appearance when join payload has no appearance', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice', null, 'jungle-stalker')

    expect(room.players.get('p1')?.appearance).toEqual(cloneTropicalHorrorArchetypeAppearance('jungle-stalker'))
  })

  it('updates actor appearance when archetype changes in lobby', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice', { bodyColor: 0x123456 }, 'obsidian-ravager')

    lobby.handleLobbyAction(ws1, 'LOBBY_ARCHETYPE', { archetypeId: 'tattered-shaman' })

    expect(room.players.get('p1')?.archetypeId).toBe('tattered-shaman')
    expect(room.players.get('p1')?.appearance).toEqual(cloneTropicalHorrorArchetypeAppearance('tattered-shaman'))
  })

  it('rebroadcasts current room state when requested', () => {
    const room = lobby.createRoom()
    lobby.joinRoom(ws1, room.id, 'p1', 'Alice')
    vi.mocked(ws1.send).mockClear()

    const sent = lobby.broadcastRoomState(room.id)

    expect(sent).toBe(true)
    expect(ws1.send).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(ws1.send).mock.calls[0][0])).toContain('LOBBY_UPDATE')
  })
})

// ─── Persistent rooms ─────────────────────────────────────────────────────────────
//
// A frontier is a world, not a match. The room builder is where that distinction has to
// survive, because every downstream check (`advanceActiveRoundClock`,
// `hasReachedKillLimit`, `endRound`) reads it off the room it was handed — and because
// this is where the clamps live that used to silently turn "no limit" into "one kill,
// thirty seconds".

describe('LobbyManager — persistent rooms', () => {
  let lobby: LobbyManager

  beforeEach(() => {
    lobby = new LobbyManager()
  })

  it('defaults to a round-based room when nothing asks for persistence', () => {
    // The backstop that keeps every existing arena finite. `undefined` and `false` both
    // have to land here, because the flag is optional on the wire.
    expect(lobby.createRoom().persistent).toBe(false)
    expect(lobby.createRoom({ persistent: undefined }).persistent).toBe(false)
    expect(lobby.createRoom({ persistent: false }).persistent).toBe(false)
  })

  it('marks a room persistent and never clamps the round limits into meaning', () => {
    // The limits are still normalised, deliberately, so a round-based client cannot read
    // nonsense. What matters is that nothing READS them: `Math.max(1, ...)` turning a
    // zero into 1 is harmless once the two consumers short-circuit on `persistent`.
    const room = lobby.createRoom({ persistent: true, killLimit: 0, roundDurationSec: 0 })
    expect(room.persistent).toBe(true)
    expect(room.killLimit).toBeGreaterThanOrEqual(1)
    expect(room.roundDurationSec).toBeGreaterThanOrEqual(30)
  })

  it('admits more than a round room does', () => {
    // The regression: `Math.min(16, ...)` meant a host asking for a frontier got a
    // sixteen-seat room with no indication that anything else was requested.
    const round = lobby.createRoom({ maxPlayers: 256 })
    const persistent = lobby.createRoom({ persistent: true, maxPlayers: 256 })

    expect(round.maxPlayers).toBe(16)
    expect(persistent.maxPlayers).toBe(256)
  })

it('still bounds a persistent room, and still refuses nonsense', () => {
    expect(lobby.createRoom({ persistent: true, maxPlayers: 1_000_000 }).maxPlayers).toBe(256)
    expect(lobby.createRoom({ persistent: true, maxPlayers: 0 }).maxPlayers).toBe(2)
  })

it('allows bots only in non-persistent free-for-all rooms and respects the human seat', () => {
    expect(lobby.createRoom({ botCount: 15 }).botCount).toBe(7)
    expect(lobby.createRoom({ maxPlayers: 4, botCount: 15 }).botCount).toBe(3)
    expect(lobby.createRoom({ mode: 'horde', botCount: 4 }).botCount).toBe(0)
    expect(lobby.createRoom({ mode: 'drift_bomb', botCount: 4 }).botCount).toBe(0)
      expect(lobby.createRoom({ map: 'aurelia_frontier', mode: 'ffa', botCount: 4 }).botCount).toBe(0)
      expect(lobby.createRoom({ persistent: true, maxPlayers: 64, botCount: 15 }).botCount).toBe(0)
    })

    it('removes configured bots when the host changes away from an FFA map or mode', () => {
      const room = lobby.createRoom({ botCount: 3 })
      const hostSocket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket
      lobby.joinRoom(hostSocket, room.id, 'p1', 'Alice')

      lobby.handleLobbyAction(hostSocket, 'LOBBY_MODE', { mode: 'horde' })

      expect(room.selectedMode).toBe('horde')
      expect(room.botCount).toBe(0)

      const ffaRoom = lobby.createRoom({ botCount: 3 })
      const ffaHostSocket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket
      lobby.joinRoom(ffaHostSocket, ffaRoom.id, 'p2', 'Bob')
      lobby.handleLobbyAction(ffaHostSocket, 'LOBBY_MAP', { mapId: 'aurelia_frontier' })
      expect(ffaRoom.botCount).toBe(0)
    })

  it('rejects a non-numeric seat count instead of producing an unjoinable room', () => {
    // `Math.min(16, NaN)` is `NaN`, and `players.size < NaN` is false for every size —
    // so the room exists, is listed, and can never be entered. The host's frontier is
    // simply absent with nothing in the log.
    for (const maxPlayers of [Number.NaN, Number.POSITIVE_INFINITY, -Number.POSITIVE_INFINITY]) {
      const room = lobby.createRoom({ persistent: true, maxPlayers })
      expect(Number.isFinite(room.maxPlayers)).toBe(true)
      expect(room.maxPlayers).toBeGreaterThanOrEqual(2)
    }
    // A nonsense value takes the DEFAULT rather than the ceiling. Filling a room is a
    // deliberate act; an unparseable one should not quietly grant the most the room can
    // hold.
    expect(lobby.createRoom({ persistent: true, maxPlayers: Number.NaN }).maxPlayers).toBe(8)
    // A fractional count is floored rather than left fractional: `players.size < 2.5`
    // admits two players and then stops, which is an off-by-one nobody would notice.
    expect(lobby.createRoom({ persistent: true, maxPlayers: 10.9 }).maxPlayers).toBe(10)
  })

  it('publishes persistence to the client in the lobby update', () => {
    // Without this a client renders a countdown for a world that has no deadline.
    const room = lobby.createRoom({ persistent: true })
    const ws = { readyState: WebSocket.OPEN, send: vi.fn() }
    lobby.joinRoom(ws, room.id, 'p1', 'Alice')
    lobby.broadcastRoomState(room.id)

    const sent = ws.send.mock.calls.map((call: unknown[]) => JSON.parse(call[0] as string))
    expect(sent.at(-1).lobby.persistent).toBe(true)
  })
})

describe('LobbyManager — a host gets their own room back', () => {
  // THE DEAD-LOBBY BUG, and the shape of it.
  //
  // `HOST_GAME` called `createRoom` unconditionally, and a persistent room is never
  // deleted — `leaveRoom` and `pruneDisconnectedRooms` both exempt it. Those two facts
  // together mean every press of "host" added one more entry to `/servers` forever.
  // The evidence was already on disk: nine orphaned `server/data/worlds/lobby_*.json`
  // files from a single day of testing, one per host session, none of them reachable,
  // each one still listed in the browser.
  //
  // And because the room id changed every time, the world saved under the old id could
  // never be loaded again — `restoreFrontierWorld` is keyed by room id. So hosting
  // twice meant two rooms, two orphaned worlds, and the player starting fresh in the
  // one they did not want. Reuse fixes the list and the world in the same move.
  let lobby: LobbyManager
  let host: { readyState: number; send: ReturnType<typeof vi.fn> }
  let friend: { readyState: number; send: ReturnType<typeof vi.fn> }

  // Exactly what `UICompositionCoordinator`'s character-host path sends: a persistent
  // frontier, named after the character. `satisfies` rather than `as` so a rename of
  // the mode type fails here instead of at runtime.
  const FRONTIER = {
    persistent: true,
    map: 'aurelia_frontier',
    mode: 'aurelia_frontier',
    name: "Vaelen's Frontier",
  } satisfies RoomCreateOptions

  beforeEach(() => {
    lobby = new LobbyManager()
    host = { readyState: WebSocket.OPEN, send: vi.fn() }
    friend = { readyState: WebSocket.OPEN, send: vi.fn() }
  })

  it('gives the owner back the empty persistent room they already own', () => {
    const first = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    lobby.joinRoom(host, first.id, 'usr_host', 'Vaelen')
    lobby.leaveRoom(host)
    // Still listed after the host leaves — that is the deliberate persistent-room rule,
    // and it is exactly what made the old unconditional `createRoom` accumulate.
    expect(lobby.listRooms().map((room) => room.id)).toContain(first.id)

    const second = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    expect(second.id).toBe(first.id)
    expect(lobby.listRooms()).toHaveLength(1)
  })

  it('resumes its own in_game room as a joinable lobby', () => {
    // The case that made reuse a correctness question rather than a convenience. A
    // persistent room whose match started KEEPS `in_game` forever — that status is what
    // tells a late joiner the world is live — and `joinRoom` REFUSES an `in_game` room.
    // So resuming your own frontier without a revive produces `ERROR: Failed to host
    // room` on the one room that is definitely yours.
    vi.useFakeTimers()
    const first = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    lobby.joinRoom(host, first.id, 'usr_host', 'Vaelen')
    lobby.handleLobbyAction(host, 'LOBBY_FORCE_START', {})
    vi.advanceTimersByTime(2000)
    expect(first.status).toBe('in_game')
    lobby.leaveRoom(host)
    vi.useRealTimers()

    const resumed = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    expect(resumed.id).toBe(first.id)
    expect(resumed.status).toBe('waiting')
    expect(lobby.joinRoom(friend, resumed.id, 'usr_friend', 'Tess')).toBe(true)
  })

  it('leaves a room somebody else is still playing in alone', () => {
    // Ownership is not possession of the id, it is the right to take it back when it is
    // empty. A frontier with a friend inside belongs to the session, not to the person
    // who first pressed host.
    const mine = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    lobby.joinRoom(host, mine.id, 'usr_host', 'Vaelen')
    lobby.joinRoom(friend, mine.id, 'usr_friend', 'Tess')
    lobby.leaveRoom(host)

    const next = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    expect(next.id).not.toBe(mine.id)
    expect(mine.players.has('usr_friend')).toBe(true)
  })

  it('does not reuse a persistent room on a different map', () => {
    // The world saved under a room id belongs to that map. Handing a frontier's id to a
    // host who asked for `forest_arena` would restore a jungle into an arena.
    const frontier = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    lobby.joinRoom(host, frontier.id, 'usr_host', 'Vaelen')
    lobby.leaveRoom(host)

    const arena = lobby.createRoomForOwner(
      { persistent: true, map: 'forest_arena', mode: 'ffa' } satisfies RoomCreateOptions,
      'usr_host',
    )
    expect(arena.id).not.toBe(frontier.id)
  })

  it('does not reuse a room the owner did not create', () => {
    const theirs = lobby.createRoomForOwner(FRONTIER, 'usr_other')
    lobby.joinRoom(host, theirs.id, 'usr_other', 'Tess')
    lobby.leaveRoom(host)

    const mine = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    expect(mine.id).not.toBe(theirs.id)
  })

  it('still mints a fresh room for every round host', () => {
    // The reuse rule is scoped to persistent rooms on purpose. A round is a fresh match
    // by definition, and an arena that came back carrying the previous round's score
    // would be a bug, not a feature. Every existing arena host keeps getting a new room.
    const first = lobby.createRoomForOwner({ map: 'forest_arena', mode: 'ffa' } satisfies RoomCreateOptions, 'usr_host')
    const second = lobby.createRoomForOwner({ map: 'forest_arena', mode: 'ffa' } satisfies RoomCreateOptions, 'usr_host')
    expect(second.id).not.toBe(first.id)
  })

  it('drops the stale map vote, and heals the mode the old host path wrote', () => {
    // Two separate lies a revived room must not carry.
    //
    // The mode one is the FFA bug: the play-online host path hardcoded `mode: 'ffa'`,
    // so a frontier room was born advertising the wrong mode and kept it for the life
    // of the room — because nothing ever re-applied the mode. The next host supplies
    // the truth, and the revived room takes it instead of keeping the lie.
    //
    // The vote one is quieter: votes belong to the lobby that cast them, and a stale
    // map vote tallied at the next start would silently move a room to a map its new
    // players never chose.
    const first = lobby.createRoomForOwner({ ...FRONTIER, mode: 'ffa' } satisfies RoomCreateOptions, 'usr_host')
    lobby.joinRoom(host, first.id, 'usr_host', 'Vaelen')
    lobby.handleLobbyAction(host, 'MAP_VOTE', { mapId: 'forest_arena' })
    lobby.leaveRoom(host)

    const resumed = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    expect(resumed.id).toBe(first.id)
    expect(resumed.selectedMode).toBe('aurelia_frontier')
    expect(resumed.selectedMap).toBe('aurelia_frontier')

    lobby.joinRoom(friend, resumed.id, 'usr_friend', 'Tess')
    lobby.broadcastRoomState(resumed.id)
    const payload = JSON.parse(friend.send.mock.calls.at(-1)[0] as string)
    expect(payload.lobby.votes).toEqual({})
  })

  it('forgets the owner of a room that was deleted', () => {
    // Memory hygiene for the bookkeeping the reuse feature added. A round room dies when
    // it empties, and its owner entry has to die with it — a Map that only ever grows is
    // the same defect as the browser list, one layer down.
    const room = lobby.createRoomForOwner({ map: 'map_default', mode: 'ffa' } satisfies RoomCreateOptions, 'usr_host')
    lobby.joinRoom(host, room.id, 'usr_host', 'Vaelen')
    lobby.leaveRoom(host)

    expect(lobby.listRooms()).toHaveLength(0)
    // Reaching into a private Map, and the reason is that a leak is only observable
    // through the thing that leaks. Asserted on the private field rather than a
    // getter would be testing the test.
    const owners = (lobby as unknown as { roomOwners: Map<string, string> }).roomOwners
    expect(owners.size).toBe(0)
  })

  it('prunes a ghost socket before deciding the room is occupied', () => {
    // A dropped socket is not a `close` event, so a host whose network died leaves a
    // player entry whose `readyState` is no longer OPEN. If that ghost counted as an
    // occupant, the reuse scan would skip the room and mint a new one — the exact
    // accumulation this feature exists to stop, reached by a slightly different door.
    const first = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    lobby.joinRoom(host, first.id, 'usr_host', 'Vaelen')
    host.readyState = WebSocket.CLOSING
    lobby.leaveRoom(host)
    // `leaveRoom` already removed the entry; the ghost case is the one where it did
    // not run. Re-create that state directly and let the sweep handle it.
    lobby.joinRoom(host, first.id, 'usr_host', 'Vaelen')
    host.readyState = WebSocket.CLOSING
    lobby.broadcastRoomState(first.id)

    const second = lobby.createRoomForOwner(FRONTIER, 'usr_host')
    expect(second.id).toBe(first.id)
  })
})