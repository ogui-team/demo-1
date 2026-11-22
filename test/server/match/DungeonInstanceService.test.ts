import { describe, expect, it } from 'vitest'
import { DungeonInstanceService } from '../../../server/src/match/DungeonInstanceService'

interface FakeRoom {
  id: string
  selectedMap: string
  persistent: boolean
  status: string
  maxPlayers: number
  players: Map<string, unknown>
}

function room(id: string, selectedMap = 'sunwell_catacombs', playerCount = 0): FakeRoom {
  const players = new Map<string, unknown>()
  for (let i = 0; i < playerCount; i += 1) players.set(`p${i}`, {})
  return { id, selectedMap, persistent: false, status: 'in_game', maxPlayers: 5, players }
}

function service() {
  const rooms = new Map<string, FakeRoom>()
  const instance = new DungeonInstanceService({
    getRoom: (id) => rooms.get(id),
    listRooms: () => [...rooms.values()],
  })
  return { instance, rooms }
}

describe('DungeonInstanceService (individual instances)', () => {
  it('returns null when the player has no instance yet', () => {
    const { instance } = service()
    expect(instance.findReusable({ dungeonId: 'sunwell_catacombs', playerId: 'usr_a', maxPlayers: 5 })).toBeNull()
  })

  it('reuses the instance registered for the same player and dungeon', () => {
    const { instance, rooms } = service()
    const first = room('dungeon_1')
    rooms.set(first.id, first)
    instance.register(first.id, 'sunwell_catacombs', 'usr_a')

    expect(instance.findReusable({ dungeonId: 'sunwell_catacombs', playerId: 'usr_a', maxPlayers: 5 })).toBe(first)
  })

  it('does not hand one player\'s instance to another player', () => {
    const { instance, rooms } = service()
    const first = room('dungeon_1')
    rooms.set(first.id, first)
    instance.register(first.id, 'sunwell_catacombs', 'usr_a')

    // Every player gets their own dungeon. A second player must get null so the
    // caller creates a second room.
    expect(instance.findReusable({ dungeonId: 'sunwell_catacombs', playerId: 'usr_b', maxPlayers: 5 })).toBeNull()
  })

  it('refuses a full instance instead of overfilling it', () => {
    const { instance, rooms } = service()
    const full = room('dungeon_1', 'sunwell_catacombs', 5)
    rooms.set(full.id, full)
    instance.register(full.id, 'sunwell_catacombs', 'usr_a')

    expect(instance.findReusable({ dungeonId: 'sunwell_catacombs', playerId: 'usr_a', maxPlayers: 5 })).toBeNull()
  })

  it('forgets a released room and its player key', () => {
    const { instance, rooms } = service()
    const first = room('dungeon_1')
    rooms.set(first.id, first)
    instance.register(first.id, 'sunwell_catacombs', 'usr_a')

    instance.release('dungeon_1')

    expect(instance.findReusable({ dungeonId: 'sunwell_catacombs', playerId: 'usr_a', maxPlayers: 5 })).toBeNull()
  })

  it('releaseEmpty drops rooms that are gone or have no players', () => {
    const { instance, rooms } = service()
    const empty = room('dungeon_1', 'sunwell_catacombs', 0)
    const busy = room('dungeon_2', 'sunwell_catacombs', 1)
    rooms.set(empty.id, empty)
    rooms.set(busy.id, busy)
    instance.register(empty.id, 'sunwell_catacombs', 'usr_a')
    instance.register(busy.id, 'sunwell_catacombs', 'usr_b')

    const released = instance.releaseEmpty()

    expect(released).toBe(1)
    expect(instance.list().map((entry) => entry.roomId)).toEqual(['dungeon_2'])
  })
})