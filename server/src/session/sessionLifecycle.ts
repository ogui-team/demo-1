// File: server/src/session/sessionLifecycle.ts
//
// THE IDLE-UNLOAD POLICY FOR A PERSISTENT WORLD
// ==============================================
// A frontier is a PLACE, not a match, and a place nobody is standing in still costs a full
// 60 Hz tick loop: every mob in every zone is simulated, every snapshot is assembled and
// broadcast-ready, and the process holds a session slot for as long as the world exists.
// A frontier that nobody ever returns to is therefore not free — it is the most expensive
// kind of session, running at full cost, producing nothing.
//
// `RoomCapacity.PERSISTENT_WORLD_IDLE_UNLOAD_MS` (6 h) is the number that was written down
// to bound that cost. UNTIL THIS FILE EXISTED it had no production consumer at all: a
// repo-wide search found its definition, a comment in `LobbyManager.pruneDisconnectedRooms`
// that described the bound it did not provide, and a test asserting its magnitude. The
// constant was a policy written down and never called — a correct answer to a question
// nobody asked, which is the one shape this repository keeps paying for.
//
// WHAT THIS MODULE OWNS
// ---------------------
// The DECISION to stop a session that has been empty for too long, and the CLOCK that
// measures "empty for too long". It does not own:
//
//   · the timeout's default value — `RoomCapacity` owns that, and this module IMPORTS it
//     rather than restating it, so there is one number and not two that can disagree;
//   · the lobby's answer to "is this room empty" — `LobbyManager.pruneDisconnectedRooms`
//     keeps that, because a socket sweep that also unloaded worlds would turn a two-line
//     rule into a lifecycle policy in the one function nobody expects it from;
//   · the teardown itself — `GameSession.stop()` does that, and this module calls it.
//
// WHERE THE SWEEP LIVES, AND WHY NOT IN THE LOBBY
// -------------------------------------------------
// A sweep has to be somewhere that runs on a clock, and the two candidates were "the lobby
// pruner" and "the session lifecycle". The lobby pruner is the wrong home for a specific
// reason, not a stylistic one: it answers ONE question — "is this room empty?" — and it
// answers it about ROOMS, whose emptiness is a fact about sockets. The idle timeout is a
// different question: "has this WORLD been nobody's for six hours?" A world is not a room.
// They usually agree and they are not the same fact: a room can be empty while its world is
// still being restored, and a world can be empty while the room still holds a queued player
// waiting for it to start. Wiring the timeout into the pruner would have made the pruner
// answer a question it was not asked, in a function whose contract is "drop the ghosts".
//
// The rule this module implements, in one line:
//
//     A PERSISTENT world with NO PLAYERS in it is stopped after the timeout.
//
// and the rule it must never break, in one line:
//
//     A world with a PLAYER in it is NEVER stopped for idleness, however long it has been.
//
// THE CLOCK, AND WHERE IT STARTS
// -------------------------------
// "Empty" is measured from the moment the world was observed EMPTY, not from the moment it
// was created. A frontier that was played for ten hours and then emptied is unloaded six
// hours after it emptied, not six hours after it was created — a frontier created at 09:00
// and played until 19:00 would otherwise be eligible for teardown the instant its last
// player left, which is the opposite of the promise the six-hour number makes.
//
// The observation is a POLL, not an event, and the poll interval bounds the error: a world
// that was occupied for a period shorter than one sweep interval can be mistaken for
// continuously empty, so its idle clock can start up to one interval early. The sweep
// interval is 60 s against a 6 h timeout, so the error is 0.03% of the promise. The
// alternative — an event, pushed by `addPlayer`/`removePlayer` — would need a hook in
// `GameSession`'s player path, and the payoff would be a third of a percent.
//
// WHAT IS DELIBERATELY NOT HERE
// -----------------------------
// · No timer inside `GameSession`. The session is the SUBJECT of the policy, not its owner.
// · No unload inside `LobbyManager`. The lobby keeps its one question.
// · No persistence. The world is already snapshotted to disk on a timer
//   (`snapshotFrontierWorld` in `index.ts`), so an idle-unloaded world comes back from its
//   last snapshot when the room is started again. Unloading loses the LIVE mob positions,
//   not the world.
//
// THE TWO PLACES THE POLICY IS WIRED IN, BOTH NAMED
// -------------------------------------------------
// A policy that is written and never called is a correct answer to a question nobody
// asked, so the two connections are written down here rather than left to be discovered:
//
//   1. `GameSession`'s constructor calls `sessionLifecycle.register(this)`, so a session is
//      tracked from the moment it exists — whichever code path created it, including the
//      admin restart path.
//   2. `index.ts` calls `sessionLifecycle.setOnUnload(...)`, because the owner of the
//      session map has to drop the entry of a world that has gone, and the lobby has to be
//      told that the room under it is a lobby again.
//
// Both are requests against files this module does not own; see the wave report.

import { PERSISTENT_WORLD_IDLE_UNLOAD_MS } from '../system/RoomCapacity';

/**
 * The environment variable that overrides the idle-unload timeout, in milliseconds.
 *
 * The SAME NAME as the constant it overrides, because an operator reading
 * `PERSISTENT_WORLD_IDLE_UNLOAD_MS` in a deploy manifest should not have to learn a second
 * spelling. `0` is a meaningful value and not an absence of one: it DISABLES the policy
 * (a world is then never unloaded for idleness), which is the old behaviour and is the
 * right thing to want on a box where worlds are cheap or an operator is debugging.
 */
export const IDLE_UNLOAD_ENV_VAR = 'PERSISTENT_WORLD_IDLE_UNLOAD_MS';

/**
 * The environment variable that overrides how often the sweep runs, in milliseconds.
 *
 * Separate from the timeout because they answer different questions: the timeout is a
 * POLICY ("how long may a world sit empty"), the interval is a MECHANISM ("how often do we
 * look"). Turning the interval down to 1 s on a box being diagnosed makes the policy fire
 * promptly; it does not make the policy shorter.
 */
export const IDLE_SWEEP_INTERVAL_ENV_VAR = 'PERSISTENT_WORLD_IDLE_SWEEP_MS';

/** How often the sweep runs when nothing says otherwise. */
export const DEFAULT_IDLE_SWEEP_INTERVAL_MS = 60_000;

/**
 * The floor on the sweep interval.
 *
 * A zero or negative interval is a busy loop: it would spin the sweep as fast as the
 * event loop allows, on a server whose whole problem is that it is already too busy. The
 * floor is one second — the sweep is cheap, but "cheap at 60 Hz" is still 60 times a second
 * of work for a policy that fires at most once per six hours.
 */
export const MIN_IDLE_SWEEP_INTERVAL_MS = 1_000;

/** The outcome of reading one env-tunable value. */
export interface ResolvedTimeout {
  /** The value to use, in milliseconds. */
  readonly ms: number;
  /**
   * What was wrong with the environment, in words, or null when nothing was.
   *
   * NOT a silent fallback. A typo in a deploy manifest must not quietly turn a six-hour
   * policy into a six-second one, and it must not quietly disable it either — both read
   * exactly like a working configuration from the outside. The warning is logged at
   * construction, so the operator sees it in the boot log rather than in a log line about
   * an unload six hours later.
   */
  readonly warning: string | null;
}

/**
 * Read the idle-unload timeout out of the environment.
 *
 * `fallback` is the documented default (`PERSISTENT_WORLD_IDLE_UNLOAD_MS`), so the constant
 * in `RoomCapacity` stays the ONE place the default is written down.
 */
export function resolveIdleUnloadMs(
  env: NodeJS.ProcessEnv = process.env,
  fallback: number = PERSISTENT_WORLD_IDLE_UNLOAD_MS,
): ResolvedTimeout {
  const raw = env[IDLE_UNLOAD_ENV_VAR];
  if (raw === undefined) return { ms: fallback, warning: null };
  const trimmed = raw.trim();
  // An empty value is an ABSENT value: `PERSISTENT_WORLD_IDLE_UNLOAD_MS=` in a systemd unit
  // is an unset variable that happens to have a `=` after it, and `Number('')` is 0 — which
  // would silently DISABLE the policy. Read as "not configured" instead.
  if (trimmed === '') return { ms: fallback, warning: null };

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return {
      ms: fallback,
      warning: `${IDLE_UNLOAD_ENV_VAR}="${raw}" is not a number; using the default of ${fallback} ms.`,
    };
  }
  if (parsed < 0) {
    return {
      ms: fallback,
      warning: `${IDLE_UNLOAD_ENV_VAR}="${raw}" is negative; using the default of ${fallback} ms.`,
    };
  }
  return { ms: Math.floor(parsed), warning: null };
}

/** Read the sweep interval out of the environment. */
export function resolveIdleSweepIntervalMs(
  env: NodeJS.ProcessEnv = process.env,
  fallback: number = DEFAULT_IDLE_SWEEP_INTERVAL_MS,
): ResolvedTimeout {
  const raw = env[IDLE_SWEEP_INTERVAL_ENV_VAR];
  if (raw === undefined) return { ms: fallback, warning: null };
  const trimmed = raw.trim();
  if (trimmed === '') return { ms: fallback, warning: null };

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return {
      ms: fallback,
      warning: `${IDLE_SWEEP_INTERVAL_ENV_VAR}="${raw}" is not a number; using the default of ${fallback} ms.`,
    };
  }
  if (parsed < 0) {
    return {
      ms: fallback,
      warning: `${IDLE_SWEEP_INTERVAL_ENV_VAR}="${raw}" is negative; using the default of ${fallback} ms.`,
    };
  }
  const floored = Math.floor(parsed);
  if (floored < MIN_IDLE_SWEEP_INTERVAL_MS) {
    return {
      ms: MIN_IDLE_SWEEP_INTERVAL_MS,
      warning: `${IDLE_SWEEP_INTERVAL_ENV_VAR}="${raw}" is below the ${MIN_IDLE_SWEEP_INTERVAL_MS} ms floor; using the floor.`,
    };
  }
  return { ms: floored, warning: null };
}

/**
 * The part of a session this policy needs.
 *
 * STRUCTURAL, not `GameSession`. The policy is about "a running world that could be
 * stopped", and naming the concrete class here would make the module untestable without
 * standing up a whole session — which is exactly how a policy ends up tested only through
 * a mock and never against the thing it is supposed to govern. `GameSession` satisfies
 * this shape already (`sessionId`, `isPersistentWorld()`, `getPlayerCount()`, `stop()`), so
 * the real session is what the real test drives.
 */
export interface IdleUnloadCandidate {
  readonly sessionId: string;
  /** Is this a WORLD rather than a match? A match is never idle-unloaded. */
  isPersistentWorld(): boolean;
  /** How many players are IN it right now. Zero is the only count that matters here. */
  getPlayerCount(): number;
  /** Stop it. This is `GameSession.stop()`: the one teardown path. */
  stop(): void;
}

/** How a `SessionLifecycle` is configured. */
export interface SessionLifecycleOptions {
  /** Override the idle timeout. Takes precedence over the environment. */
  idleUnloadMs?: number;
  /** Override the sweep interval. Takes precedence over the environment. */
  sweepIntervalMs?: number;
  /** Where the env-tunable values come from. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The clock. Defaults to `Date.now()`. */
  now?: () => number;
  /**
   * Called after a world has been unloaded, with its session id.
   *
   * The owner of the session map needs this: unloading a world stops the session, but the
   * session's ENTRY in the caller's map has to go with it, and the lobby has to be told
   * that the world under a room is no longer running. Neither of those is this module's
   * business — it does not own the map and it does not own the lobby.
   */
  onUnload?: (sessionId: string) => void;
  /** Where the policy's own lines go. Defaults to `console.log`. */
  log?: (message: string) => void;
}

/**
 * The idle-unload policy: which persistent worlds may be stopped, and when.
 *
 * The three states a tracked session can be in:
 *
 *   · OCCUPIED — it has a player in it. The idle clock does not run, and no amount of
 *     waiting makes it eligible. This is the case that must never be got wrong: a world
 *     with a player in it is a world somebody is playing in.
 *   · EMPTY — it has no players, and has not had them for less than the timeout. The clock
 *     runs; the world is left alone.
 *   · STALE — it has had no players for longer than the timeout. It is stopped.
 */
export class SessionLifecycle {
  private readonly sessions = new Map<string, IdleUnloadCandidate>();
  /**
   * When each tracked session was first observed EMPTY, or absent when it is occupied.
   *
   * The ABSENCE of an entry is the occupied state, which is why the sweep deletes the
   * entry when it sees a player rather than storing a second flag: one map, one meaning,
   * and no way for the two to disagree.
   */
  private readonly emptySince = new Map<string, number>();
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly timeoutMs: number;
  private readonly intervalMs: number;
  private onUnload: ((sessionId: string) => void) | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SessionLifecycleOptions = {}) {
    const env = options.env ?? process.env;
    this.now = options.now ?? (() => Date.now());
    this.log = options.log ?? ((message: string) => console.log(message));

    const idle = resolveIdleUnloadMs(env);
    const sweep = resolveIdleSweepIntervalMs(env);
    this.timeoutMs = options.idleUnloadMs ?? idle.ms;
    this.intervalMs = options.sweepIntervalMs ?? sweep.ms;
    this.onUnload = options.onUnload;

    // The warning is logged only when the ENVIRONMENT's value is the one in force. A test
    // (or a caller with an explicit override) that ignored the environment has not been
    // misconfigured, and a boot log full of warnings about a value that was never used is
    // a boot log nobody reads.
    if (options.idleUnloadMs === undefined && idle.warning) this.log(`[SessionLifecycle] ${idle.warning}`);
    if (options.sweepIntervalMs === undefined && sweep.warning) this.log(`[SessionLifecycle] ${sweep.warning}`);
  }

  /** The idle timeout in force, in milliseconds. `0` means the policy is disabled. */
  get idleUnloadMs(): number {
    return this.timeoutMs;
  }

  /** How often the sweep runs, in milliseconds. */
  get sweepIntervalMs(): number {
    return this.intervalMs;
  }

  /** Is the sweep's timer running? */
  get isRunning(): boolean {
    return this.timer !== null;
  }

  /** The ids of the sessions this policy is tracking. */
  get trackedSessionIds(): string[] {
    return Array.from(this.sessions.keys());
  }

  /**
   * Track a session.
   *
   * Called when a session is created, and the clock starts HERE if the world is empty from
   * the beginning — a world nobody ever joined is empty from its first moment, and waiting
   * for the first sweep to notice would add one interval to every world's life.
   */
  register(session: IdleUnloadCandidate): void {
    this.sessions.set(session.sessionId, session);
    if (session.getPlayerCount() > 0) {
      this.emptySince.delete(session.sessionId);
    } else {
      this.emptySince.set(session.sessionId, this.now());
    }

    // THE SWEEP STARTS ITSELF, on the first registration.
    //
    // The alternative is a separate `start()` call in the server's boot path, and a
    // separate `start()` call is a thing that can be forgotten: the policy would be
    // registered, documented, tested, and never run — which is the exact shape this module
    // exists to end. Starting here means the only way to have a tracked session is to have
    // a running sweep.
    this.start();
  }

  /**
   * Stop tracking a session.
   *
   * Called when a session is stopped for ANY reason — an idle unload, a host reusing the
   * room id, the admin restart, the disconnect handler closing an empty arena. Idempotent,
   * because two of those paths can fire for the same session and a policy that throws on
   * the second call would turn a teardown into a crash.
   */
  unregister(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.emptySince.delete(sessionId);
  }

  /** Replace the unload callback. */
  setOnUnload(onUnload: ((sessionId: string) => void) | undefined): void {
    this.onUnload = onUnload;
  }

  /**
   * Is this session eligible to be unloaded right now?
   *
   * THE DECISION, IN ONE PLACE. The sweep calls THIS, and a caller asking the same
   * question calls THIS. There is deliberately no second implementation of the rule: a
   * policy whose decision lives in two places is a policy whose two places can disagree,
   * and the one that disagrees is the one nobody is looking at.
   *
   * IT IS ASKED BEFORE THE CLOCK IS TOUCHED, and that ordering is what makes the
   * player-count check load-bearing rather than decorative. See `sweep()`.
   */
  isIdleUnloadEligible(sessionId: string, at: number = this.now()): boolean {
    // A disabled policy is not an "everything is eligible" policy. Zero means never.
    if (this.timeoutMs <= 0) return false;
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    // A MATCH is never idle-unloaded. The disconnect handler already stops an empty arena
    // the moment its last player leaves; a policy that also unloaded arenas would race it.
    if (!session.isPersistentWorld()) return false;
    // THE CASE THAT MUST NEVER BE GOT WRONG: somebody is in the world.
    //
    // Read HERE, and not only in the clock's bookkeeping, because the world may have been
    // occupied since the last sweep: its idle clock still says "empty since ages", and
    // the only thing that can refuse to unload it is this check.
    if (session.getPlayerCount() > 0) return false;
    const emptySince = this.emptySince.get(sessionId);
    if (emptySince === undefined) return false;
    return at - emptySince >= this.timeoutMs;
  }

  /**
   * Maintain one session's idle clock.
   *
   * The clock answers ONE question — "how long has this world been without anybody in
   * it?" — and it is NOT the unload decision. That is `isIdleUnloadEligible`, and the
   * sweep asks the decision FIRST.
   *
   * The anchor is the first sweep that SEES the world empty, which is the LATE end of
   * the possible range: the sweep cannot know when the world emptied, only that it is
   * empty, so "now" is the only honest answer. Late is the safe direction — the world
   * is never unloaded earlier than the timeout after it was last known to be occupied.
   */
  private updateIdleClock(sessionId: string, session: IdleUnloadCandidate, now: number): void {
    if (session.getPlayerCount() > 0) {
      // OCCUPIED: the clock does not run while somebody is in the world, and it is
      // CLEARED so that the next time the world empties the clock starts again from THAT
      // moment rather than from whenever it was last empty.
      this.emptySince.delete(sessionId);
      return;
    }
    if (!this.emptySince.has(sessionId)) {
      this.emptySince.set(sessionId, now);
    }
  }

  /**
   * Look at every tracked session and unload the stale ones.
   *
   * Returns the ids that were unloaded, in the order they were unloaded.
   */
  sweep(): string[] {
    // A disabled policy does nothing at all, and says so by doing nothing rather than by
    // unloading everything: `idleUnloadMs === 0` is the operator's way of saying "leave my
    // worlds alone", and reading it as "unload them now" would be the worst possible
    // reading of a zero.
    if (this.timeoutMs <= 0) return [];

    const now = this.now();
    const unloaded: string[] = [];

    // Deleting from a Map while iterating it is defined behaviour in JavaScript: an entry
    // removed during the iteration is simply not visited again. The entries removed here
    // are the ones being unloaded, so nothing is skipped by accident.
    for (const [sessionId, session] of this.sessions) {
      if (!session.isPersistentWorld()) continue;

      // THE DECISION IS ASKED FIRST, AND THE ORDER IS LOAD-BEARING.
      //
      // The decision sees the world as it is RIGHT NOW — before the clock has been
      // tidied up — so a world somebody has just walked back into still carries the idle
      // clock from the empty period before it. Refusing THAT world is the decision's
      // job, not something the clock's bookkeeping happens to have already prevented.
      //
      // Ask the other way round and the player-count guard stops being load-bearing: the
      // clock would have been cleared a moment earlier, and the guard would look
      // redundant — which is exactly how a guard that is protecting nothing gets
      // deleted by the next person who reads it.
      if (!this.isIdleUnloadEligible(sessionId, now)) {
        this.updateIdleClock(sessionId, session, now);
        continue;
      }

      // STALE. Unload it.
      //
      // The registry entry goes FIRST, so that a `stop()` that re-enters this module (the
      // session unregisters itself when it stops) cannot find a half-unloaded session and
      // unload it twice.
      const emptySince = this.emptySince.get(sessionId) ?? now;
      this.sessions.delete(sessionId);
      this.emptySince.delete(sessionId);
      session.stop();
      unloaded.push(sessionId);
      this.log(
        `[SessionLifecycle] Unloaded persistent world ${sessionId}: no players for ${Math.round((now - emptySince) / 1000)}s.`,
      );
      this.onUnload?.(sessionId);
    }

    return unloaded;
  }

  /**
   * Start the sweep timer. Idempotent.
   *
   * The timer is `unref`'d: a timer that holds the event loop open would stop the process
   * exiting on its own, which matters for `npm --prefix server run start` and for a test
   * that imports the server.
   */
  start(): void {
    if (this.timer) return;
    if (this.timeoutMs <= 0) {
      this.log('[SessionLifecycle] Idle unload is disabled (timeout 0); no sweep started.');
      return;
    }
    this.timer = setInterval(() => {
      this.sweep();
    }, this.intervalMs);
    this.timer.unref?.();
    this.log(
      `[SessionLifecycle] Idle-unload sweep started: every ${this.intervalMs} ms, timeout ${this.timeoutMs} ms.`,
    );
  }

  /** Stop the sweep timer. The tracked sessions are left tracked. */
  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** A snapshot for `/status` and `/metrics`. Counts only, no ids. */
  getDiagnostics(): {
    idleUnloadMs: number;
    sweepIntervalMs: number;
    running: boolean;
    trackedSessions: number;
    emptySessions: number;
  } {
    let emptySessions = 0;
    for (const sessionId of this.emptySince.keys()) {
      if (this.sessions.has(sessionId)) emptySessions += 1;
    }
    return {
      idleUnloadMs: this.timeoutMs,
      sweepIntervalMs: this.intervalMs,
      running: this.isRunning,
      trackedSessions: this.sessions.size,
      emptySessions,
    };
  }
}

/**
 * The process-wide policy.
 *
 * ONE instance, because there is ONE set of worlds: a second instance would be a second
 * answer to "which worlds are stale", and two answers that can disagree are worse than
 * one. The server's boot path wires the unload callback (the owner of the session map
 * knows what to do with a session that is gone); the sessions themselves register with
 * this instance as they are created.
 */
export const sessionLifecycle = new SessionLifecycle();
