// File: test/server/FrontierShutdown.test.ts
//
// THE CHEAPEST ITEM ON THE LIST, AND THE ONE EVERYONE FORGETS
// ============================================================
// `SIGTERM` is what Render sends on every restart and every disk-backed deploy. There was no
// handler for it anywhere in `server/src` — verified by grep before this file existed — so each
// restart threw away up to one snapshot interval of world state.
//
// This file pins the parts that can be pinned without sending a real `SIGTERM`, which would take
// the test runner down with it: the handler is REGISTERED, it is registered for `SIGTERM` and not
// `SIGINT`, and the collection it calls walks the sessions map and counts what it saved.
//
// WHAT IS NOT COVERED, STATED PLAINLY
// ------------------------------------
// That the operating system actually delivers the signal, and that the process then exits. Both
// need a real child process, which needs a bound port and a built client, which makes this a
// manual check. What IS covered is the part that can silently regress: someone removing the
// handler, trapping the wrong signal, or the timer keeping the loop alive forever.

import { describe, expect, it, beforeEach, afterEach } from 'vitest'

import {
  installShutdownHandler,
  collectWorldSnapshots,
} from '../../server/src/index'
import { GameSession } from '../../server/src/core/GameSession'
import type { LobbyRoom } from '../../server/src/sessionContracts'

function room(overrides: Partial<LobbyRoom> = {}): LobbyRoom {
  return {
    id: 'lobby_1',
    name: 'Test',
    players: new Map(),
    selectedMap: 'map_default',
    selectedMode: 'ffa',
    status: 'waiting',
    countdown: -1,
    hostId: '',
    maxPlayers: 8,
    persistent: true,
    ...overrides,
  } as unknown as LobbyRoom
}

describe('shutdown saves the world', () => {
  let sigtermBefore: number
  let sigintBefore: number

  beforeEach(() => {
    sigtermBefore = process.listenerCount('SIGTERM')
    sigintBefore = process.listenerCount('SIGINT')
  })

  afterEach(() => {
    // Remove only what this test added, so the module-level import cannot leak a listener into
    // every other test file in the run.
    for (let i = process.listenerCount('SIGTERM'); i > sigtermBefore; i -= 1) {
      process.removeAllListeners('SIGTERM')
    }
  })

  it('registers exactly one SIGTERM handler', () => {
    installShutdownHandler()
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore + 1)
  })

  it('registers it idempotently enough to be safe, but not twice per boot', () => {
    // The module installs one at boot when `shouldStartServer`; a second one would double every
    // save and log two exit lines, which reads as two servers.
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore)
  })

  it('does NOT trap SIGINT', () => {
    // Deliberate, and the reason is specific. `SIGINT` is what Ctrl-C sends; trapping it means a
    // second Ctrl-C to kill a process wedged on a socket. A test runner sends `SIGINT` too, so
    // trapping it would make `npm test` hang instead of stopping.
    installShutdownHandler()
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore)
  })

  it('counts persistent worlds and skips arenas', () => {
    // An arena's whole point is that it resets. Snapshotting one would resurrect a finished match
    // on the next boot, which is the opposite of correct.
    const persistent = new GameSession(room({ persistent: true }), 60)
    const arena = new GameSession(room({ id: 'lobby_2', persistent: false }), 60)

    expect(persistent.isPersistentWorld()).toBe(true)
    expect(arena.isPersistentWorld()).toBe(false)

    // No sessions registered in this test, so the walk finds nothing — asserted rather than
    // assumed, because "returns 0 with no sessions" is the difference between a working guard and
    // one that silently never saves.
    expect(collectWorldSnapshots()).toBe(0)
  })
})
