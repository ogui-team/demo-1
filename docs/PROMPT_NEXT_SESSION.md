# Prompt for the next session

Copy everything below the line into a fresh session.

---

Continue the **inventory-authority** work on this engine. Read, in this order:

1. `AGENTS.md` — binding constitution. Layer order is law and is machine-enforced.
2. `docs/INVENTORY_AUTHORITY_PLAN.md` — what landed, what is open, and the two
   archetype systems. Read §"Open: two archetype systems" before touching a loadout.
3. `docs/01_GUIDES/RUNNING_A_SERVER.md` — dev vs production, the config that bites.
4. `docs/01_GUIDES/ADDING_MODELS.md` — if the work touches assets at all.

**Gate state at handover:** `npm run type-check` clean on both sides ·
`validate:architecture` layer boundaries 0 violations · `npx vitest run` 3650/3651,
the one failure (`createGameLaunchCoordinator`) passes in isolation and is a
30 s-timeout flake under load. Two pre-existing errors are **not** ours and may or
may not be fixed by the time you read this: `FrontierPackPresenter.ts` (a missing
`CompositeMeshBuilder` module) and `ServerBrowser.ts` (`sheet` possibly null) — both
were another session's in-flight work.

---

## The multiplayer state, in one paragraph

The transport, the room protocol, the server-authoritative inventory, drops, pickups
and toolbar pins are all built and proven over two real sockets. What does **not**
work yet is **movement and remote presence in a live session**. That is the next
thing, and it is three separate bugs, not one.

---

## Open, in the order to do it

### 1. Only one of two players moves

Observed: two authenticated sockets in one room, both listed, both visible in the
lobby. In the world, **one moves and the other stands still**.

Not localised. The wire was proven by `test/server/MultiplayerRoundTrip.test.ts`, so
the join, the room and the session all work — the input or the snapshot path for the
*second* player is what does not. Prime suspects, in order: the server's `PLAYER_INPUT`
loop iterating only the first player, and `resolvePlayerIdForConnection` handing both
sockets the same id somewhere downstream of auth. **Do not infer this from reading**;
build the invariant first, the same way the loadout bug was found (see §"How the last
three bugs were found" below).

### 2. Players do not see each other

`PlayerModelSystem` / `PlayerAvatarReplicator` never bind a remote entity. Note that
`test/server/MultiplayerRoundTrip.test.ts` proves the *server* broadcasts; it says
nothing about the client binding a mesh, and no test in the repo covers that seam.
Likely the same neighbourhood as 1 — if one fix lands, re-test both.

### 3. Movement runs away — `DESYNC_CRITICAL` every tick

Two findings, one file, **only one is fixed**.

**Fixed:** `client/src/3-network/network/NetworkSyncReconciliation.ts` passed
`preservePosition: true` on *both* the small-correction and the large-correction path,
and only ever forced the authoritative **Y**. `ReplicationSystem.applySnapshot` reads
that option as `position: preservePosition ? current.position : snapshot…`, so the
server's X and Z were measured, warned about, replayed against — and discarded. Over
100 m apart, every snapshot, converging never. Past 100 m the authoritative position is
now **adopted**, with a log line:

```
[DESYNC_CRITICAL] adopting the authoritative position; prediction could not reach it
```

**NOT fixed, and it is the one that makes running feel broken:**
`NetworkSyncReconciliation.ts:104` documents it — after a respawn the client predicts
with `DEFAULT_MOVEMENT_TUNING_CONFIG.maxSpeed` (6) while the wire says **5.7**, so
"the client predicted at one rate and was corrected to another every tick". A moving
player accumulates position error every tick. That is the speed runaway.

**The fix is not covered by a test and that is deliberate.** A unit suite was built and
did not converge — the fake mirrors the internals of a 500-line function. It was
deleted rather than left red. Verification is the log line above plus a two-browser
playtest: walk, and watch whether `DESYNC_CRITICAL` appears while moving.

---

## Closed this session — do not re-derive these

Each has a test named after it. If one of these tests is red, the bug is back.

| What | Where | Test |
|---|---|---|
| Client never spawned a server drop: no prefab has `entityType: 'pickup'`, so every drop was dropped as a stale snapshot entity | `WorldObjectAuthorityService.spawnServerDrop` | `WorldObjectAuthorityService.serverDrop.test.ts` |
| Confirmed pickup never credited the bag: the client deliberately does not grant locally, and the server sent no `INVENTORY_SYNC` | `GameSession._handleItemPickupIntent` | `GameSession.pickupSync.test.ts` |
| An expired token locked a **guest** out forever: `/auth/refresh` needs a session cookie a guest does not have, and the dead token was re-presented every handshake | `MultiplayerClient._clearStoredJwt` | `MultiplayerClient.expiredToken.test.ts` |
| The server list was painted over a joined lobby: an `await refreshServers()` resolved after the `JOIN_ACK` | `ServerBrowser.refreshServers` | `ServerBrowser.test.ts` |
| Frontier collider drift: the builder recorded **every** collider as a "structure", so 698 boxes against the server's 219, and the client refused to build the world | `AureliaFrontierWorldBuilder` (`addBlocker` vs `addCollider`) | `FrontierBuilderGeometryGuard.test.ts` |
| A guest was identified by **IP address** — two browsers on one machine were one player, and every device behind one router shared one inventory file | `server/src/auth/request-auth.ts` `buildGuestSnapshot` | `GuestIdentity.test.ts` |
| Moving one item re-derived the whole ability set from `ItemInstanceSystem` — a second reader of "what am I wearing" | `AureliaFrontierRuntimeDirector.bindLoadoutProjection` | `FrontierLoadoutProjection.test.ts` + `InventoryGridManager.moveInvariance.test.ts` |

Also landed: toolbar pins are a server fact (`toolbarPins` on the inventory document),
and `docs/01_GUIDES/ADDING_MODELS.md` + `RUNNING_A_SERVER.md`.

---

## How the last three bugs were found — the method matters more than the fixes

Every one of them was invisible to a passing test, and three of them I initially
"fixed" in the wrong place by reading and inferring. **Four wrong guesses in one
session.** What actually worked:

1. **Write the invariant the bug violates, and let it localise the defect.** "A move
   moves an item and nothing else" (7 assertions) exonerated `InventoryGridManager`
   completely and left exactly one path — a listener on `_notify()`. That found the
   ability-rebuild bug in one step after three failed guesses.
2. **Never build the expected value with the code under test.** The roundtrip test
   built the client's protocol handshake from the **server's** class, so the two sides
   agreed by construction and the test *could not* fail on a handshake mismatch. The
   replacement imports the fingerprint from the **client** module. Ask of every green
   test: *what input would make this fail?*
3. **A seed that is wrong makes assertions green for the wrong reason.** Three of mine
   did: a legacy field written with an item id where the server writes an instance id;
   a missing player id so every move was refused; an empty catalog so `canPlace`
   returned false. If a position assertion passes and nothing moved, suspect the seed
   before the code.
4. **Do not leave red tests behind.** The suite that would not converge was deleted,
   and the fix shipped marked as unverified with the manual check written down.

---

## Phase 3 — the second item model, still open

`ItemInstanceSystem` (client) and `InventoryManager` (server) are two models for "what
is this player carrying". The grid wins; the plan in `docs/INVENTORY_AUTHORITY_PLAN.md`
lists the five steps and their order. Step 0 is a **decision, not a code change**:
agree which system owns abilities before anything moves. The loadout bug above is this
phase showing up as a playtest symptom, so it is not theoretical any more.

**Do not build a bridge.** A bridge leaves two live answers to one question, which is
the defect the phase exists to end.

---

## House rules that will save you the time I lost

- `npm run dev` — not `npm run server` / `npm run client`, which do not exist. Play on
  **`localhost:3000`**, never `:8080`: that serves the last *built* bundle.
- Two players need **two browsers**, and after the guest-id fix they really are two
  players. Before it, two tabs were one player; a private window is a separate cookie
  jar, so it counts as a second browser.
- Do not set `NODE_ENV=test` or leave `VITEST` set when spawning the server —
  `shouldStartServer` in `index.ts` suppresses `listen`, and the symptom is a
  ninety-second timeout with no cause.
- `client/src/3-network/network/CollisionAuthoritySystem.ts` and the server's are the
  **same handshake on purpose**. Do not "fix" one side.
- A docblock that asserts a guarantee the code does not provide is worse than no
  docblock. Two of the bugs above were a comment describing a check the test never
  performed.
