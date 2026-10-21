// File: server/src/system/RoomCapacity.ts
//
// WHAT ONE SERVER PROCESS CAN ACTUALLY HOLD
// ==========================================
// Every capacity number this server had was a magic number in the file that happened to
// need it: `16` in the lobby's player clamp, `256` in the pack actor cap, `8` as the
// default seat count, and a mob budget in the zone table. Nothing said how they related,
// so there was no way to answer "can this process hold a thousand players?" — only to
// discover it.
//
// This module is the one place that answers it, and it exists so the answer is a number
// someone can change in one edit rather than a folklore assembled from four files.
//
// THE NUMBERS ARE NOT DECLARED HERE — MOST OF THEM
// -------------------------------------------------
// The four CAPACITY ceilings are RESOLVED in `CapacityConfig.ts`, from the environment,
// once, at startup, and this file re-exports them under the names the rest of the server
// already imports.
//
// The reason is ownership. A constant that is declared here and a constant that is
// declared in the config module are two constants the day somebody edits one of them, and
// the one nobody edits is the one the code reads. `LobbyManager` imports
// `MAX_PLAYERS_PER_PERSISTENT_ROOM` from THIS file, so this file is where the lobby's
// ceiling comes from — and it comes from the same resolution that produced the tick rate
// the session runs at. One resolution, one set of numbers.
//
// The ONE exception is the idle-unload timeout below, and it is an exception on purpose:
// it is a LIFECYCLE POLICY knob, not a ceiling, and it lives in
// `server/src/session/sessionLifecycle.ts`, which reads the environment for it and IMPORTS
// its default from here.
//
// WHAT IS ACTUALLY MEASURED, AND WHAT IS GUESSED
// -----------------------------------------------
// B4's load harness has now produced numbers, and they are below. They are ALSO the
// numbers most likely to be quoted without the caveat that comes with them, so the caveat
// is here, in the same file, rather than in a report nobody reads twice.
//
// MEASURED — B4's harness, `aurelia_frontier`, persistent, 30 s window, server = BUILT
// dist spawned by the harness on port 8099, TWO runs per scale, medians.
//
//   clients | srv CPU p50 % of one core | srv RSS p50 MiB | tick p50 ms | ticks/s | egress agg KiB/s | per client KiB/s | world-delta p50 B | pack p50 B
//        1   | 12.5 (min-of-p50 12.2)     | 86.4            | 43         | 20.5   | 38.6              | 38.6             | 368                | 2322
//        4   | 16.9 (min-of-p50 13.8)     | 106.3           | 34         | 20.0   | 166.1             | 41.6             | 590                | 2412
//        8   | 44.3 (min-of-p50 41.7)     | 151.4           | 26         | 31.8   | 582.5             | 72.8             | 813                | 2538
//       16   | 57.4 (min-of-p50 46.1)     | 216.6           | 50         | 15.9   | 872.6             | 54.6             | 1478               | 2432
//
// THE CAVEAT, WHICH IS PART OF THE NUMBERS
// -----------------------------------------
// Host: Intel i7-6700K @ 4.00 GHz, 8 logical cores, 31.9 GiB RAM, Windows 10.0.19045,
// Node v24.14.1. The host read 100% BUSY for the whole of every run, because the rest of
// the wave was running on it.
//
// So the tick rate and the CPU numbers are PROPERTIES OF THIS HOST, not of the load. The
// one-client baseline is the proof: the server could not hold its nominal 60 Hz tick with
// ONE client connected (20 ticks/s). The CPU column is therefore a LOWER BOUND — the
// server ticked two to four times less often than nominal, so it did less work per second
// than it would have at 60 Hz. A number measured under a deficit is a floor, and quoting
// it as a cost would understate the cost.
//
// The RSS and bandwidth curves are NOT affected by that, and those are the numbers to use:
//
//   · ~8.2 MiB of resident set per extra client at the 16-player end (216.6 − 86.4 = 130
//     MiB over 15 clients). EXTRAPOLATED LINEARLY, `MAX_PLAYERS_PER_SESSION = 256` would
//     need ~2.1 GiB of RSS — against the production start script's
//     `--max-old-space-size=512`. That is an EXTRAPOLATION, not a measurement: the harness
//     never ran 256 players, and the per-client cost of a player who is in everybody
//     else's view is not a constant.
//   · The 5,000-NPC request is NOT REACHABLE: the pool ceiling is
//     `MAX_FRONTIER_PACK_ACTORS = 512` and the frontier carried 340 actors. The harness
//     reports requested 5000 / observed 340 / ceiling 512 / reached NO.
//   · Egress: 873 KiB/s for 16 players; 54.6 KiB/s per client at that scale, growing with
//     the player count because more players are in each other's view.
//
// WHAT IS STILL A GUESS
// ----------------------
// "32 sessions per process" is still a STATED INTENTION rather than a demonstrated limit:
// the harness ran ONE session, because one session is all a session-scoped test can see.
// What the numbers above DO constrain is the per-session cost, and 32 persistent sessions
// on one box at ~8.2 MiB per client and ~55 KiB/s per client of egress is a number nobody
// has measured. Each ceiling below carries a comment saying what would have to be true for
// it to be raised, because a capacity number without its reason is how you get a number
// nobody dares to touch.
//
// THE ONE THAT ACTUALLY MATTERS
// ------------------------------
// `MAX_PLAYERS_PER_SESSION` is the headline, and the honest version of it is: the
// simulation cost per player is dominated by the ENTITY path, not the mob path. The mob
// population is already shared — a mob belongs to a zone and is simulated once for
// everyone standing in it (`FrontierPackRuntime`), so 256 mobs cost the same whether one
// player or two hundred are watching. Players are not shared that way: every player has
// their own entity, their own snapshot baseline, their own interest set.
//
// Which is why the path to a large persistent world is NOT "raise this number". It is:
//   1. share the simulation (done — zones, not per-player mobs)
//   2. bound what a player is TOLD about (done — the AoI filter, now grid-accelerated)
//   3. stop every player being in one session (NOT done — that is sharding, below)
// Step 3 is the one that has to come before `MAX_PLAYERS_PER_SESSION` can be large,
// because a single `GameSession` holds a `Map` of players and broadcasts to all of them.
// And the RSS extrapolation above is the other thing that has to come first: 256 players in
// one session is ~2.1 GiB, and the production script caps the heap at 512 MiB.

import { capacityConfig } from './CapacityConfig';

/**
 * Seat ceiling for a round-based arena room, per room.
 *
 * Resolved from `MAX_PLAYERS_PER_ROUND_ROOM` (default 16). `LobbyManager` reads this
 * as the ceiling a non-persistent room is clamped to, so raising it here raises it for
 * every room the lobby creates.
 */
export const MAX_PLAYERS_PER_ROUND_ROOM = capacityConfig.maxPlayersPerRoundRoom;

/**
 * Seat ceiling for a persistent frontier room, per room.
 *
 * Resolved from `MAX_PLAYERS_PER_PERSISTENT_ROOM` (default 256).
 */
export const MAX_PLAYERS_PER_PERSISTENT_ROOM = capacityConfig.maxPlayersPerPersistentRoom;

/**
 * Seat ceiling for one `GameSession`, i.e. one running match or one running world.
 *
 * Resolved from `MAX_PLAYERS_PER_PERSISTENT_ROOM` (default 256), because a session
 * hosts one room and the persistent room is the one with the larger ceiling. It is not
 * a separate knob: a second number here could disagree with the room ceiling the lobby
 * actually enforces, and then the answer to "how many players fit in a world?" would be
 * whichever file a reader happened to open.
 */
export const MAX_PLAYERS_PER_SESSION = capacityConfig.maxPlayersPerSession;

/**
 * Concurrent `GameSession`s this process will host.
 *
 * Resolved from `MAX_SESSIONS_PER_PROCESS` (default 32).
 *
 * A round room is cheap while it is waiting and expensive while it runs; a persistent
 * frontier is expensive ALWAYS, because it ticks whether anyone is in it or not. That
 * asymmetry is the whole budgeting problem, and it is why this is a separate number
 * from the seat ceilings above.
 *
 * ENFORCED BY `canHostAnotherSession` in `CapacityConfig.ts` — a function, and a tested
 * one, that answers "may this process host another session?" in one place.
 *
 * The CALL SITE is still pending: the session-creation path has to ask it before creating
 * a session. Until it does, this number documents a rule nobody is applying, which is
 * exactly what it was before the function existed — so this docblock says so rather than
 * claiming an enforcement that does not exist yet.
 */
export const MAX_SESSIONS_PER_PROCESS = capacityConfig.maxSessionsPerProcess;

/**
 * How long a persistent frontier may sit with nobody in it before it is unloaded.
 *
 * THE DEFAULT, AND THE DEFAULT IS HERE. The environment override is read by
 * `server/src/session/sessionLifecycle.ts`, which is the module that owns the idle-unload
 * POLICY, and it imports this constant as the value it falls back to. That is the whole
 * arrangement: one number, written down once, here, with one reader of the environment
 * beside it.
 *
 * WHY IT IS NOT IN `CapacityConfig.ts`, WHICH RESOLVES THE OTHER FOUR KNOBS
 * ----------------------------------------------------------------------
 * Because the two policies are INCOMPATIBLE on a documented value, not merely different.
 *
 * A capacity ceiling that cannot be parsed is a configuration error, and `CapacityConfig`
 * refuses to start on one — the operator is watching the console at that moment, and a
 * server that came up with the wrong capacity is worse than one that did not come up. The
 * idle-unload timeout is a POLICY: `0` is a MEANINGFUL value (it disables the policy), a
 * malformed value deserves a warning rather than a dead server, and the policy owner
 * already resolves it that way.
 *
 * Two readers of one knob is the failure this file exists to prevent, and it is not
 * limited to two readers with the same policy: a ceiling module whose "unparseable means
 * do not boot" rule silently governed a policy knob would have REJECTED a `0` that the
 * policy documents as supported.
 *
 * NOT INFINITE *when wired*, and this is the reason the "keep it open" guard above is
 * safe to have. A
 * world that is never unloaded is a world that costs a tick loop forever; a frontier that
 * unloads the instant it empties is a frontier that forgets everything the moment the host
 * looks away. An idle timeout is the only answer that is neither.
 *
 * The value is a compromise between those two failure modes, and it is generous: long
 * enough that stepping away for a coffee or a match of something else does not cost you
 * your world, short enough that a forgotten frontier does not occupy a session slot
 * forever. Tuned in hours because that is the unit a human thinks in — "I left it on while
 * I was at work" should survive, "I left it on last week" should not.
 */
export const PERSISTENT_WORLD_IDLE_UNLOAD_MS = 6 * 60 * 60 * 1000;

/**
 * Simultaneous simulated mobs per session.
 *
 * Re-exported rather than declared, because `MAX_FRONTIER_PACK_ACTORS` is the real
 * authority: the pack runtime's slot allocator is sized by it, the SoA arrays are indexed
 * by it, and the snapshot path skips anything at or above it. A second number here that
 * could disagree with that one would be a lie waiting to be told otherwise.
 *
 * It is ALSO not environment-tunable, and that is deliberate rather than an omission:
 * the client has to agree with the server about how many pack actors a session holds, so
 * the number lives in shared-contracts and travels to the client in the handshake's
 * `simulation` block (`buildSimulationProfile` in `CapacityConfig.ts`). A cap that each
 * side read from its own environment would be two caps, and two caps will disagree.
 */
export { MAX_FRONTIER_PACK_ACTORS } from '@shared/contracts';

/**
 * The player's answer to "how many people can be in one world?".
 *
 * A FUNCTION rather than a constant because the honest answer is not a single number: it
 * depends on whether the players share a session, which is the sharding question. At the
 * current architecture every player in a world is in ONE `GameSession`, so this is
 * `MAX_PLAYERS_PER_SESSION` and nothing above it is reachable in a single world without
 * sharding first.
 */
export function playersPerWorld(): number {
  return MAX_PLAYERS_PER_SESSION;
}

/**
 * Why the per-session number is where it is, in one paragraph, so the next person to
 * want to raise it reads this before editing a constant.
 *
 * To go above this in ONE world you need, at minimum: player entities stored in an
 * interest-managed structure rather than iterated wholesale per tick; snapshot baselines
 * keyed by a shard rather than by player id; and cross-process transfer for anyone who
 * wanders out of the shard that holds their region of the map. All three are real work
 * and none of them is a constant.
 */
export const SESSION_SCALE_NOTES =
  'One GameSession holds every player in a world. Raising MAX_PLAYERS_PER_SESSION past '
  + 'this without interest management on the entity path buys an O(players x entities) '
  + 'tick. Sharding a world across processes is the change that actually moves the '
  + 'ceiling; the constant only records where the current ceiling is.';
