// File: test/server/SessionIdleUnload.test.ts
//
// THE IDLE-UNLOAD SWEEP, AND THE CASE IT MUST NEVER GET WRONG
// =============================================================
// `RoomCapacity.PERSISTENT_WORLD_IDLE_UNLOAD_MS` (6 h) was a number with a docblock and no
// production consumer: a repo-wide search found its definition, a comment in
// `LobbyManager.pruneDisconnectedRooms` that described a bound the code did not provide, and
// a test asserting its magnitude. An empty frontier's session ticked at 60 Hz until the
// process recycled it — a policy written down and never called, which is the one shape this
// repository keeps paying for.
//
// This file exercises the REAL call path: a REAL `GameSession`, stopped through its OWN
// `stop()`, by the REAL sweep timer. Not a helper two frames away from the policy, and not
// a mock standing in for a session — a mock would have proved that a mock gets stopped.
//
// THE CASE THIS FILE EXISTS FOR
// -----------------------------
// A world with a PLAYER in it is never unloaded for idleness, no matter how long it has
// been idle. That is the case with the worst failure mode: a sweep that gets it wrong
// tears down a world somebody is standing in, and the symptom is a player whose world
// vanished under them with no error anywhere. The tests below make it fail loudly by
// planting the defect (see the report), not by asserting that a boolean is false.
//
// THE CLOCK IS A POLL, AND THE POLL IS THE DOCUMENTED RESOLUTION
// --------------------------------------------------------------
// "Empty" is measured from the first sweep that SEES the world empty, so the idle clock
// can start up to one sweep interval early. The tests below use a one-hour timeout and a
// one-second interval, so the error they tolerate is 0.03% of the promise — and every
// case that depends on the clock's anchor says so.

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve, relative, sep } from 'node:path'
import { WebSocket } from 'ws'

import { GameSession } from '../../server/src/core/GameSession'
import { LobbyManager } from '../../server/src/system/LobbyManager'
import {
  DEFAULT_IDLE_SWEEP_INTERVAL_MS,
  IDLE_SWEEP_INTERVAL_ENV_VAR,
  IDLE_UNLOAD_ENV_VAR,
  MIN_IDLE_SWEEP_INTERVAL_MS,
  SessionLifecycle,
  resolveIdleSweepIntervalMs,
  resolveIdleUnloadMs,
  type IdleUnloadCandidate,
} from '../../server/src/session/sessionLifecycle'
import { PERSISTENT_WORLD_IDLE_UNLOAD_MS } from '../../server/src/system/RoomCapacity'
import type { LobbyRoom } from '../../server/src/sessionContracts'

const REPO_ROOT = resolve(__dirname, '../..')
const HOUR = 60 * 60 * 1000

function room(id: string, persistent = true): LobbyRoom {
  return {
    id,
    name: 'Vale',
    players: new Map(),
    selectedMap: 'map_default',
    selectedMode: 'ffa',
    status: 'in_game',
    countdown: -1,
    hostId: '',
    maxPlayers: 8,
    killLimit: 10,
    roundDurationSec: 60,
    persistent,
    spawnPoints: [{ x: 0, y: 1, z: 0 }],
    stagedWorldObjects: new Map(),
    botCount: 0,
  } as unknown as LobbyRoom
}

function fakeWs(): WebSocket {
  return { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket
}

/** The session's tick count, as the snapshot diagnostics report it. */
function tickOf(session: GameSession): number {
  return (session.getNetworkDiagnostics() as { tick: number }).tick
}

/**
 * The vote tally in the last `LOBBY_UPDATE` this socket was sent.
 *
 * Read off the wire on purpose: the wire is what a client sees, and a test that reached
 * into the lobby's private map would be asserting the shape of the implementation rather
 * than the behaviour. Throws when there is no update at all, so a lobby that stopped
 * broadcasting cannot pass this as "no votes".
 */
function lobbyVotes(ws: WebSocket): Record<string, number> {
  const send = ws.send as unknown as { mock: { calls: unknown[][] } }
  const last = send.mock.calls[send.mock.calls.length - 1]
  if (!last) throw new Error('the socket was never sent a lobby update')
  const payload = JSON.parse(String(last[0])) as { lobby?: { votes?: Record<string, number> } }
  return payload.lobby?.votes ?? {}
}

describe('the idle-unload policy', () => {
  let clock = 0
  let lifecycle: SessionLifecycle
  let unloadedByPolicy: string[]

  beforeEach(() => {
    // Fake timers so the sweep's own interval cannot fire behind a test's back, and so
    // `Date.now()` is under the test's control. The policy tests drive the clock by hand
    // through the injected `now`, which is what makes the idle arithmetic exact.
    vi.useFakeTimers()
    clock = 0
    unloadedByPolicy = []
    lifecycle = new SessionLifecycle({
      idleUnloadMs: HOUR,
      sweepIntervalMs: 1000,
      now: () => clock,
      onUnload: (sessionId) => unloadedByPolicy.push(sessionId),
      log: () => undefined,
    })
  })

  afterEach(() => {
    lifecycle.stop()
    vi.useRealTimers()
  })

  it('stops a persistent world that has been empty for the whole timeout', () => {
    const session = new GameSession(room('lobby_idle'), 60)
    const stopSpy = vi.spyOn(session, 'stop')
    lifecycle.register(session)

    // One second short of the timeout: not yet.
    clock = HOUR - 1
    expect(lifecycle.sweep()).toEqual([])
    expect(stopSpy).not.toHaveBeenCalled()

    // And the timeout itself: gone.
    clock = HOUR
    expect(lifecycle.sweep()).toEqual(['lobby_idle'])
    expect(stopSpy).toHaveBeenCalledTimes(1)
  })

  it('tells its owner which world it unloaded', () => {
    // The owner of the session map has to drop the entry, and the lobby has to be told
    // that the world under a room is gone. Neither is the policy's business, so the
    // policy REPORTS rather than guesses.
    const session = new GameSession(room('lobby_reported'), 60)
    lifecycle.register(session)

    clock = HOUR
    lifecycle.sweep()

    expect(unloadedByPolicy).toEqual(['lobby_reported'])
  })

  it('never unloads an ordinary round room, however empty it is', () => {
    // A match is stopped by the disconnect handler the moment its last player leaves.
    // The idle policy is about WORLDS, and a policy that also unloaded arenas would race
    // that path.
    const arena = new GameSession(room('lobby_arena', false), 60)
    const stopSpy = vi.spyOn(arena, 'stop')
    lifecycle.register(arena)

    clock = 100 * HOUR
    expect(lifecycle.sweep()).toEqual([])
    expect(stopSpy).not.toHaveBeenCalled()
    expect(lifecycle.trackedSessionIds).toContain('lobby_arena')
  })

  it('counts the idle time from when the world became empty, not from when it was created', () => {
    // A frontier played for ten hours and then emptied is unloaded six hours after it
    // EMPTIED, not six hours after it was created. Anchoring the clock at creation would
    // make a long-lived world eligible for teardown the instant its last player left,
    // which is the opposite of what the six-hour number promises.
    const session = new GameSession(room('lobby_played'), 60)
    const ws = fakeWs()
    session.addPlayer(ws, 'p1', 'Vaelen')
    lifecycle.register(session)

    // Ten hours of play. The sweep sees it occupied and clears the idle clock.
    clock = 10 * HOUR
    expect(lifecycle.sweep()).toEqual([])

    // The player leaves, and the world is seen empty one sweep later.
    session.removePlayer(ws)
    clock = 10 * HOUR + 2
    expect(lifecycle.sweep()).toEqual([])

    // Fifty-nine minutes later it is still there: the clock started when it EMPTIED.
    clock = 10 * HOUR + 2 + 59 * 60 * 1000
    expect(lifecycle.sweep()).toEqual([])
    expect(session.getPlayerCount()).toBe(0)

    // And an hour after that it is gone.
    clock = 10 * HOUR + 2 + 61 * 60 * 1000
    expect(lifecycle.sweep()).toEqual(['lobby_played'])
  })
})

describe('the case the policy must never get wrong', () => {
  let clock = 0
  let lifecycle: SessionLifecycle

  beforeEach(() => {
    vi.useFakeTimers()
    clock = 0
    lifecycle = new SessionLifecycle({
      idleUnloadMs: HOUR,
      sweepIntervalMs: 1000,
      now: () => clock,
      log: () => undefined,
    })
  })

  afterEach(() => {
    lifecycle.stop()
    vi.useRealTimers()
  })

  it('does NOT unload a world that has a player in it, however long it has been idle', () => {
    // THE CASE. A world somebody is standing in is not idle, and no amount of waiting
    // makes it idle. If the sweep ever tears this down, a player loses their world with
    // no error anywhere — so the guard is the first thing checked and the last thing
    // relaxed.
    //
    // THE STRONG FORM, and the one that matters: the world's idle clock says it has been
    // empty for ages, and it is stale by every measure the policy has — and there is a
    // player in it. A sweep that measured "how long has this world been empty" and
    // stopped there would tear it down.
    const session = new GameSession(room('lobby_busy'), 60)
    const ws = fakeWs()
    lifecycle.register(session)

    // Empty long enough that the clock has something to say.
    clock = 30 * 60 * 1000
    expect(lifecycle.sweep()).toEqual([])

    // And then somebody walks in.
    session.addPlayer(ws, 'p1', 'Vaelen')
    expect(session.getPlayerCount()).toBe(1)

    const stopSpy = vi.spyOn(session, 'stop')

    // A hundred hours. The idle clock still says "empty since zero" — a hundred hours of
    // it — and the world must not be unloaded, because somebody is standing in it.
    clock = 100 * HOUR
    expect(lifecycle.sweep()).toEqual([])
    expect(stopSpy).not.toHaveBeenCalled()
    expect(lifecycle.isIdleUnloadEligible('lobby_busy')).toBe(false)

    // The world is still there, still holding its player, and still tracked.
    expect(lifecycle.trackedSessionIds).toContain('lobby_busy')
    expect(session.getPlayerCount()).toBe(1)
  })

  it('does NOT unload a world that has been occupied since it was created', () => {
    // The simple form of the same case: a world somebody never left. There is no stale
    // clock to argue about here — the world simply has a player in it.
    const session = new GameSession(room('lobby_never_left'), 60)
    const ws = fakeWs()
    session.addPlayer(ws, 'p1', 'Vaelen')
    expect(session.getPlayerCount()).toBe(1)

    const stopSpy = vi.spyOn(session, 'stop')
    lifecycle.register(session)

    clock = 100 * HOUR
    expect(lifecycle.sweep()).toEqual([])
    expect(stopSpy).not.toHaveBeenCalled()
    expect(lifecycle.trackedSessionIds).toContain('lobby_never_left')
  })

  it('clears the idle clock while the world is occupied, and starts it again when it empties', () => {
    // The clock is not a birthdate. A world that was occupied an hour ago and is empty
    // now is idle from NOW, not from an hour ago.
    const session = new GameSession(room('lobby_reclocked'), 60)
    const ws = fakeWs()
    session.addPlayer(ws, 'p1', 'Vaelen')
    lifecycle.register(session)

    clock = 30 * 60 * 1000
    lifecycle.sweep()

    session.removePlayer(ws)
    clock = 31 * 60 * 1000
    lifecycle.sweep()

    // Thirty minutes after it emptied: still there.
    clock = 31 * 60 * 1000 + 30 * 60 * 1000
    expect(lifecycle.sweep()).toEqual([])
  })

  it('starts the idle clock again when a world that was empty is occupied and empties a second time', () => {
    // The clock is CLEARED while the world is occupied, not merely paused. A world that
    // was empty, then busy, then empty again is idle from the SECOND empty period — and
    // a clock that survived the busy period would measure the world as an hour and a
    // quarter stale, and unload a world that had only just emptied.
    //
    // This is the case that makes the clear load-bearing: without it, the world below
    // is gone at 75 minutes instead of at 91.
    const session = new GameSession(room('lobby_second_empty'), 60)
    const ws = fakeWs()
    lifecycle.register(session)

    // Empty: the clock starts.
    clock = 10 * 60 * 1000
    expect(lifecycle.sweep()).toEqual([])

    // Occupied. The clock is cleared.
    session.addPlayer(ws, 'p1', 'Vaelen')
    clock = 20 * 60 * 1000
    expect(lifecycle.sweep()).toEqual([])

    // And empty again — a second empty period, measured from here.
    session.removePlayer(ws)
    clock = 30 * 60 * 1000
    expect(lifecycle.sweep()).toEqual([])

    // Forty-five minutes into the SECOND empty period: still there. Measured from the
    // FIRST one it would be an hour and a quarter old, and gone.
    clock = 75 * 60 * 1000
    expect(lifecycle.sweep()).toEqual([])

    // An hour into the second empty period: gone.
    clock = 91 * 60 * 1000
    expect(lifecycle.sweep()).toEqual(['lobby_second_empty'])
  })
})

describe('the sweep is wired and ticked', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('unloads the world on its own timer, with nobody calling the sweep by hand', () => {
    // "Constructed" is not "wired", and "wired" is not "ticked". Registering a world is
    // not enough: the timer has to be RUNNING, and the timer has to be the thing that
    // unloads it. This case calls no sweep method at all — it only advances the clock.
    const lifecycle = new SessionLifecycle({
      idleUnloadMs: HOUR,
      sweepIntervalMs: 1000,
      now: () => Date.now(),
      log: () => undefined,
    })
    const session = new GameSession(room('lobby_ticked'), 60)
    const stopSpy = vi.spyOn(session, 'stop')

    lifecycle.register(session)
    expect(lifecycle.isRunning).toBe(true)

    vi.advanceTimersByTime(HOUR + 1000)

    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(lifecycle.trackedSessionIds).not.toContain('lobby_ticked')
    lifecycle.stop()
  })

  it('the world really stops ticking — the tick counter freezes', () => {
    // The observable consequence, on the real session: a world that is still ticking has
    // a rising tick count, and a world that has been unloaded does not. This is the
    // difference between "the sweep called stop()" and "the world stopped".
    //
    // The timeout is a second rather than an hour here, because a session that ticks at
    // 60 Hz for an hour of FAKE time is 216,000 real ticks, and a test that takes two
    // minutes to prove a stop is a test nobody runs. The policy is the same policy.
    const lifecycle = new SessionLifecycle({
      idleUnloadMs: 1000,
      sweepIntervalMs: 1000,
      now: () => Date.now(),
      log: () => undefined,
    })
    const session = new GameSession(room('lobby_freezes'), 60)
    session.start()

    vi.advanceTimersByTime(200)
    const tickWhileRunning = tickOf(session)
    expect(tickWhileRunning).toBeGreaterThan(0)

    lifecycle.register(session)
    vi.advanceTimersByTime(2000)
    const tickAfterUnload = tickOf(session)

    vi.advanceTimersByTime(500)
    expect(tickOf(session)).toBe(tickAfterUnload)

    lifecycle.stop()
    session.stop()
  })

  it('knows which worlds it is tracking', () => {
    const lifecycle = new SessionLifecycle({
      idleUnloadMs: HOUR,
      sweepIntervalMs: 1000,
      now: () => Date.now(),
      log: () => undefined,
    })
    const first = new GameSession(room('lobby_one'), 60)
    const second = new GameSession(room('lobby_two'), 60)

    lifecycle.register(first)
    lifecycle.register(second)
    expect(lifecycle.trackedSessionIds.sort()).toEqual(['lobby_one', 'lobby_two'])

    // Unregistering is what a session does when it stops for any reason.
    lifecycle.unregister('lobby_one')
    expect(lifecycle.trackedSessionIds).toEqual(['lobby_two'])

    lifecycle.stop()
  })
})

describe('the timeout is env-tunable', () => {
  it('reads the timeout from the environment', () => {
    const resolved = resolveIdleUnloadMs({ [IDLE_UNLOAD_ENV_VAR]: '900000' })
    expect(resolved.ms).toBe(900000)
    expect(resolved.warning).toBeNull()
  })

  it('falls back to the documented default when the environment says nothing', () => {
    const resolved = resolveIdleUnloadMs({})
    expect(resolved.ms).toBe(PERSISTENT_WORLD_IDLE_UNLOAD_MS)
    expect(resolved.warning).toBeNull()
  })

  it('refuses a value that is not a number, and says so', () => {
    // A typo in a deploy manifest must not turn a six-hour policy into a six-second one,
    // and it must not turn it off either. Both read exactly like a working configuration
    // from the outside, so the fallback is announced.
    const resolved = resolveIdleUnloadMs({ [IDLE_UNLOAD_ENV_VAR]: 'six hours' })
    expect(resolved.ms).toBe(PERSISTENT_WORLD_IDLE_UNLOAD_MS)
    expect(resolved.warning).toContain(IDLE_UNLOAD_ENV_VAR)
  })

  it('refuses a negative value, and says so', () => {
    const resolved = resolveIdleUnloadMs({ [IDLE_UNLOAD_ENV_VAR]: '-1' })
    expect(resolved.ms).toBe(PERSISTENT_WORLD_IDLE_UNLOAD_MS)
    expect(resolved.warning).toContain(IDLE_UNLOAD_ENV_VAR)
  })

  it('treats an empty value as an absent one rather than as zero', () => {
    // `PERSISTENT_WORLD_IDLE_UNLOAD_MS=` in a systemd unit is an unset variable with an
    // `=` after it, and `Number('')` is 0 — which would silently DISABLE the policy.
    const resolved = resolveIdleUnloadMs({ [IDLE_UNLOAD_ENV_VAR]: '' })
    expect(resolved.ms).toBe(PERSISTENT_WORLD_IDLE_UNLOAD_MS)
    expect(resolved.warning).toBeNull()
  })

  it('treats zero as "never unload", and says so', () => {
    const resolved = resolveIdleUnloadMs({ [IDLE_UNLOAD_ENV_VAR]: '0' })
    expect(resolved.ms).toBe(0)
    expect(resolved.warning).toBeNull()
  })

  it('clamps the sweep interval to its floor', () => {
    // A zero interval is a busy loop on a server whose whole problem is that it is
    // already too busy.
    const resolved = resolveIdleSweepIntervalMs({ [IDLE_SWEEP_INTERVAL_ENV_VAR]: '0' })
    expect(resolved.ms).toBe(MIN_IDLE_SWEEP_INTERVAL_MS)
    expect(resolved.warning).toContain(IDLE_SWEEP_INTERVAL_ENV_VAR)
  })

  it('defaults the sweep interval when the environment says nothing', () => {
    expect(resolveIdleSweepIntervalMs({}).ms).toBe(DEFAULT_IDLE_SWEEP_INTERVAL_MS)
  })

  it('a disabled policy never unloads anything', () => {
    const lifecycle = new SessionLifecycle({
      idleUnloadMs: 0,
      sweepIntervalMs: 1000,
      now: () => 0,
      log: () => undefined,
    })
    const session = new GameSession(room('lobby_disabled'), 60)
    const stopSpy = vi.spyOn(session, 'stop')
    lifecycle.register(session)

    expect(lifecycle.isIdleUnloadEligible('lobby_disabled')).toBe(false)
    expect(lifecycle.sweep()).toEqual([])
    expect(stopSpy).not.toHaveBeenCalled()
    lifecycle.stop()
  })
})

describe('the room is put back into a startable shape', () => {
  it('a room whose world was unloaded is waiting again, not in_game', () => {
    // `status` is the gate the late-join path uses: the connection handler walks into
    // the late-join branch on `candidate.status === 'in_game'`, and in that branch it
    // looks the session up. A room left `in_game` after its world was unloaded would
    // send every arriving player down a path whose session is gone.
    const lobby = new LobbyManager()
    const room = lobby.createRoom({ persistent: true })
    room.status = 'in_game'

    lobby.onSessionUnloaded(room.id)

    expect(lobby.getRoom(room.id)?.status).toBe('waiting')
    expect(lobby.getRoom(room.id)?.countdown).toBe(-1)
  })

  it('the room survives the unload — a frontier is a place', () => {
    // The id is what the saved world is filed under
    // (`server/data/worlds/lobby_N.json`), so deleting the room would lose the id and
    // the saved world with it.
    const lobby = new LobbyManager()
    const room = lobby.createRoom({ persistent: true })
    room.status = 'in_game'

    lobby.onSessionUnloaded(room.id)

    expect(lobby.getRoom(room.id)).toBeDefined()
  })

  it('drops the votes of the world that went away', () => {
    // A stale tally would be read by the next match start and could put the room on a
    // map nobody voted for.
    //
    // The tally is read off the WIRE rather than off the lobby's private map, because
    // the wire is what a client sees — and because a test that reached into a private
    // field would be asserting the shape of the implementation rather than the
    // behaviour.
    const lobby = new LobbyManager()
    const room = lobby.createRoom({ persistent: true })
    const ws = fakeWs()
    lobby.joinRoom(ws, room.id, 'p1', 'Vaelen')
    lobby.handleLobbyAction(ws, 'MAP_VOTE', { mapId: 'forest_arena' })

    expect(lobbyVotes(ws)).toEqual({ forest_arena: 1 })

    room.status = 'in_game'
    lobby.onSessionUnloaded(room.id)

    expect(lobbyVotes(ws)).toEqual({})
  })
})

describe('the hookup the request asks for', () => {
  const GAME_SESSION = 'server/src/core/GameSession.ts'

  it('the real session satisfies the policy\'s shape, so the hookup will compile', () => {
    // The hookup in `GameSession` is a LEAD-ONLY request, and a request whose target
    // does not type-check is a request that comes back. This is that check, as a
    // runtime assertion: the real `GameSession` IS an `IdleUnloadCandidate`.
    const session = new GameSession(room('lobby_shape'), 60)
    const candidate: IdleUnloadCandidate = session

    expect(candidate.sessionId).toBe('lobby_shape')
    expect(candidate.isPersistentWorld()).toBe(true)
    expect(candidate.getPlayerCount()).toBe(0)
    expect(typeof candidate.stop).toBe('function')
  })

  it('when the hookup lands, it registers on construction and unregisters on stop', () => {
    // ARMED, NOT FIRED: the hookup is an open request, so this cannot fail today. It is
    // here so that the hookup cannot land WRONG: a `register(this)` in the constructor
    // and an `unregister(this.sessionId)` in `stop()` are the two halves, and a half
    // applied hookup is a session that is either never tracked (the policy does
    // nothing) or tracked forever (the policy unloads a session that was stopped for
    // another reason an hour ago).
    //
    // The scan PROVES IT MATCHED: the region below is the `GameSession` class, and the
    // test asserts it is there before it looks for the hookup inside it. A guard that
    // scans a file that moved would otherwise pass on any input whatsoever.
    const text = readFileSync(resolve(REPO_ROOT, GAME_SESSION), 'utf8')
    expect(text, `${GAME_SESSION} no longer contains the GameSession class`).toContain('export class GameSession')

    if (!text.includes('sessionLifecycle')) {
      // The request has not been applied yet. Nothing to assert.
      return
    }

    expect(text).toMatch(/sessionLifecycle\.register\(\s*this\s*\)/)
    expect(text).toMatch(/sessionLifecycle\.unregister\(\s*this\.sessionId\s*\)/)
  })
})

describe('the timeout constant is read by production code', () => {
  /**
   * Every `.ts` file under `server/src`, as repository-relative paths.
   */
  function serverSources(dir: string): string[] {
    const out: string[] = []
    for (const entry of readdirSync(dir)) {
      const full = resolve(dir, entry)
      if (statSync(full).isDirectory()) {
        out.push(...serverSources(full))
      } else if (full.endsWith('.ts')) {
        out.push(relative(REPO_ROOT, full).split(sep).join('/'))
      }
    }
    return out;
  }

  const POLICY = 'server/src/session/sessionLifecycle.ts'
  const OWNER = 'server/src/system/RoomCapacity.ts'

  it('has a production consumer outside its own definition', () => {
    // The docblock in `RoomCapacity` used to say the constant was "NOT WIRED — read this
    // first", and it was RIGHT: nothing read it. This is the guard that says otherwise.
    //
    // It is a guard that PROVES IT MATCHED: the region it scans is asserted to be
    // non-empty and to contain the file that does the reading, so a scan that silently
    // matched nothing (a moved file, a renamed constant) fails instead of passing.
    const consumers = serverSources(resolve(REPO_ROOT, 'server/src')).filter((file) => {
      const text = readFileSync(resolve(REPO_ROOT, file), 'utf8')
      return text.includes('PERSISTENT_WORLD_IDLE_UNLOAD_MS')
    })

    expect(consumers.length).toBeGreaterThan(0)
    expect(consumers).toContain(POLICY)

    // And it is not only the file that DEFINES it: a constant that is only defined and
    // asserted about is a policy nobody is honouring.
    expect(consumers.filter((file) => file !== OWNER).length).toBeGreaterThan(0)
  })

  it('reads the number from its owner rather than restating it', () => {
    // MENTIONING the constant is not CONSUMING it. A file that declares its own copy
    // with the same name mentions it, and a scan that only looks for the name is a scan
    // that cannot tell a consumer from a second owner — and a second owner is exactly
    // how one number becomes two numbers that disagree.
    //
    // So this asserts the IMPORT, not the name: the policy takes the default from
    // `RoomCapacity`, the one place it is written down.
    const text = readFileSync(resolve(REPO_ROOT, POLICY), 'utf8')
    const importsIt = /import\s*\{[^}]*\bPERSISTENT_WORLD_IDLE_UNLOAD_MS\b[^}]*\}\s*from\s*['"][^'"]*RoomCapacity['"]/.test(text)

    expect(importsIt, `${POLICY} does not import PERSISTENT_WORLD_IDLE_UNLOAD_MS from its owner`).toBe(true)

    // And it does not declare a local copy of the same name.
    expect(/const\s+PERSISTENT_WORLD_IDLE_UNLOAD_MS\s*=/.test(text)).toBe(false)
  })
})
