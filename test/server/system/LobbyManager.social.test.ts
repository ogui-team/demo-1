import { describe, expect, it } from 'vitest'
import { LobbyManager } from '../../../server/src/system/LobbyManager'

/**
 * The hub and the frontier share the same server map (`aurelia_frontier`), so
 * the room needs its own statement that it is a social world. Without it the
 * frontier pack spawner armed on the hub and mobs spawned on the player at the
 * hub spawn.
 */
describe('LobbyManager social rooms', () => {
  it('records social: true on the room', () => {
    const lobby = new LobbyManager()
    const room = lobby.createRoom({ map: 'aurelia_frontier', persistent: true, social: true })

    expect(room.social).toBe(true)
  })

  it('defaults to a combat room when the flag is absent', () => {
    const lobby = new LobbyManager()
    const room = lobby.createRoom({ map: 'aurelia_frontier' })

    expect(room.social).toBe(false)
  })

  it('keeps the flag through createRoomForOwner (the hub host path)', () => {
    const lobby = new LobbyManager()
    const room = lobby.createRoomForOwner(
      { map: 'aurelia_frontier', persistent: true, social: true, maxPlayers: 16 },
      'usr_owner',
    )

    expect(room.social).toBe(true)
  })
})