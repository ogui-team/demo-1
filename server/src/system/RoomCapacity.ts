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
// WHAT IS ACTUALLY MEASURED, AND WHAT IS GUESSED
// -----------------------------------------------
// Nothing here is measured yet. These are the ceilings the code enforces, collected and
// named, with the reasoning for each. Each carries a comment saying what would have to be
// true for it to be raised, because a capacity number without its reason is how you get a
// number nobody dares to touch.
//
// THE ONE THAT ACTUALLY MATTERS
// ------------------------------
// `PLAYERS_PER_PROCESS` is the headline, and the honest version of it is: the simulation
// cost per player is dominated by the ENTITY path, not the mob path. The mob population is
// already shared — a mob belongs to a zone and is simulated once for everyone standing in
// it (`FrontierPackRuntime`), so 256 mobs cost the same whether one player or two hundred
// are watching. Players are not shared that way: every player has their own entity, their
// own snapshot baseline, their own interest set.
//
// Which is why the path to a large persistent world is NOT "raise this number". It is:
//   1. share the simulation (done — zones, not per-player mobs)
//   2. bound what a player is TOLD about (done — the AoI filter, now grid-accelerated)
//   3. stop every player being in one session (NOT done — that is sharding, below)
// Step 3 is the one that has to come before `PLAYERS_PER_PROCESS` can be large, because
// a single `GameSession` holds a `Map` of players and broadcasts to all of them.

/** Seat ceiling for a round-based arena room, per room. */
export const MAX_PLAYERS_PER_ROUND_ROOM = 16;

/** Seat ceiling for a persistent frontier room, per room. */
export const MAX_PLAYERS_PER_PERSISTENT_ROOM = 256;

/** Seat ceiling for one `GameSession`, i.e. one running match or one running world. */
export const MAX_PLAYERS_PER_SESSION = 256;

/**
 * Concurrent `GameSession`s this process will host.
 *
 * A round room is cheap while it is waiting and expensive while it runs; a persistent
 * frontier is expensive ALWAYS, because it ticks at 60 Hz whether anyone is in it or not.
 * That asymmetry is the whole budgeting problem, and it is why this is a separate number
 * from the seat ceilings above.
 */
export const MAX_SESSIONS_PER_PROCESS = 32;

/**
 * How long a persistent frontier may sit with nobody in it before it is unloaded.
 *
 * NOT WIRED — read this first. This constant has no production consumer. A repo-wide
 * search finds its definition, a comment in `LobbyManager.pruneDisconnectedRooms` that
 * claimed it bounded something, and a test asserting its magnitude. The mechanism it
 * describes does not exist: an empty frontier's session ticks until the process recycles
 * it. It is written down here because a confident docblock next to a `const` reads as an
 * enforced rule to everyone who finds it, and that misreading has already cost one
 * investigation on this file.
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