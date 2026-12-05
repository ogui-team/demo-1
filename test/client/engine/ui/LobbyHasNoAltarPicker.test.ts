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
import type { LobbyState } from '../../../../client/src/3-network/network/MultiplayerClient'

/**
 * The Aurelia lobby is not a character-creation screen.
 *
 * THE BUG
 * -------
 * The lobby rendered a "TROPICAL HORROR SELECTION SUITE": three altar cards (Ravager,
 * Shaman, Stalker), each with its own HP / mana / damage / weapon loadout, each clickable
 * to re-pick the player's class. Two things were wrong with it at once.
 *
 * 1. IT OFFERED A SECOND, COMPETING CHARACTER SHEET. A player had already built a
 *    character on the character screen — class, 15 attribute points, name, gender — and
 *    that sheet is what the server spawns them from. The altar cards sat underneath it
 *    showing different numbers, so the lobby asked the player to re-choose something they
 *    had already chosen and implied the answer mattered.
 *
 * 2. IT WAS THE WRONG SETTING ENTIRELY. A horror-movie altar picker on a jungle
 *    frontier's lobby, directly under the `aurelia_frontier` map banner, is a card that
 *    does not belong on this screen.
 *
 * WHAT THE FIX DID, AND WHY IT IS NOT SIMPLY "DELETE THE DIV"
 * ---------------------------------------------------------
 * Only the PICKER was removed. The altar `archetypeId` still exists and still decides
 * avatar APPEARANCE — `bootstrapClientRuntime.applyLocalArchetypeSelection` seeds it at
 * boot and `createPlayerState` falls back to it for a reconnect arriving without one, so
 * deleting the id outright would strip every player of their look. That is why these
 * tests assert the ABSENCE of the picker and the PRESENCE of the sheet, rather than the
 * altar type being gone from the module.
 *
 * WHY THIS NEEDS A TEST RATHER THAN A REVIEW
 * -----------------------------------------
 * The picker was reached through a `[data-archetypeId]` branch in the click router that
 * matched ANY element carrying that attribute — not the altar cards specifically. Removing
 * the cards left the branch matching nothing, which is §3's shape one level down: the
 * dispatch logic still reads correctly, so a future card carrying that attribute would
 * silently re-wire a class picker nobody remembers building.
 */

class FakeClient {
  playerId = 'player1'
  private listeners = new Map<string, Set<Function>>()
  lastLobbyState: LobbyState | null = null
  disconnected = false

  on(event: string, callback: Function): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)?.add(callback)
  }
  off(event: string, callback: Function): void { this.listeners.get(event)?.delete(callback) }
  emit(event: string, data: unknown): void { this.listeners.get(event)?.forEach((cb) => cb(data)) }
  getLastLobbyState(): LobbyState | null { return this.lastLobbyState }
  async fetchServers(): Promise<[]> { return [] }
  joinRoom(): void {}
  hostRoom(): void {}
  setReady(): void {}
  sendLobbyAction(): void {}
  disconnect(): void { this.disconnected = true }
}

/** Drives the browser into the lobby screen with a realistic lobby state. */
const renderLobby = (browser: ServerBrowser, client: FakeClient): void => {
  client.emit('connected', { playerId: 'player1', roomId: 'room1', hosted: true })
  client.emit('lobby_update', {
    roomId: 'room1',
    players: [{ id: 'player1', name: 'Ranger', ping: 0, ready: false, isHost: true, archetypeId: 'ravager' }],
    selectedMap: 'aurelia_frontier',
    selectedMode: 'ffa',
    status: 'waiting',
    countdown: 0,
    maxPlayers: 16,
    killLimit: 10,
    roundDurationSec: 180,
  } as unknown as LobbyState)
}

describe('the Aurelia lobby shows a character, not an altar picker', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    window.localStorage.clear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    // `ServerBrowser` owns a 5s refresh poll, so a live interval makes `runAllTimers`
    // spin until Vitest aborts — and that abort masks whatever assertion actually
    // failed. Discard instead of executing.
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('renders no altar cards and nothing that can still re-pick a class', () => {
    const client = new FakeClient()
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      client as any,
    )

    renderLobby(browser, client)

    const html = document.body.innerHTML
    expect(html).not.toMatch(/TROPICAL HORROR SELECTION SUITE/i)
    expect(html).not.toMatch(/ALTAR BASE/i)
    expect(html).not.toMatch(/select_archetype/i)

    // The stronger claim: nothing in the lobby can re-pick a class. The router matched on
    // the ATTRIBUTE, not on a known action, so the attribute check is what proves the door
    // is actually shut rather than merely unlabelled.
    expect(document.querySelectorAll('[data-archetype-id]')).toHaveLength(0)

    browser.destroy()
  })

  it('reports the saved character sheet rather than an altar table', () => {
    window.localStorage.setItem('aurelia.frontier.profile', JSON.stringify({
      name: 'Ranger',
      archetypeId: 'ranger',
      allocation: { strength: 8, dexterity: 22, vitality: 14, energy: 12 },
      gender: 'neutral',
      hardcore: false,
      jobId: 'ranger',
    }))

    const client = new FakeClient()
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      client as any,
    )

    renderLobby(browser, client)

    const text = document.body.textContent ?? ''
    // The sheet's own class and the player's name — the two things that used to be
    // invisible in this lobby behind three altar cards.
    expect(text).toMatch(/YOUR CHARACTER/i)
    expect(text).toMatch(/Ranger/)

    browser.destroy()
  })

  it('says so plainly when there is no character, instead of showing a default as yours', () => {
    const client = new FakeClient()
    const browser = new ServerBrowser(
      { httpUrl: 'http://localhost:8080', wsUrl: 'ws://localhost:8080' },
      client as any,
    )

    renderLobby(browser, client)

    const text = document.body.textContent ?? ''
    expect(text).toMatch(/NO CHARACTER SAVED/i)
    // The tell from the original bug: a number presented as the player's own.
    expect(text).not.toMatch(/HP 165/)

    browser.destroy()
  })
})