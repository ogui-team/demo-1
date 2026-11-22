// @vitest-environment happy-dom
//
// The return portal is the only dungeon interaction that exists on a dungeon
// map, so this suite drives the real class with a fake socket and a controllable
// player position. The shared portal table is real: the test would fail if the
// contract stopped naming a return portal for `sunwell_catacombs`.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

let playerPosition: { x: number; z: number } | null = { x: 0, z: 6 }

vi.mock('@engine/0-foundation/foundation/KeybindingStore', () => ({
  isActionBindingActive: () => true,
}))

import {
  DungeonPortalInteraction,
  type DungeonPortalResultPayload,
} from '../../../../client/src/4-runtime/ui/DungeonPortalInteraction'

interface Harness {
  interaction: DungeonPortalInteraction
  send: ReturnType<typeof vi.fn>
  notify: ReturnType<typeof vi.fn>
  setMap: (map: string | null) => void
  emitResult: (payload: DungeonPortalResultPayload) => void
  emitGameStart: () => void
}

function createHarness(): Harness {
  let map: string | null = 'sunwell_catacombs'
  let resultListener: ((payload: DungeonPortalResultPayload) => void) | null = null
  let gameStartListener: (() => void) | null = null
  const send = vi.fn()
  const notify = vi.fn()

  const interaction = new DungeonPortalInteraction({
    getSessionMap: () => map,
    isConnected: () => true,
    isInGame: () => true,
    getLocalPlayerXZ: () => playerPosition,
    sendEnterDungeonPortal: send,
    notify,
    subscribePortalResult: (cb) => {
      resultListener = cb
      return () => {
        resultListener = null
      }
    },
    subscribeGameStart: (cb) => {
      gameStartListener = cb
      return () => {
        gameStartListener = null
      }
    },
  })

  return {
    interaction,
    send,
    notify,
    setMap: (next) => {
      map = next
    },
    emitResult: (payload) => resultListener?.(payload),
    emitGameStart: () => gameStartListener?.(),
  }
}

function pressInteract(): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'e', cancelable: true, bubbles: true })
  window.dispatchEvent(event)
  return event
}

describe('DungeonPortalInteraction', () => {
  let harness: Harness

  beforeEach(() => {
    playerPosition = { x: 0, z: 6 }
    harness = createHarness()
  })

  afterEach(() => {
    harness.interaction.dispose()
  })

  it('sends the return portal when the player is inside its radius', () => {
    const event = pressInteract()

    expect(harness.send).toHaveBeenCalledWith('portal_sunwell_catacombs_return')
    expect(event.defaultPrevented).toBe(true)
  })

  it('sends the entry portal in the hub and the overworld', () => {
    // The hub runs the same server map as the frontier under mode `ffa`, so a
    // handler that keyed off the game mode would leave the hub with no portal.
    playerPosition = { x: 193, z: 113 }
    harness.setMap('aurelia_hub')

    const event = pressInteract()

    expect(harness.send).toHaveBeenCalledWith('portal_sunwell_catacombs_test')
    expect(event.defaultPrevented).toBe(true)
  })

  it('sends the entry portal on the frontier map too', () => {
    playerPosition = { x: 193, z: 113 }
    harness.setMap('aurelia_frontier')

    pressInteract()

    expect(harness.send).toHaveBeenCalledWith('portal_sunwell_catacombs_test')
  })

  it('does nothing when the player has walked out of range', () => {
    playerPosition = { x: 50, z: 50 }

    pressInteract()

    expect(harness.send).not.toHaveBeenCalled()
  })

  it('swallows a second press while a transfer is in flight, then re-arms on GAME_START', () => {
    pressInteract()
    pressInteract()
    expect(harness.send).toHaveBeenCalledTimes(1)

    harness.emitResult({ ok: true, portalId: 'portal_sunwell_catacombs_return' })
    pressInteract()
    expect(harness.send).toHaveBeenCalledTimes(1)

    harness.emitGameStart()
    pressInteract()
    expect(harness.send).toHaveBeenCalledTimes(2)
  })

  it('re-arms immediately when the server refuses the transfer', () => {
    pressInteract()
    harness.emitResult({
      ok: false,
      portalId: 'portal_sunwell_catacombs_return',
      message: 'You are not close enough to that portal.',
    })

    pressInteract()

    expect(harness.send).toHaveBeenCalledTimes(2)
    expect(harness.notify).toHaveBeenCalledWith('You are not close enough to that portal.', 3)
  })
})