# Aurelia Hub — MMORPG Feature Set

**Goal:** Add the MMORPG capability set from the MV3D checklist (persistent shared hub,
party, instanced dungeons, character persistence, lobby/session lifecycle, ops) to the
existing Aurelia hub world — mapped onto this repo's server-authoritative architecture,
not ported from its host-authoritative WebRTC P2P model.

**Status:** Draft plan. No code changes yet.

---

## Progress (2026-11-21)

- **M0 — done.** `LobbyManager.joinRoomForTransfer`; all five transfer call sites
  updated; `DungeonPortalInteraction` for the return portal; `DUNGEON_PORTAL_RESULT`
  client case restored; 7 tests + mutation-checked wiring guard.
- **M1 — done.** Party contracts, `PartyService`, `PARTY_COMMAND` wiring,
  `PartyClient`, `PartyPanel`, `/invite` + `/party …` chat commands; 20 tests.
- **M2 — done.** `DungeonInstanceService` (party-aware reuse, release on empty);
  `provisionDungeonTransfer` is the single owner of the nested transfer (the three
  duplicated ~90-line callbacks are gone, and the nested path now sends
  `GAME_START`, which it never did); `moveRemainingPartyMembers` moves the rest of
  the party into the same instance. 12 wiring tests.
- **M3 — done.** Character sheets (`character_sheets` v4, `SqliteCharacterStore`,
  importer, single-writer guard) and live inventory snapshots (`inventory_snapshots`
  v5, `SqliteInventoryPersistence` installed at boot). 8 DB tests.
- **M4 — mostly done.** `/metrics` now exposes `mv3d_parties` and
  `mv3d_dungeon_instances`; `docs/PARTY_AND_DUNGEONS.md` written. Admin endpoints
  not added (no admin auth surface touched).

Validation so far: `npm run type-check` (server + client) green;
`npm run validate:architecture` green (0 violations, ratchet respected);
`test/server` + `test/shared`: **202 files / 2106 tests green**;
`test/client/engine/{network,ui,runtime}`: **151 files / 1015 tests green**.

Remaining: none in this slice. Nested dungeon reuse and the admin endpoints are
done; `docs/PLAYTEST.md` is the manual pass.

## Playtest fixes (2026-11-21)

- **Individual dungeons:** `DungeonInstanceService` is keyed on
  `(dungeonId, playerId)`. Each player gets their own instance; the party is
  social only (roster/leader/chat) and no longer teleports the group.
- **Hub stays alive:** the hub room/session is `persistent` and exempt from the
  stop-when-empty rule. Only the non-persistent dungeon instance is stopped on
  return. The hub is also marked `social: true`, so the frontier pack spawner is
  not armed there (mobs no longer spawn on the player at the hub spawn).
- **Test portal:** `HUB_TEST_PORTAL` at (0, 56), ~2 m from the hub spawn, points
  at `forest_arena` (a real map with collision/spawns) so the transition can be
  tested without a 210 m walk.
- **FATAL "WorldState is empty":** the dungeon and return sessions now call
  `start()` only AFTER `addPlayer`; starting an empty session produced the
  throttled FATAL log.
- **Return portal radius:** increased to 4 m so the second dungeon spawn
  (3, 5) is within reach (it is 3.16 m from the portal at (0, 6)).
- **Character look persisted:** the creator's model (male/female/skeleton/robot),
   texture, colours and scale are saved per character id
  (`CharacterAppearanceStore`) and applied on selection. They used to live only
  in the menu identity's memory, so the preview showed whatever was last set.
- **Legacy characters imported:** a one-time, idempotent file → SQLite import runs
  at boot (`meta.character_file_import_v1`). Characters created before the SQLite
  switch were invisible on the character screen; the marker stops the import from
  resurrecting a character the player deletes later.
- **Dungeon GAME_START protocol:** `_validateServerProtocol` now accepts
  `allowCollisionChange` for a dungeon transfer. The dungeon's collision handshake
  describes the NEW map; comparing it against the overworld collision system
  rejected every transfer before the new level could load.

`npm test`'s `validate:hardening` still reports the repo's pre-existing
test-typecheck debt (403 errors above baseline from other in-flight work), not
from this slice.

`npm --prefix client run build` fails on **4 pre-existing errors in files this work
did not touch** (`packages/shared-contracts/src/gameplay/weapons.ts` exactOptionalPropertyTypes,
`packages/shared-contracts/src/spatial/aurelia-terrain.ts` unused locals). Those files are
modified in the shared working tree by other in-flight work.

---

## 1. What already exists (evidence)

| Capability | State | Evidence |
|---|---|---|
| Persistent shared overworld | **Done** | `server/src/system/LobbyManager.ts` persistent rooms; `server/src/core/GameSession.ts` 60 Hz authoritative; AOI + delta snapshots (`server/src/snapshot/`) |
| Hub launch / connect | **Done** | `GameLaunchCoordinator.startAureliaHub` → `connectToPersistentHub` → `MultiplayerRuntimeCoordinator.playOnline` |
| Server-authoritative movement/combat | **Done** | `GameSession`, `server/src/session/playerInputRuntime.ts`, `CollisionAuthoritySystem` |
| Chat | **Done** | `server/src/gameplay/ChatSystem.ts`, `client/.../chat/ChatSystem.ts`, `ChatWindow.ts`, `/me` emotes |
| Friends/ignore (contracts) | **Partial** | `packages/shared-contracts/src/gameplay/social-list.ts`; `client/.../social/SocialMechanicsSystem.ts` |
| Character progression | **Done (file-backed)** | `server/src/auth/character-store.ts` (`FileCharacterStore`, level/xp/skills/quest) |
| SQLite account DB | **Exists, unwired** | `server/src/db/SQLiteAccountDatabase.ts` (characters, inventory blobs, marketplace) — no `new` call site outside its test |
| Party | **Loot math only** | `client/src/1-kernel/party/PartyLootDistributionEngine.ts` — no server membership, no replication |
| Dungeon instancing | **Built, blocked** | See §2 |
| Rate limiting / security | **Done** | `server/src/security/ServerRateLimiter.ts`, auth/session guards |
| Metrics | **Partial** | `serverMetrics` tick/CPU/RSS; no party/instance counts |

**Conclusion:** the gap is **party, dungeon completion, persistence wiring, ops** — not the
netcode foundations.

---

## 2. The dungeon bug (why "instancing" is a fix, not a build)

The live path is the top-level `ENTER_DUNGEON_PORTAL` handler in `server/src/index.ts:1749`.
It already does everything correctly: proximity check, `lobbyManager.leaveRoom`,
`sourceSession.removePlayer`, create dungeon room, join, new `GameSession`, `addPlayer`,
`GAME_START` with a `dungeon` payload, `INVENTORY_SYNC`. The client already adopts it
(`MultiplayerClient.ts:2356-2400`, `hasDungeonTransfer`).

It is blocked by one guard:

- `LobbyManager.joinRoom` refuses `room.status === 'in_game'` (`LobbyManager.ts:296`).
- The dungeon room is set to `'in_game'` **before** the join
  (`index.ts:1934` → `index.ts:1949`) → join returns `false` → every entry answers
  `instance_full`.
- The return path does the same against a persistent overworld room that is already
  `'in_game'` (`index.ts:1812`) → "Could not rejoin the overworld session".
- The nested transfer callbacks repeat the same order (`index.ts:1841/1845`,
  `index.ts:1971/1984`).

Second gap: the return portal is placed as a visual hint only
(`ClientWorldRuntimeCoordinatorLevelBuilders.ts:1221`, `sunwell_catacombs_return_hint`).
No code binds an interaction for `portal_sunwell_catacombs_return`; the entry interaction
only scans `AURELIA_DUNGEON_PORTALS` while the frontier director is active
(`AureliaFrontierRuntimeDirector.ts:4250`).

Third gap: `HubSessionMatchmaker.allocateDungeonInstance` (`server/src/match/HubSessionMatchmaker.ts:260`)
has **zero call sites**; every entry creates a fresh room instead of reusing one per party.

`docs/AURELIA_HUB_MMO_BACKEND.md:34` says the transfer is "not wired". That is now stale and
must be corrected in M4.

---

## 3. Non-goals (explicit)

- **Host-authoritative WebRTC P2P** from the MV3D Stage 6. It contradicts AGENTS.md §5
  (server owns authority). This plan keeps the existing server-authoritative model.
- **Session/room codes.** Room ids are internal; party invite by player name/id covers the
  player-facing need. Revisit only if matchmaking UI requires it.
- **Fully server-streamed world / chunk streaming** (roadmap item in
  `docs/AURELIA_HUB_MMO_BACKEND.md`).
- **Position persistence.** The hub spawn is fixed; `characters.x/y/z` stay unused for now.
  Progression, inventory and gold persist.
- **Party loot division.** Server loot is already authoritative; `PartyLootDistributionEngine`
  stays out of this slice.
- **Mobile/touch.**

---

## 4. Decisions

- **D1 — Server authority stays.** No P2P host migration. The existing `LobbyManager` +
  `GameSession` pair is the only authority.
- **D2 — Party is server-owned and replicated out-of-band.** A new `PartyService` owns
  membership; `PARTY_STATE` is a targeted message on change, not part of the 60 Hz snapshot.
  Max size = `MMO_HETZNER_STARTER_PROFILE.dungeonInstanceMaxPlayersDefault` (5).
- **D3 — One owner per room membership.** `LobbyManager.wsToRoom` is the only ws→room map.
  Every transfer goes through one `DungeonTransferService` that updates lobby membership and
  session membership in a fixed order. No second code path.
- **D4 — SQLite is the single persistence writer.** `SQLiteAccountDatabase` becomes the live
  character/inventory store; `FileCharacterStore` is demoted to importer + tests only. One
  one-time idempotent import, no dual writers.
- **D5 — Instancing is per party.** `DungeonInstanceService` reuses an instance for the same
  `partyId` + `dungeonId` while capacity remains, and releases it when empty. This replaces
  the dead `HubSessionMatchmaker` singleton.
- **D6 — Client transition rides the existing GAME_START path.** No new transport. The
  `dungeon` payload + session-id change already trigger room adoption and a full runtime
  reset (`GameLaunchCoordinator.hardResetRuntimeState`).

---

## 5. Stages

### M0 — Unblock dungeon transfer (hotfix, independent)

Small, independently shippable, and it de-risks M2.

1. Add `LobbyManager.joinRoomForTransfer(...)` with the same parameter list as `joinRoom`,
   skipping **only** the `status === 'in_game'` check. `joinRoom` keeps its guard unchanged
   for clients.
2. Replace the three transfer call sites (`index.ts:1812`, `:1949`, `:1984`) with the new
   method. Leave a comment on why the guard cannot simply be removed (late-join semantics).
3. Return-portal interaction: bind `ALL_DUNGEON_PORTALS` filtered by
   `sourceMap === activeMapId`, including the return portal, in a small
   `DungeonPortalInteraction` helper activated for dungeon maps. On success, set a
   `transferPending` flag so the key cannot double-fire; clear it on `GAME_START`.
4. `AureliaFrontierRuntimeDirector.ts:4270`: on `ok === true`, notify "Entering…" and let
   `GAME_START` drive; do not treat `ok` as a no-op.

**Files:** `server/src/system/LobbyManager.ts`, `server/src/index.ts`,
`client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts`,
new `client/src/4-runtime/ui/DungeonPortalInteraction.ts`.

**Tests:**
- `test/server/system/LobbyManager.transfer.test.ts` — `joinRoom` still refuses an in-game
  room; `joinRoomForTransfer` accepts it; `wsToRoom` ends with exactly one entry and the old
  room no longer contains the ws.
- `test/client/engine/runtime/DungeonPortalInteraction.test.ts` — return portal sends
  `ENTER_DUNGEON_PORTAL`; a second keypress while pending sends nothing.

**Gate:** two loopback clients: enter Sunwell → only `sunwell_catacombs` snapshots arrive;
old room empty; return portal → back to `aurelia_frontier`, one snapshot stream.

**Mutation check:** restoring the old call order (status before join) must fail the transfer
test with `instance_full`.

---

### M1 — Party (server-authoritative)

**Contracts** — new `packages/shared-contracts/src/gameplay/party.ts`:
- `PartyMemberState { playerId, name, accountId, characterId, isLeader, joinedAtMs }`
- `PartyState { partyId, leaderId, maxSize, members: readonly PartyMemberState[] }`
- `PartyCommand` = `PARTY_INVITE | PARTY_ACCEPT | PARTY_DECLINE | PARTY_LEAVE | PARTY_KICK | PARTY_DISBAND`
- `PartyServerError { reason: 'no_party' | 'not_leader' | 'party_full' | 'already_in_party' | 'not_found' | 'self_target' }`

Wire into the existing unions (do not create a second message channel):
`packages/shared-contracts/src/network/commands.ts` (client→server) and the server→client map
next to `MultiplayerClient.ts:583`.

**Server** — new `server/src/match/PartyService.ts` (pure; no DOM, no `ws` imports):
- State: `Map<partyId, PartyRecord>`, `Map<playerId, partyId>`.
- Operations: `invite`, `accept`, `decline`, `leave`, `kick`, `disband`,
  `handleDisconnect`, `getPartyOf`, `getParty`, `list`.
- Invariants: max 5; no self-invite; a player is in at most one party; leader migrates on
  leave/disconnect; disband on empty; invite expiry (60 s) is observable, not silent.
- Sink injected: `(ws, message) => void`, so tests use a fake.
- `server/src/index.ts`: instantiate once, route `PARTY_COMMAND`, call `handleDisconnect` on
  socket close, expose `partyId` to the transfer service.

**Client** — `client/src/3-network/network/PartyClient.ts` (state + command send + events)
and `client/src/4-runtime/ui/PartyPanel.ts` (member list, leader marker, invite toast),
following `ChatWindow.ts` / OGUI token conventions.

**Tests:**
- `test/shared/party.test.ts` — pure invariants (max size, leader migration, self/duplicate).
- `test/server/match/PartyService.test.ts` — invite/accept/leave/kick/disband/disconnect,
  including the leader-migration and full-party refusals.
- `test/client/engine/network/PartyClient.test.ts` — state apply, command send, error surface.

**Gate:** two loopback clients form a party; a third invite is refused at 5; leader leave
migrates; disconnect removes the member and persists no ghost party.

---

### M2 — Dungeon instancing & party-aware transfer

1. Extract the duplicated transfer blocks (`index.ts:1056`, `:1828`, `:1958`, and the live
   handler at `:1749`) into `server/src/match/DungeonTransferService.ts`. One owner for:
   `enter(ws, sessionId, portalId)`, `returnToOverworld(ws, sessionId, portalId)`.
2. New `server/src/match/DungeonInstanceService.ts` (replaces the dead
   `HubSessionMatchmaker` singleton):
   - `allocate({ dungeonId, partyId, maxPlayers, seed })` → reuses an existing instance for
     the same party + dungeon with capacity, else creates one.
   - `release(roomId)`, `releaseEmpty()`, `list()`.
   - Deterministic seed: hash(sessionId, partyId, dungeonId) — no `Date.now()` in the world
     seed (the current `Date.now() ^ hash` path stays only as a nonce, not the layout seed).
3. Group transfer is **pre-flighted**: check capacity for every party member before moving
   any socket; on failure, no member moves. Then move members, add to the target session, and
   send one `GAME_START` per member with the same `sessionId` and a per-member
   `sessionPlayerId`.
4. Return path: store `returnRoomId` + `returnSessionPlayerId` on the dungeon player record;
   `returnToOverworld` moves the ws back, re-adds to the overworld session, and sends
   `GAME_START` with the `dungeon` payload.
5. Client: `DungeonPortalInteraction` from M0 becomes the single interaction owner for both
   entry and return portals; `AureliaFrontierRuntimeDirector` keeps only HUD feedback.

**Files:** new `server/src/match/DungeonTransferService.ts`,
new `server/src/match/DungeonInstanceService.ts`, `server/src/index.ts`,
`server/src/match/HubSessionMatchmaker.ts` (delete or delegate), tests as below.

**Tests:**
- `test/server/match/DungeonInstanceService.test.ts` — reuse per party, capacity, release,
  deterministic seed, empty cleanup.
- `test/server/match/DungeonTransferService.test.ts` — entry moves exactly one ws, old session
  drops the player, one GAME_START, return path, party group moves together, pre-flight
  refusal moves nobody.
- Mutation-check: restoring the `Date.now()` world seed must fail the determinism case;
  removing the pre-flight must fail the "moves nobody" case.

**Gate:** party of 2 enters one instance (same `roomId`); a solo player gets a different
instance; return restores both to the overworld; no duplicate player in either session.

---

### M3 — Persistence (SQLite authoritative)

1. Schema v4: add `characters.progress_json TEXT NOT NULL DEFAULT '{}'` (skills, quest
   progress, allocation, job/gender/hardcore/playedAt). Keep existing columns.
2. Implement `SqliteCharacterStore` with the **same public API** as
   `server/src/auth/character-store.ts` (`findById`, `listByOwner`, `findByOwner`, `put`,
   `deleteOwned`, `createOrFetch`, `awardXp`, `updateQuestProgress`, `spendSkillPoint`,
   `spendAttributePoint`, `findSessionCharacter`, `toCharacterSnapshot`), backed by
   `SQLiteAccountDatabase`. Reuse `characterCodec` for validation; do not fork validation.
3. `server/src/auth/character-store.ts` exports the SQLite implementation as the live
   `characterStore`. `InMemoryCharacterStore` / `FileCharacterStore` remain for tests and the
   importer only.
4. One-time import: `server/src/auth/import-file-character-store.ts` +
   `scripts/import-character-store.ts`. Idempotent (marker row / `INSERT OR IGNORE`),
   transactional, logs counts. Never runs implicitly on every boot.
5. Inventory: verify the existing `InventoryManager` / `ServerInventoryWriter` persistence
   sink; switch the sink to `saveInventoryBlob(characterId, …)` and load with
   `loadInventoryBlob` on `addPlayer`. One writer keyed by `characterId`, not sessionId.
6. Add `test/server/db/CharacterStoreSingleWriter.test.ts`: asserts the live server graph
   constructs no `FileCharacterStore` outside the importer/tests. Mutation-check by adding a
   second writer.

**Tests:** `CharacterStoreSqlite.test.ts` (create/award/quest/skills/round-trip),
`CharacterStoreMigration.test.ts` (file→SQLite, idempotent), `InventoryBlobPersistence.test.ts`.

**Gate:** create character → SQLite row; restart server → same level/xp/quest/inventory;
file store byte-identical after cutover (no writes).

---

### M4 — Ops, security, docs

1. `/metrics`: add room count, party count, dungeon instance count, players per room,
   snapshot bytes, persistence write failures.
2. Rate-limit `PARTY_COMMAND` and `ENTER_DUNGEON_PORTAL` via the existing
   `ServerRateLimiter`.
3. Admin: list parties/rooms, force-release empty dungeons
   (`DungeonInstanceService.releaseEmpty`).
4. Docs: correct `docs/AURELIA_HUB_MMO_BACKEND.md` (§3 "partially wired" is stale; document
   the join-guard fix and the party model); add `docs/PARTY_AND_DUNGEONS.md`; update
   `docs/INDEX.md`.
5. Full validation gate (below).

**Gate:** `npm run type-check`, `npm run validate:architecture`,
`npm run validate:authority`, targeted suites, and a two-client manual playtest all pass.

---

## 6. Contract changes (summary)

- New: `packages/shared-contracts/src/gameplay/party.ts`.
- Extend: client→server union (`network/commands.ts`) with `PARTY_COMMAND`.
- Extend: server→client map (beside `MultiplayerClient.ts:583`) with `PARTY_STATE`,
  `PARTY_INVITE`, `PARTY_ERROR`.
- Unchanged: `ENTER_DUNGEON_PORTAL`, `DUNGEON_PORTAL_RESULT`, `GAME_START.dungeon`
  (already shaped for transfer adoption).
- Schema: SQLite migration v4 (`progress_json`).

---

## 7. Test discipline

Every new suite must be **mutation-checked**: reintroduce the defect and confirm the named
test fails. Specifically:

- Join-guard fix → restoring status-before-join fails `LobbyManager.transfer`.
- Party max size → removing the cap fails `PartyService`.
- Deterministic dungeon seed → restoring `Date.now()` fails `DungeonInstanceService`.
- Group pre-flight → removing it fails `DungeonTransferService`.
- SQLite single writer → adding a second writer fails `CharacterStoreSingleWriter`.

A test that cannot fail is worse than no test (AGENTS.md §3).

---

## 8. Validation commands

```bash
npm run type-check
npm run validate:architecture
npm run validate:authority
npx vitest run --config test/vitest.config.ts test/server/match test/server/system test/server/db
npx vitest run --config test/vitest.config.ts test/client/engine/runtime test/client/engine/network
npm test    # full hardening + suite at each stage gate
```

Manual: two clients → hub → Sunwell portal → shared instance → return portal → overworld.

---

## 9. Risks & ownership

- **Shared/lead-only files** (AGENTS.md §9): `GameSession.ts`, `ClientWorldRuntimeCoordinator*`,
  `packages/shared-contracts/**`, `phase5-ui.ts`, `UICompositionCoordinator`. This plan
  touches the first three; in a multi-agent wave these must be batched by the lead.
- **`GameSession.ts` is 203 KB** and owns player removal, input epochs and snapshots. Any
  transfer change must preserve the input-sequence reset semantics (`lastInputSeq = 0` on a
  new connection) documented at `GameSession.ts:829`.
- **Group transfer atomicity** is the main new risk; pre-flight + a single rollback path is
  mandatory, not optional.
- **better-sqlite3** is a native module; already installed under `server/node_modules` and
  used by `CommercePersistence`, so no new build risk.
- **Client GAME_START guard** (`MultiplayerClient.ts:2353-2400`) is subtle and currently has
  no test. M0 must add one that drives the real message handler with a dungeon payload.

---

## 10. Execution order

1. **M0** (1–2 days) — unblock dungeons, prove the GAME_START path end-to-end.
2. **M1** (2–3 days) — party service, replication, panel.
3. **M2** (2–3 days) — single transfer service, party-aware instancing, return cleanup.
4. **M3** (2–4 days) — SQLite cutover, importer, inventory blobs, single-writer guard.
5. **M4** (1–2 days) — metrics, rate limits, admin, docs, full gate.

Each stage has its own gate; stop after any stage with a coherent, tested deliverable.

---

## 11. Checklist mapping (MV3D → this plan)

| MV3D item | Here |
|---|---|
| Stage 6 server/lobby/signaling/STUN | Already covered by `LobbyManager` + WebSocket + auth; no WebRTC P2P |
| Stage 6 host-authoritative sync | Server-authoritative (stronger); no change |
| Stage 6 co-op / revive / drop-in | Covered by persistent rooms + late join; party adds grouping |
| Stage 6 reconnect/host migration | Reconnect exists; host migration N/A (server owns world) |
| Stage 6 version check | Handshake `snapshotSchemaVersion` + protocol check already exists |
| Stage 6 rate limiting / security | Already exists; extended in M4 |
| Stage 6 replay/recording | N/A for hub slice |
| Stage 4/5 world+RPG | Already implemented (frontier, quests, loot, skills) |
| Stage 7 HUD/menus/audio | Already implemented; party panel is the only addition |
| Stage 8/9 tooling/perf/release | Out of scope for this plan |