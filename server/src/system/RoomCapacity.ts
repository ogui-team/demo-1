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
// THE NUMBERS ARE NOT DECLARED HERE
// --------------------------------
// They are RESOLVED in `CapacityConfig.ts`, from the environment, once, at startup, and
// this file re-exports them under the names the rest of the server already imports.
//
// The reason is ownership. A constant that is declared here and a constant that is
// declared in the config module are two constants the day somebody edits one of them, and
// the one nobody edits is the one the code reads. `LobbyManager` imports
// `MAX_PLAYERS_PER_PERSISTENT_ROOM` from THIS file, so this file is where the lobby's
// ceiling comes from — and it comes from the same resolution that produced the tick rate
// the session runs at. One resolution, one set of numbers.
//
// WHAT IS ACTUALLY MEASURED, AND WHAT IS GUESSED
// -----------------------------------------------
// The values below are still the ceilings the code enforces, collected and named, with
// the reasoning for each. They are NOT measured: B4's load harness produces the numbers
// that would replace them, and until it does, "32 sessions per process" is a stated
// intention rather than a demonstrated limit. Each carries a comment saying what would
// have to be true for it to be raised, because a capacity number without its reason is
// how you get a number nobody dares to touch.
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
 * ENFORCED BY `canHostAnotherSession` in `CapacityConfig.ts`, which the session-creation
 * path calls. It had no consumer at all before that, which made it a number that
 * documented a rule nobody was applying.
 */
export const MAX_SESSIONS_PER_PROCESS = capacityConfig.maxSessionsPerProcess;

/**
 * How long a persistent frontier may sit with nobody in it before it is unloaded.
 *
 * NOT WIRED YET — read this first. The mechanism this constant describes does not exist
 * yet: an empty frontier's session ticks until the process recycles it. It is written
 * down here because a confident docblock next to a `const` reads as an enforced rule to
 * everyone who finds it, and that misreading has already cost one investigation on this
 * file.
 *
 * It IS now resolvable from the environment (`PERSISTENT_WORLD_IDLE_UNLOAD_MS`, default
 * six hours) so that the wiring does not have to invent a second copy of the knob. The
 * value below is the resolved one.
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
export const PERSISTENT_WORLD_IDLE_UNLOAD_MS = capacityConfig.persistentWorldIdleUnloadMs;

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
