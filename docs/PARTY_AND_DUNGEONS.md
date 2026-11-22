# Party & Dungeons (Aurelia Hub MMO)

**Status:** M0–M2a + M3 + M4 metrics implemented, 2026-11-21. Character sheets and
live inventory snapshots are SQLite-backed. See
`../.kilo/plans/1784438804818-aurelia-hub-mmorpg.md`.

## Model

- **Server-authoritative.** The Node server owns party membership, dungeon instance
  allocation and room membership. The client renders `PartyState` and sends intents.
- **A party is social, not a teleport group.** `LobbyManager` owns rooms and
  seats; `PartyService` owns the roster and leader. A dungeon instance is keyed
  on **`(dungeonId, playerId)`** — every player gets their own dungeon, and the
  hub keeps running for everyone who stays.
- **Individual instances.** Two players entering the same dungeon get two
  different rooms. The same player re-entering reuses their own instance while it
  has room.
- **One owner per room membership.** `LobbyManager.wsToRoom` is the only ws→room map.
  A transfer leaves the source room and session *before* joining the target.

## Player commands

| Command | Effect |
|---|---|
| `/invite <player name>` | Invite by display name (the server resolves name or id) |
| `/party` | Show usage |
| `/party leave` | Leave the party; leader migrates to the next member |
| `/party kick <name>` | Leader-only |
| `/party disband` | Leader-only |
| `/party accept <partyId> <inviterId>` | Accept a pending invite |
| `/party decline <partyId> <inviterId>` | Decline a pending invite |

The roster panel is fixed top-left and shows the members, the leader, capacity and
the last invite/error notice.

## Wire protocol

Client → server: `PARTY_COMMAND { command: PartyCommand }` (same socket).

Server → client:
- `PARTY_STATE { party: PartyState | null }`
- `PARTY_INVITE { invite }`
- `PARTY_EVENT { message }` (joined/left/declined)
- `PARTY_ERROR { reason, message }`

Dungeon entry/return reuse the existing `ENTER_DUNGEON_PORTAL` /
`DUNGEON_PORTAL_RESULT` / `GAME_START { dungeon: {…} }` messages. The client's
`hasDungeonTransfer` path (`MultiplayerClient.ts`) already adopts a new room and
session when `GAME_START` names a different session id.

## Bugs fixed while landing this

1. **Every dungeon entry answered `instance_full`.** `LobbyManager.joinRoom` refuses
   an `in_game` room (correct for a client queue), and the dungeon room was marked
   `in_game` *before* the join. `joinRoomForTransfer` is the one server-initiated
   exception; `joinRoom` keeps its guard.
2. **`DUNGEON_PORTAL_RESULT` was silently dropped.** The client switch had no case
   for it, so a refused entry looked like a portal that did nothing. It is now
   emitted (success is still driven by `GAME_START`).
3. **The return portal had no interaction.** The frontier director is inactive on a
   dungeon map, so `DungeonPortalInteraction` owns the return portal there. The
   split is by map, never by portal id.
4. **No instancing.** Every entry created a new room/session. `DungeonInstanceService`
   now reuses the party's instance (or the shared ungrouped one) and releases it when
   empty.
5. **Nested transfers provisioned a room the client never loaded.** The three
   `requestDungeonTransfer` callbacks had drifted: they sent `DUNGEON_PORTAL_RESULT`
   but no `GAME_START`. `provisionDungeonTransfer` is now the single owner and sends
   RESULT + GAME_START + INVENTORY_SYNC.
6. **Dungeons were party-shared.** They are now **individual**: each player
   enters their own instance, and the hub keeps running for everyone else. The
   party is a social group (roster, leader, chat), not a teleport group.

## Files

| File | Role |
|---|---|
| `packages/shared-contracts/src/gameplay/party.ts` | Types, cap, leader migration |
| `server/src/match/PartyService.ts` | Membership, invites, capacity, leadership |
| `server/src/match/DungeonInstanceService.ts` | Instance allocation/reuse/release |
| `server/src/index.ts` | Wiring: `PARTY_COMMAND`, close cleanup, portal transfer |
| `client/src/3-network/network/PartyClient.ts` | Client roster + commands |
| `client/src/4-runtime/ui/PartyPanel.ts` | Roster/invite/error panel |
| `client/src/4-runtime/ui/DungeonPortalInteraction.ts` | Return-portal interaction |
| `client/src/4-runtime/runtime/bootstrap/ChatIntegration.ts` | `/invite`, `/party …` |

## Tests

```bash
npx vitest run --config test/vitest.config.ts \
  test/shared/party.test.ts \
  test/server/match/PartyService.test.ts \
  test/server/match/DungeonInstanceService.test.ts \
  test/client/engine/network/PartyClient.test.ts \
  test/client/engine/ui/ChatIntegration.party.test.ts \
  test/server/system/LobbyManager.transfer.test.ts \
  test/client/engine/runtime/DungeonPortalInteraction.test.ts \
  test/server/DungeonTransferWiring.test.ts
```

43 tests. The wiring test is mutation-checked: restoring `joinRoom` at a transfer
call site fails both assertions.

## Remaining

- **Nested dungeon → dungeon reuse** is implemented (the nested path asks
  `DungeonInstanceService` first), but there is no authored nested dungeon in the
  slice to exercise it.
- **Admin endpoints** are live: `GET /api/admin/parties`,
  `GET /api/admin/dungeon-instances`,
  `POST /api/admin/dungeon-instances/release-empty` (Bearer `ADMIN_API_TOKEN`).
- See `PLAYTEST.md` for the manual two-client pass.

## Playtest

`docs/PLAYTEST.md` has the build/run commands, controls, the two-client
checklist, admin endpoints, persistence checks, and the known limitations.

## Persistence

- `character_sheets` (schema v4): the server-owned sheet, JSON-encoded, written by
  `SqliteCharacterStore`. `FileCharacterStore` is import-only.
- `inventory_snapshots` (schema v5): live inventory JSON, written through
  `SqliteInventoryPersistence` and installed once at server boot. The manager
  remains the only writer.
- `inventory_blobs` / `characters` / `marketplace_listings` remain as before.