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

- **First write wins.** `createOrFetch` never overwrites. If it merged it would be an unrestricted
  respec endpoint, and respec has rules (a recruiter, a cost, a cooldown) that do not exist yet.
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

## 6. Still missing

- **No respec.** First write wins and there is no way to change a character. The character
  creation screen still edits `localStorage`, so a player who changes their sheet after their
  first join will see the server ignore it. The screen does not know the server owns it yet —
  `GET /auth/characters` exists and is unused by the UI. **This is the next thing to fix**, and it
  needs a product decision about what respec costs before it needs code.
- **`frontendAuthController` is partly speculative.** It calls `ensureSignedIn()` and offers
  "Sign in to enable online play" on what used to be a purely offline-playable path. Read it
  before trusting any of it.
- **`npm start` cannot be verified on this machine.** Every workspace junction in `node_modules`
  points at `D:\Projekte\demo`, which does not exist. Type-check and all tests pass regardless —
  vitest and `tsconfig` both alias `@shared/contracts` to source. Run `npm install` at the repo
  root before claiming the server starts.

## 7. Where the tests are

| File | Pins |
|---|---|
| `test/server/DurableIdentity.test.ts` | the same `usr_` id after a restart; corrupt files reported not swallowed; atomic writes leave the previous file intact |
| `test/server/AuthTokenExpiry.test.ts` | expiry and forgery are named differently; a forged token can never present itself as refreshable |
| `test/server/OwnedCharacter.test.ts` | another player's `characterId` is powerless; first write wins; `hardcore`/`jobId`/`gender` reach the server |
| `test/server/JoinCharacterAuthority.test.ts` | the join handlers read no sheet, on **both** paths; the client registers before joining |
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
