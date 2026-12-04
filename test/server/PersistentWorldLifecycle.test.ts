// File: test/server/PersistentWorldLifecycle.test.ts
//
// DOES THE WORLD SURVIVE ITS PLAYERS?
// =====================================
// A frontier is supposed to be a place. Three separate things had to be true for that, and
// all three were false at the start:
//
//   1. the ROOM has to survive the last player leaving         — LobbyManager.leaveRoom
//   2. the SESSION has to survive the last player leaving     — the disconnect handler
//   3. nothing may end the world with a timer or a kill limit — roundLifecycle + endRound
//
// Any ONE of them failing produces the same symptom, which is why they are worth pinning
// separately: a host who closes the game for five minutes and comes back to an empty world
// cannot tell you which of the three let go.
//
// This file asserts the observable consequence rather than the implementation — the room
// is still findable, and it still admits people — because a test that asserts "the guard is
// on line N" passes just as happily when the guard is wrong.

import { describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

import { LobbyManager } from '../../server/src/system/LobbyManager'
import {
  MAX_PLAYERS_PER_PERSISTENT_ROOM,
  MAX_PLAYERS_PER_ROUND_ROOM,
  MAX_SESSIONS_PER_PROCESS,
  PERSISTENT_WORLD_IDLE_UNLOAD_MS,
  playersPerWorld,
} from '../../server/src/system/RoomCapacity'
import {
  activateRoundState,
  advanceActiveRoundClock,
  createScheduledRoundState,
  hasReachedKillLimit,
} from '../../server/src/session/roundLifecycle'

function fakeWs(): WebSocket {
  return { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket
}

/**
 * A room with one player in it, marked in-game.
 *
 * The order matters and is itself a property worth stating: `joinRoom` REFUSES a room
 * already in `in_game` (it is the pre-match join path), so the status has to be set after
 * the join. `markStarted` is how the real flow reaches the same place.
 */
function roomInPlay(lobby: LobbyManager, persistent: boolean): { roomId: string; ws: WebSocket } {
  const room = lobby.createRoom({ persistent, name: 'Vale' })
  const ws = fakeWs()
  expect(lobby.joinRoom(ws, room.id, 'p1', 'Vaelen')).toBe(true)
  room.status = 'in_game'
  return { roomId: room.id, ws }
}

describe('a persistent frontier is a place, not a match', () => {
  describe('the room outlives its last player', () => {
    it('is still there after everyone leaves', () => {
      const lobby = new LobbyManager()
      const { roomId, ws } = roomInPlay(lobby, true)

      lobby.leaveRoom(ws)

      // Still findable — so `candidate.status === 'in_game'` on the late-join path can
      // actually be true. Without this the joiner creates a NEW empty frontier instead.
      expect(lobby.getRoom(roomId)).toBeDefined()
      expect(lobby.getRoom(roomId)?.name).toBe('Vale')
    })

    it('still says it is in game, so a joiner is not put in a pre-match lobby', () => {
      const lobby = new LobbyManager()
      const { roomId, ws } = roomInPlay(lobby, true)

      lobby.leaveRoom(ws)

      // A persistent room that fell back to `waiting` would strand every returning player
      // in a lobby with no way to start the match they came back for.
      expect(lobby.getRoom(roomId)?.status).toBe('in_game')
    })

    it('still admits a new player after everyone has left', () => {
      const lobby = new LobbyManager()
      const { roomId, ws } = roomInPlay(lobby, true)
      lobby.leaveRoom(ws)

      // `joinRoom` is the PRE-MATCH path and refuses an in-game room, so "walking into the
      // live world" goes through the late-join branch in the connection handler. What this
      // asserts is the part that was broken: the room still exists and still has room.
      const room = lobby.getRoom(roomId)
      expect(room).toBeDefined()
      expect(room?.players.size).toBe(0)
      expect((room?.players.size ?? 0) + (room?.botCount ?? 0)).toBeLessThan(room?.maxPlayers ?? 0)
    })

    it('still deletes an ORDINARY room when it empties', () => {
      // The backstop that keeps every existing arena behaving exactly as before. A fix
      // that made every room permanent would leak a room per match played.
      const lobby = new LobbyManager()
      const { roomId, ws } = roomInPlay(lobby, false)

      lobby.leaveRoom(ws)

      expect(lobby.getRoom(roomId)).toBeUndefined()
    })

    it('survives ten disconnects in a row', () => {
      // A room that survived the first leave but not the ninth would be a very strange bug
      // to find — and "we tested it, it worked" would be true.
      const lobby = new LobbyManager()
      const room = lobby.createRoom({ persistent: true })
      for (let i = 0; i < 10; i += 1) {
        const ws = fakeWs()
        lobby.joinRoom(ws, room.id, `p${i}`, `Player${i}`)
        lobby.leaveRoom(ws)
      }
      expect(lobby.getRoom(room.id)).toBeDefined()
    })

    it('counts players out but not the room itself', () => {
      // The distinction that matters: an empty persistent frontier has no players and is
      // still a place. Conflating the two is how it ends up deleted.
      const lobby = new LobbyManager()
      const { roomId, ws } = roomInPlay(lobby, true)
      lobby.leaveRoom(ws)
      expect(lobby.getRoom(roomId)?.players.size).toBe(0)
    })
  })

  describe('nothing ends the world', () => {
    it('has no clock that can run out', () => {
      const room = {
        selectedMode: 'ffa' as const,
        killLimit: 1,
        roundDurationSec: 30,
        persistent: true,
      }
      const state = activateRoundState(createScheduledRoundState(room, 0, 0, 100), 1_000, 30_000)

      // A week of ticking.
      for (let hour = 0; hour < 24 * 7; hour += 1) {
        expect(advanceActiveRoundClock(state, hour * 3_600_000).timedOut).toBe(false)
      }
    })

    it('has no kill limit that can be reached', () => {
      // `killLimit: 1` is what the room builder clamps a "no limit" sentinel down to, so
      // it is the exact value that would end the world on the first kill if the flag were
      // ignored anywhere.
      for (const kills of [1, 50, 100_000]) {
        expect(hasReachedKillLimit(kills, { killLimit: 1, persistent: true })).toBe(false)
      }
    })

    it('still ends an ordinary round on both counts', () => {
      // The backstop again: the two guards must not have been written so broadly that an
      // arena became infinite.
      const room = { selectedMode: 'ffa' as const, killLimit: 10, roundDurationSec: 120, persistent: false }
      const state = activateRoundState(createScheduledRoundState(room, 0, 0, 100), 1_000, 120_000)
      expect(advanceActiveRoundClock(state, state.endsAt + 1).timedOut).toBe(true)
      expect(hasReachedKillLimit(10, state)).toBe(true)
      expect(hasReachedKillLimit(9, state)).toBe(false)
    })
  })

  describe('capacity is stated in one place', () => {
    it('reports numbers rather than folklore', () => {
      // Not a test of correctness so much as of EXISTENCE. Before `RoomCapacity`, none of
      // these was answerable without reading four files, and "how many players can this
      // hold?" had no answer at all.
      expect(MAX_PLAYERS_PER_ROUND_ROOM).toBeGreaterThan(0)
      expect(MAX_PLAYERS_PER_PERSISTENT_ROOM).toBeGreaterThan(MAX_PLAYERS_PER_ROUND_ROOM)
      expect(MAX_SESSIONS_PER_PROCESS).toBeGreaterThan(0)
      expect(PERSISTENT_WORLD_IDLE_UNLOAD_MS).toBeGreaterThan(60 * 60 * 1000)
      expect(playersPerWorld()).toBe(MAX_PLAYERS_PER_PERSISTENT_ROOM)
    })

    it('agrees with what the lobby actually enforces', () => {
      // The constants and the enforcement are the same fact stated twice; this is the test
      // that says they have not drifted apart.
      const lobby = new LobbyManager()
      expect(lobby.createRoom({ maxPlayers: 10_000 }).maxPlayers).toBe(MAX_PLAYERS_PER_ROUND_ROOM)
      expect(lobby.createRoom({ persistent: true, maxPlayers: 10_000 }).maxPlayers)
        .toBe(MAX_PLAYERS_PER_PERSISTENT_ROOM)
    })

    it('is honest that one session is still the ceiling', () => {
      // `playersPerWorld()` is documented as the SESSION ceiling, not the product ceiling.
      // If this ever passes, sharding has landed and the documentation is stale — which is
      // the signal to go and rewrite it.
      expect(playersPerWorld()).toBeLessThan(7000)
    })
  })
})