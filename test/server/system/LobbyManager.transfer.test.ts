import { LobbyManager } from '../../../server/src/system/LobbyManager'
import { WebSocket } from 'ws'

/**
 * Server-initiated instance transfers (overworld -> dungeon, dungeon -> overworld).
 *
 * THE BUG THIS LOCKS
 * ------------------
 * `joinRoom` refuses a room whose status is `in_game` — correct for a client
 * queueing for a match. Every dungeon transfer sets the dungeon room to
 * `in_game` BEFORE installing the player, so reusing `joinRoom` made every
 * entry answer `instance_full` while the room, the session and the client-side
 * room-adoption path were all correct. `joinRoomForTransfer` is the one
 * exception, and these tests pin both halves: the client rule still refuses,
 * the transfer still admits.
 */
describe('LobbyManager instance transfers', () => {
  let lobby: LobbyManager
  let ws: any

  beforeEach(() => {
    lobby = new LobbyManager()
    ws = { readyState: WebSocket.OPEN, send: vi.fn() }
  })

  it('joinRoom still refuses a room that is already in game', () => {
    const room = lobby.createRoom({ maxPlayers: 4 })
    room.status = 'in_game'

    expect(lobby.joinRoom(ws, room.id, 'p1', 'Alice')).toBe(false)
    expect(room.players.has('p1')).toBe(false)
  })

  it('joinRoomForTransfer admits a player into an in-game room', () => {
    const room = lobby.createRoom({ maxPlayers: 4 })
    room.status = 'in_game'

    expect(lobby.joinRoomForTransfer(ws, room.id, 'p1', 'Alice')).toBe(true)
    expect(room.players.get('p1')?.name).toBe('Alice')
    expect(lobby.getRoomForWs(ws)?.id).toBe(room.id)
  })

  it('moves the socket out of the source room and into the dungeon', () => {
    const overworld = lobby.createRoom({ map: 'aurelia_frontier', maxPlayers: 16 })
    lobby.joinRoom(ws, overworld.id, 'p1', 'Alice')

    const dungeon = lobby.createRoom({ map: 'sunwell_catacombs', maxPlayers: 5 })
    dungeon.status = 'in_game'

    // The order the transfer path uses: leave the source, then install.
    lobby.leaveRoom(ws)
    expect(lobby.joinRoomForTransfer(ws, dungeon.id, 'p1', 'Alice')).toBe(true)

    expect(overworld.players.has('p1')).toBe(false)
    expect(dungeon.players.get('p1')?.name).toBe('Alice')
    // One socket, one room. Two entries here would mean two snapshot streams.
    expect(lobby.getRoomForWs(ws)?.id).toBe(dungeon.id)
  })

  it('still enforces capacity on a transfer', () => {
    // `createRoom` clamps to a 2-seat minimum, so fill both seats and then
    // prove the third is refused rather than assuming a 1-seat room exists.
    const dungeon = lobby.createRoom({ maxPlayers: 2 })
    dungeon.status = 'in_game'
    expect(lobby.joinRoomForTransfer(ws, dungeon.id, 'p1', 'Alice')).toBe(true)

    const second: any = { readyState: WebSocket.OPEN, send: vi.fn() }
    expect(lobby.joinRoomForTransfer(second, dungeon.id, 'p2', 'Bob')).toBe(true)

    const third: any = { readyState: WebSocket.OPEN, send: vi.fn() }
    expect(lobby.joinRoomForTransfer(third, dungeon.id, 'p3', 'Carol')).toBe(false)
    expect(dungeon.players.has('p3')).toBe(false)
  })
})