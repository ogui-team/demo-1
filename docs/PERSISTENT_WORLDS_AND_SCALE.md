# PERSISTENT WORLDS AND SCALE

**Status:** the foundations are in and working. The rest is designed, not built. This
document says which is which, because "we support 7000 players" and "we have a number in a
file" are very different claims.

---

## 1. What a persistent world IS, in this codebase

A frontier is a **place**, not a match. The difference is entirely in what happens when
nobody is in it:

| | Round room | Persistent frontier |
|---|---|---|
| Round clock | counts down | never armed |
| Kill limit | ends the match | never checked |
| Last player leaves | session and room deleted | both survive |
| Population | zero between rounds | zero means empty, not gone |

There is one flag, `LobbyRoom.persistent` / `RoundState.persistent`, and it is read in four
places:

- `LobbyManager.createRoom` — picks a seat ceiling and records the flag
- `roundLifecycle.advanceActiveRoundClock` — never reports a timeout
- `roundLifecycle.hasReachedKillLimit` — never reports a limit reached
- `GameSession.endRound` — refuses, so no teardown runs
- `LobbyManager.leaveRoom` / `pruneDisconnectedRooms` — keep the room
- `server/index.ts` disconnect handler — keeps the session

### Why a flag and not `killLimit: 0`

Because it does not survive a clamp. `createRoom` did
`Math.max(1, Math.min(100, killLimit))`, so `0` became **1**, and `roundDurationSec: 0`
became **30**. The client asked for "no limit" and got an arena that ended on the first
kill — and `endRound` took the frontier's mob population with it. A sentinel is not a
domain concept; `persistent` is.

---

## 2. What is DONE

- **A hosted frontier survives its own population.** Room and session both persist, and
  `status` stays `in_game` so the existing late-join path finds it.
- **Three separate deletion paths had to be closed, not one.** `leaveRoom`,
  `pruneDisconnectedRooms` (a `readyState` sweep, because a dropped socket is not a
  `close` event) and the disconnect handler. Missing the pruner was the worst of them: a
  frontier would survive a tidy shutdown and vanish the first time somebody lost wifi.
- **Interest management is grid-accelerated.** `PerPlayerPackSnapshotRouter` bins mobs
  once per send and walks a 3×3 cell neighbourhood, so per-recipient cost is constant in
  mob count rather than linear. Verified against the linear sweep it replaced, for
  negatives, cell boundaries and exact-radius cases.
- **Capacity is stated once.** `server/src/system/RoomCapacity.ts`, and `LobbyManager`
  reads it instead of holding its own copy.

## 3. What is NOT done

- **World state does not survive a process restart.** Everything is in memory. Restarting
  the server resets every frontier — including one that has been played for a week.
- **One world is one process.** There is no cross-process player movement.
- **The character sheet is per-browser** (`localStorage`), so the same account has a
  different character on a different machine, and two players can be the same character.
- **The entity path is still `O(players × entities)`** per tick. The mob path is fixed;
  the player-entity path is not.

---

## 4. The 7000-player question, honestly

**The engine could not hold 7000 players in one world today, and no constant change would
make it.** Here is the arithmetic, because "we could probably raise it" is the belief this
section exists to kill.

`MAX_FRONTIER_PACK_ACTORS` is 256 mobs **per session**, shared between all players — a mob
belongs to a zone and is simulated once for everyone in it. That part already scales with
players not at all. Good news.

Players do not share. `GameSession` holds a `Map` of players, and each one has an entity,
a snapshot baseline, an interest set, an inventory, ability cooldowns and a summon table.
So per-tick cost is `players × entities` on the entity path, and `players × (their own
overhead)` everywhere else. At 7000 that is not a slow server, it is a server that misses
its 60 Hz tick by seconds.

### The three steps, in order

**Step 1 — share the simulation.** ✅ Done. Zones, not per-player mobs.

**Step 2 — bound what a player is TOLD about.** ✅ Done. AoI filter, grid-accelerated.

**Step 3 — stop every player being in one session.** ❌ Not done. This is the real work,
and it is what actually moves the ceiling.

Step 3 is the shape every large MMO has converged on, for the same reason:

- The world is divided into **shards** (here: zones, which already exist and already own
  their mobs).
- Each shard runs as its own `GameSession` in its own process.
- A player is in exactly one shard. Walking to a border **hands them off**.
- Players who play together are placed in the same shard — which for a WoW-like game means
  either instanced content (a party gets its own shard) or a shard is sized so that a
  town's worth of players fits in one.

The handoff is the load-bearing piece and the hardest: the receiving shard must already
have the player's entity before the sending shard stops owning it, or the player falls
through a gap. Every implementation of this has a "zoning" state where the player is
immortal and carries no state.

### What 7000 actually costs, roughly

| | Now | At 7000 in one world | At 7000 across shards |
|---|---|---|---|
| Sessions | 1 | 1 | ~30–60 |
| Session size | 16–256 | 7000 | 150–250 |
| Entity tick | O(P×E) | unviable | O(P_shard × E_shard) |
| Cross-shard player movement | n/a | n/a | required |
| State durability | none | — | required |

So: 7000 is roughly **30–60 processes** and a player-transfer protocol. Not a bigger
number. The good news is that the two foundations it needs — zones that own their own
mobs, and a filter that keeps each player told only about their neighbourhood — are the
exact two things this codebase now has.

---

## 5. Persistence across a restart

Second-biggest gap, and smaller than it looks.

What a frontier holds, and how hard each is to make durable:

| State | Size | Difficulty | Notes |
|---|---|---|---|
| Mob positions, HP, state | ≤256 records | **easy** | Already SoA typed arrays. A snapshot is 256 × a few bytes. |
| Zone definitions + spawn state | 10 zones | trivial | Already a shared contract. |
| World objects (doors, chests) | small | easy | Already have ids and state. |
| Dropped items on the ground | small | easy | Same. |
| Player characters | N players | **hard** | Needs the server to own the character. See below. |
| Quest progress | per player | hard | Same reason. |

The first four are a periodic append-only log plus an on-load replay, and the shape is
already right because the SoA arrays were built to be dumped.

### The character is the real blocker, and it is a product decision

Right now the sheet lives in `localStorage`. For a permanent world that is wrong in three
ways at once: it is per-browser rather than per-account, two players can claim the same
name, and nothing the server stores can be trusted because the client invented it.

The good news from the review: **the server is already authoritative on the parts that
matter.** `resolveAuthoritativeCharacter` re-derives stats from its own copy of the
archetype table and ignores the client's numbers, and the join payload already carries
`frontierArchetypeId` and `allocation`. So the migration is:

1. `POST /characters` on sign-in — create-or-fetch, bound to the auth account.
2. The join payload carries a **character id**, not a name and a stat block.
3. The server loads the character itself and ignores anything the client says about it.
4. `localStorage` becomes a cache for offline play, not the record of truth.

There is a bug this exposes, worth fixing before the migration: the existing
`AureliaCharacterSelect` gate is opened on a **hosted** `GAME_START` — after the join
payload was frozen — so a player who changed class there committed a sheet the server
never saw. That is fixed (the gate now adopts an existing sheet instead of asking again),
but it is the shape of the problem: **two sheets, one character, and the server only knows
about one.**

---

## 6. Where to look in the code

| Concern | File |
|---|---|
| The `persistent` flag, end to end | `packages/shared-contracts/src/gameplay/session.ts` → `RoundState.persistent` |
| Seat ceilings and the idle timeout | `server/src/system/RoomCapacity.ts` |
| Room survives emptying | `server/src/system/LobbyManager.ts` — `leaveRoom`, `pruneDisconnectedRooms`, `_cancelCountdown` |
| Session survives emptying | `server/src/index.ts` — `ws.on('close')` |
| Round clock / kill limit / teardown | `server/src/session/roundLifecycle.ts`, `GameSession.endRound` |
| Interest management | `server/src/actor/PerPlayerPackSnapshotRouter.ts` |
| Shared mob simulation (already shard-shaped) | `server/src/actor/FrontierPackRuntime.ts` |
| Zone definitions — the natural shard boundary | `packages/shared-contracts/src/world/aurelia-zones.ts` |
| Server-side character authority (already exists) | `client/src/2-systems/gameplay/systems/frontier/FrontierContracts.ts` → `resolveAuthoritativeCharacter` |

---

## 7. Tests

```
npx vitest run test/server/PersistentWorldLifecycle.test.ts \
             test/server/RoundLifecycle.test.ts \
             test/server/LobbyManager.test.ts \
             test/server/PerPlayerPackSnapshotRouter.test.ts \
             --config test/vitest.config.ts
```

`PersistentWorldLifecycle.test.ts` exists because the three deletion paths are independent
and all three produced the identical symptom. A host who closed the game for five minutes
and found an empty world could not tell you which one let go, and neither could a log.