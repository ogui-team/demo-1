# The Server Owns the Character

**Status:** shipped 2026-10-04. Companion to `PERSISTENT_WORLDS_AND_SCALE.md`, which named this
as the blocker for permanent servers.

A character sheet used to live in `localStorage` and travel to the server on every join as
`frontierArchetypeId` + `allocation`. This document is what changed, why the old arrangement
was quietly wrong, and what is still missing.

---

## 1. What was actually wrong

The old design was defensible on paper. `playerSessionRuntime.resolveFrontierCharacter` ran
`sanitizeFrontierArchetypeId` and `sanitizeFrontierAllocation` on the way in, and
`resolveAuthoritativeCharacter` re-derived every stat from the shared table, so a client could
spend its points differently but could not inflate a single number. The cheat was closed.

Three things were still true, and all three break the promise the persistent world makes:

| | Was | Cost |
|---|---|---|
| Where a sheet lives | `localStorage` | **per-browser, not per-account.** The same Google account had a different character on another machine. |
| What the server stores | nothing | a restart lost the sheet *and* the `usr_` id it was filed under |
| `hardcore` / `jobId` / `gender` | not in the join payload at all | **no field existed**, so there was nothing for the server to store, display or enforce — and nothing was failing about that |

The `hardcore` row is the sharpest one. If the server had been trusting a client sheet, "I am
not hardcore" would have been one message field away from a free permadeath escape. It was not,
but only because `hardcore` had never been given a wire at all.

## 2. Two stores that died with the process

This was found while building the above and is arguably the more serious of the two.

`UserIdentityStore` and `SessionStore` were `Map`s. So `usr_…` ids were minted by
`upsertFromOAuth` and went nowhere:

```
1. player signs in as google-user-42           → usr_AAA…, inventory usr_AAA….json
2. deploy / crash / restart
3. player signs in as the same google-user-42  → usr_BBB…, inventory usr_BBB….json
4. every item is gone, and usr_AAA….json is still on disk, orphaned
```

`upsertFromOAuth` returned `created: true` for a returning user, which is the correct answer to
the question that was asked of an empty map. Nothing errored. This is the same failure class as
the `dist/` deletion, arrived at from the other end: **the data was written correctly, somewhere
the server then forgot.** `DataPaths` fixed "written somewhere that gets deleted"; this fixes
"written correctly and not read back".

Both are now JSON files under `resolveServerDataPath`, which is what `InventoryManager` already
used. **No new dependency** — `server/package.json` still has only `express` and `ws`, and
adding a database for one more table would have been a second persistence mechanism rather than a
solution.

## 3. A fifteen-minute lockout

`GAME_API_JWT_TTL_SECONDS` defaults to 900. The client stored its token in `localStorage`,
re-sent it on every WebSocket handshake, and nothing refreshed it.

Worse, `verifyGameApiJwt` returned `null` for **every** failure — expired, forged, malformed,
wrong algorithm — so the server closed the socket with one code for all of them and the client's
reconnect loop re-sent the same dead token five times before giving up.

A signed-in player who left the tab open for a quarter of an hour could not rejoin at all. The
session cookie was the only recovery path, and it was in-memory too — so a restart on a
long-running server killed the cookie *and* the token had already expired.

Three changes, each small:

- `inspectGameApiJwt` names the failure. `expired` and `bad_signature` are not the same event and
  must not produce the same answer.
- `AUTH_CONTEXT` ships a freshly minted `gameApiJwt` on **every handshake**. The server was
  already issuing a new 15-minute credential per connection and discarding it.
- `POST /auth/refresh` mints one from the session, for the case where the token expired while the
  socket was down.

`AUTH_EXPIRED` and `AUTH_INVALID` are now different codes, because the client's response depends
on it: refresh and try once, versus stop.

## 4. The authority property, stated precisely

The interesting property is **not** "the sheet is validated". It already was. It is:

> A client cannot present a character that is not its own.

The obvious implementation of the new endpoint is `characterStore.findById(msg.characterId)`,
which would let any player send any other player's id and spawn wearing their name, their spent
points, and their `hardcore` flag. So `characterStore.characterForJoin(ownerUserId, claimedId)`
looks up by **the identity the handshake resolved** and treats the claimed id as an assertion it
checks and reports on. A client sending the right id and one sending a wrong or absent id get the
same character — the only outcome in which a client cannot improve its situation by editing a
message.

`characterId` is a string on a socket, so it is exactly as forgeable as the `playerId` this
codebase already had to stop trusting. Same fix, same argument (`player-id.ts`).

### Other deliberate choices

- **First write wins — until it has been played.** `createOrFetch` never overwrites a *played*
  character. If it merged unconditionally it would be an unrestricted respec endpoint. Before the
  first join it *may* be re-entered, which is §6.
- **Stats are never stored.** Only point totals. `deriveFrontierStats` runs on every read, so
  retuning a coefficient changes what every existing character *is*, with no migration — and a
  hand-edited data file cannot hand somebody 12 000 HP.
- **A file is not more trusted than a request.** `characterCodec` re-runs
  `resolveAuthoritativeCharacter` on load; an over-budget record is rejected, not repaired.
- **Guests are allowed**, filed under the server's `guest_<ip|ua>` fingerprint — the same id that
  files their inventory. Refusing guests would mean every guest played a default Vanguard forever.
- **A `characterId` never becomes a path unchecked.** `assertCharacterIdShape` runs before any
  lookup. Ids happen to be `chr_<32 hex>`; the assertion is why that is safe rather than tidy.
- **A failed registration never blocks a join.** `stageOwnedCharacter` stages `null` and the
  server falls back to the archetype's base sheet — exactly what an unreadable sheet produced
  before.

## 5. Shared unions moved

`CharacterGender` / `CHARACTER_GENDERS` / `sanitizeCharacterGender` and
`FrontierJobId` / `FRONTIER_JOB_IDS` now live in
`packages/shared-contracts/src/gameplay/character-identity.ts`, because the server has to
validate a sheet and cannot import from `2-systems`.

The authored **tables** (`FRONTIER_JOBS`, `CHARACTER_GENDER_LABELS`) stayed in
`FrontierContracts.ts` and are typed against the shared unions, so adding a member to one side
is a compile error on the other. `FrontierContracts.ts` re-exports, so **no importer changed**.

## 6. Respec: editable until played

A character is **editable until it has been played**, and then fixed. `markPlayed` is what plays
it, and both join handlers call it.

This needed no economy, which is the point. The two alternatives were both worse:

| Rule | What happens |
|---|---|
| **Never editable** (what this replaced) | a player who changed their sheet after their first join watched the server ignore it — no error, nothing on screen, and the local sheet and the server's sheet simply disagreed forever. **Silent.** |
| **Always editable** | a free stat re-roll. Enter as a Vanguard, re-enter as an Arcanist on the same run. |
| **Costed respec** | the eventual answer. It needs a currency, a rate limit and a UI, none of which exist. Inventing them inside a store method would ship an economy by accident. |
| **Editable until played** ✅ | locking a character nobody has *used* protects nothing, because no world state can depend on it yet. |

Three details that are easy to get wrong:

- **The lock is set at the JOIN, not at `GAME_START`.** The sheet is committed at `HOST_GAME`, so
  a player who joins and immediately leaves has still used it. A respec window that survives a
  disconnect is a window somebody will use to re-roll a class between two rounds.
- **`markPlayed` is idempotent and persists on the transition only.** A hundred rejoins of a
  persistent frontier cost one write.
- **A record with no `playedAt` migrates to `null`, it is not rejected.** Every sheet created
  before this field existed lacks it, and "has not been played" is the honest reading. Rejecting
  it would look like data hygiene and would actually delete real characters, with a
  `console.error` as the only trace. A `playedAt` that is *present but not a finite number* is
  corruption and is still rejected — repairing that to `null` would silently unlock somebody who
  has been playing for a week.

`locked` is in the response because **a refusal the client cannot report is indistinguishable
from a refusal that did not happen.** When it comes back, the client writes the server's sheet
over its local copy — which needs no change to the character screen, since it reads the same
loader and so inherits the correction. That is `localStorage` finally behaving as a cache.

### The client half, and the two writers of the lock

| Writer | When | Why there |
|---|---|---|
| `AuthService.refreshCharacterLock` | `GET /auth/characters`, chained onto `__authLockReady` | the character screen is a synchronous DOM constructor; making its controls' enabled state depend on an unanswered request would make them flicker. The auth layer already owns "who am I to the server", and the existing 3 s auth budget before a join means this cannot block one. |
| `MultiplayerRuntimeCoordinator.adoptServerCharacter` | whenever a join is refused | catches a character that became locked through no sign-in this session. |

`__authLockReady` is chained rather than fired beside the auth lock so it runs once, when the
identity is settled, inside the budget the join already applies.

The refresh **never guesses in either direction.** A failure leaves the cache alone: defaulting
to "locked" would make the game unplayable for a player who is merely offline, for a reason they
can neither see nor act on. `404` *is* an answer, though — no character for this identity means
not locked, and it must actively clear the cache, or a player who signed in as somebody else
inherits the previous identity's lock.

### Why `commit()` refuses to write, and not just the buttons

`stageOwnedCharacter` reads the sheet from `localStorage` and posts it as the seed. A locked
allocator that still *wrote* its edited copy would mean every join re-posted an edit the server
refuses, the coordinator wrote the server's sheet back, and the player watched their character
snap back every time they pressed the button.

Disabling the controls prevents that by convention; refusing the write makes it impossible.
**That distinction only became real because of a test.** The first implementation disabled three
remembered handles — archetype buttons, gender buttons, the name field — and left the attribute
steppers, the hardcore checkbox and the autofill button live. A player could permadeath-check and
re-roll points against a sheet that cannot change, and every edit vanished on commit. It now
disables every `button, input, select, textarea` in the panel, so the next control added is
covered without anyone remembering to add it.

### Frontier quest progress belongs to the selected character

The server's `FrontierQuestRuntime` remains the runtime owner, keyed by the session player id.
On an Aurelia Frontier join, `GameSession` restores its saved snapshot from the selected
character record before sending `QUEST_STATE`. Accepts, objective changes, claims, and daily
rollovers write the snapshot back through `FileCharacterStore` and the existing atomic
`record-store` writer. The client cannot set this field through the character request; old files
without it migrate to an empty quest log. Malformed quest entries are logged and ignored without
discarding the rest of the character.

This is event-based file persistence, not a transaction spanning the quest record and the
separate inventory files. A process failure between reward delivery and saving the claimed state
can therefore still replay a reward; this change does not claim exactly-once reward delivery.

## 7. Still missing

- **No costed respec.** §6 is the interim rule, and it is explainable to a player in one
  sentence. A real respec needs a product decision about what it costs.
- **A screen opened DURING the auth window may briefly be editable.** It reads the lock cache
  before `refreshCharacterLock` resolves. Closing that needs a subscription the screen can
  unsubscribe from, which is more machinery than the failure is worth — the worst case is the
  old behaviour, corrected a moment later by the join path.
- **`frontendAuthController` is partly speculative.** It calls `ensureSignedIn()` and offers
  "Sign in to enable online play" on what used to be a purely offline-playable path. Read it
  before trusting any of it.
- **`npm start` cannot be verified on this machine.** Every workspace junction in `node_modules`
  points at `D:\Projekte\demo`, which does not exist. Type-check and all tests pass regardless —
  vitest and `tsconfig` both alias `@shared/contracts` to source. Run `npm install` at the repo
  root before claiming the server starts.

## 8. Where the tests are

| File | Pins |
|---|---|
| `test/server/DurableIdentity.test.ts` | the same `usr_` id after a restart; corrupt files reported not swallowed; atomic writes leave the previous file intact |
| `test/server/AuthTokenExpiry.test.ts` | expiry and forgery are named differently; a forged token can never present itself as refreshable |
| `test/server/OwnedCharacter.test.ts` | another player's `characterId` is powerless; the lock is *played*, not created; quest progress survives a file restart and cannot be supplied by a character request |
| `test/server/JoinCharacterAuthority.test.ts` | the join handlers read no sheet and freeze the character on **both** paths, in the right order |
| `test/server/FrontierQuestRuntime.test.ts`, `test/server/GameSession.test.ts` | quest snapshots restore active/claimed progress and daily cleanup; the frontier join restores before `QUEST_STATE`, and runtime changes persist through the character store |
| `test/client/ui/CharacterLock.test.ts` | a locked allocator does not write, disables *every* control, and says why |
| `test/server/PlayerIdAuthority.test.ts` | rewritten — see below |

`PlayerIdAuthority.test.ts` is worth reading. Its cases used to pass a fourth argument that has
since been removed from the signature; vitest does not type-check, so the extra argument was
silently discarded and a test titled *"ignores a client-supplied id"* went on asserting that a
function which can no longer see one ignores it. The replacement pins
`resolvePlayerIdForConnection.length === 3` — an identity assertion that fails if the parameter
comes back.

`JoinCharacterAuthority.test.ts` reads the handler's source rather than driving a WebSocket,
which is unusual and deliberate: the types are a union of loose records and `msg` is `any`, so a
leftover `msg.allocation` would type-check perfectly. Its extraction is bounded and comment-stripped,
and both were wrong on the first attempt — the first version silently scanned half the file.
