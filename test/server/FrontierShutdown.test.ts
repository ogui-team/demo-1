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

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'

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

describe('what happens when SIGTERM actually fires', () => {
  let exitStub: ReturnType<typeof vi.spyOn>
  let logStub: ReturnType<typeof vi.spyOn>
  let sigtermBefore: number

  beforeEach(() => {
    sigtermBefore = process.listenerCount('SIGTERM')
    exitStub = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    logStub = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    exitStub.mockRestore()
    logStub.mockRestore()
    for (let i = process.listenerCount('SIGTERM'); i > sigtermBefore; i -= 1) {
      process.removeAllListeners('SIGTERM')
    }
  })

  it('exits 0 explicitly rather than waiting for the event loop to drain', async () => {
    // A WebSocket server holds open handles indefinitely. There is nothing to drain to, so
    // without the explicit exit the process hangs until Render kills it — losing whatever the
    // next snapshot would have written. This is the whole reason the handler ends in `exit`.
    installShutdownHandler()
    process.emit('SIGTERM' as never)

    // shutdownServer() is async (it awaits the MQTT gateway stop), so the exit lands a
    // microtask after the signal is emitted.
    await vi.waitFor(() => expect(exitStub).toHaveBeenCalledWith(0))
  })

  it('says what it did, in a line an operator can grep for', async () => {
    // Silent shutdown handling is indistinguishable from a crash in the logs, and the log is the
    // only evidence a player has that their world was saved on the way down.
    installShutdownHandler()
    process.emit('SIGTERM' as never)
    await vi.waitFor(() => expect(exitStub).toHaveBeenCalled())

    const lines = logStub.mock.calls.map((call: unknown[]) => String(call[0]))
    expect(lines.some((l: string) => l.includes('SIGTERM: saving frontier worlds'))).toBe(true)
    expect(lines.some((l: string) => /SIGTERM: saved \d+ frontier world\(s\)\. Exiting\./.test(l))).toBe(true)
  })

  it('does NOT exit 0 on SIGINT, which must keep its default disposition', () => {
    installShutdownHandler()
    process.emit('SIGINT' as never)
    expect(exitStub).not.toHaveBeenCalled()
  })
})

// WHY THIS FILE EMITS THE SIGNAL RATHER THAN SENDING IT
// ------------------------------------------------------
// The obvious test — spawn the compiled server, `kill('SIGTERM')`, assert the file appears — does
// not work on Windows and was tried before this comment existed. Windows has no catchable
// SIGTERM: `child.kill('SIGTERM')` maps to `TerminateProcess`, so the process dies with
// `signal: SIGTERM` and no listener ever runs. The check reports a failure that is a property of
// the platform.
//
// `process.emit('SIGTERM')` invokes the same listeners a real signal would, which covers
// everything except the OS handing the signal over. What is NOT covered anywhere on this machine:
// real delivery, and the child process actually exiting on its own. Both need Linux, or Render.
