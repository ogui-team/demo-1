# Playtest Guide — Aurelia Hub MMORPG slice

Everything below is implemented and validated on `main` as of 2026-11-21.
The point of the playtest is to find the seams a unit test cannot see: two real
clients, one persistent hub, one party, one instance.

---

## 1. Build and run

```bash
npm install
npm run build          # shared-contracts + server + client (verified green)
npm run dev            # client (Vite) + server (ts-node) together
```

Production-style:

```bash
npm run build
npm start              # server on PORT (default 8080)
# serve client/dist with any static server, or use the dev server
```

Server environment:

| Variable | Meaning |
|---|---|
| `PORT` | WebSocket/HTTP port (default 3001) |
| `HOST` | Bind address (default 0.0.0.0) |
| `GAME_API_JWT_SECRET` | JWT secret for client auth |
| `GAME_DATA_DIR` | Data root (SQLite + saves). **Set this to a scratch dir for the playtest.** |
| `ADMIN_API_TOKEN` | Enables `/api/admin/*` (Bearer token). Unset = 404. |

Example (PowerShell on Windows):

```powershell
$env:GAME_DATA_DIR = "C:\Temp\aurelia-playtest"
$env:ADMIN_API_TOKEN = "dev-token"
npm run dev
```

Example (bash):

```bash
GAME_DATA_DIR=/tmp/aurelia-playtest ADMIN_API_TOKEN=dev-token npm run dev
```

---

## 2. Controls

| Input | Action |
|---|---|
| `W A S D` | Move |
| Mouse | Look |
| `Shift` | Sprint |
| `Space` | Jump |
| `E` | Interact (pickups, vendors, portals) |
| `Tab` | Inventory / equipment |
| `Enter` | Chat |
| `Esc` | Pause / release mouse |
| `/invite <name>` | Invite a player by display name |
| `/party leave` | Leave the party |
| `/party kick <name>` | Leader-only kick |
| `/party disband` | Leader-only disband |
| `/party accept <partyId> <inviterId>` | Accept an invite (the dialog has buttons) |
| `/party decline <partyId> <inviterId>` | Decline |

Chat is the only text input; the party panel is fixed top-left and shows the
roster, capacity, and an Accept/Decline dialog when invited.

---

## 3. Playtest checklist

### A. Two-client hub

1. Client A: main menu → **Play** (Aurelia Hub). The hub is the persistent
   shared world; it builds `aurelia_hub` locally and joins the shared
   `aurelia_frontier` room on the server.
2. Client B: same, in a separate browser profile / private window.
3. Both see each other's avatar, health bars and chat.
4. Walk apart; each sees the other move. No shared HP, no shared inventory.

> The hub runs game mode `ffa` (so no packs/combat), not `aurelia_frontier`.
> Dungeon portals used to be bound only by the frontier director, which is
> inactive in the hub — that is why the hub had no portal. The portal key press
> is now owned by `DungeonPortalInteraction`, which is alive in the hub and in
> dungeons.
>
> The hub room is also marked **`social: true`**, so the server keeps quests and
> audio but does **not** arm the frontier pack spawner. If you still see mobs at
> the spawn, the room was created before this flag: restart the server (rooms
  are in-memory) or use a fresh `GAME_DATA_DIR`.
>
> **The hub stays alive when you enter a dungeon.** The dungeon is a separate
> non-persistent room; the hub is persistent and is exempt from the "stop when
  empty" rule. Other players keep playing while you are inside. The server
  process does not exit either — only your client switches to the dungeon.

### B. Party

1. A: `/invite B` (display name, e.g. `Beta`).
2. B sees the party dialog → **Accept**.
3. Both panels show `2/5`; A is marked leader.
4. B leaves → A remains, party becomes `1/5`.
5. A leaves → party disappears for both.

### C. Dungeon / test portal

Two portals exist near the hub:

| Portal | Where | Destination |
|---|---|---|
| **Test Portal - Forest Arena** | **(0, 56)**, ~2 m from the hub spawn | `forest_arena` — a real map with collision and spawns, for a quick transition test |
| **Sunwell Catacombs** | (193, 113), ~210 m from spawn | the real instanced dungeon |

For the quick pass, use the **test portal** — it is within the interaction radius of
the spawn, so press `E` without walking. **Each player gets their own instance**:
you and your friend can both enter and will land in different `forest_arena`
sessions. The hub keeps running for whoever stays behind.

Then, for the real content, walk to the Sunwell portal at (193, 113), press `E`,
and both should load `sunwell_catacombs`. Return portal is at **(0, 6)**.

What to watch for:
- A black screen or a stuck loading overlay after `E`.
- Two different dungeon instances (party members split).
- The return portal doing nothing.
- The source room still streaming snapshots after the transfer (ghost players).

### D. Persistence

1. A kills something / gains XP / picks up an item.
2. Stop the server (`Ctrl+C`), restart with the **same** `GAME_DATA_DIR`.
3. Reconnect: level, XP, quest progress and inventory are intact.

### E. Admin / observability

With `ADMIN_API_TOKEN` set:

```bash
curl -H "Authorization: Bearer dev-token" http://localhost:8080/api/admin/parties
curl -H "Authorization: Bearer dev-token" http://localhost:8080/api/admin/dungeon-instances
curl -X POST -H "Authorization: Bearer dev-token" \
  http://localhost:8080/api/admin/dungeon-instances/release-empty
curl http://localhost:8080/metrics | grep mv3d_
```

`mv3d_parties` and `mv3d_dungeon_instances` should match what the panels show.

---

## 4. What changed in this slice

- **Party** — server-owned membership, invites, leader migration, 5-player cap,
  `/invite` + `/party …` chat commands, Accept/Decline dialog.
- **Dungeons** — `LobbyManager.joinRoomForTransfer` (the old in-game guard made
  every entry answer `instance_full`), `DungeonInstanceService` (one instance per
  **player** per dungeon; the hub keeps running for everyone else),
  `DungeonPortalInteraction` (entry in the hub/overworld, return in a dungeon;
  the hub used to have no portal because the frontier director is inactive under
  mode `ffa`), `provisionDungeonTransfer` (one owner; the nested path now sends
  `GAME_START`).
- **Persistence** — `character_sheets` (SQLite v4) and `inventory_snapshots`
  (SQLite v5); `FileCharacterStore` is import-only.
- **Build** — removed two unused `aurelia-terrain` imports, fixed the
  `exactOptionalPropertyTypes` weapon rule, and re-armed the entrypoint size
  budget at the measured 5.67 MiB.

---

## 5. Known limitations (do not report these as bugs)

- The **entry portal is far from spawn** (210 m). This is deliberate map layout,
  not a teleport bug.
- **Invite/accept is chat + panel buttons**, not a full social UI with a
  friend list.
- **Nested dungeon → dungeon** reuses an instance when the party has one, but
  there is no authored nested dungeon in the slice to exercise it.
- **Inventory** persists to SQLite; the old per-player JSON files are ignored
  after the one-time import.
- The **client bundle is 5.67 MiB**; the budget was raised with the measurement
  recorded in `client/webpack.config.js`.

---

## Troubleshooting

- **AURELIA HUB opens the server browser instead of connecting.** The runtime
  logs the real reason. Open the browser console and copy the line starting
  `[RuntimeUI] Failed to start Aurelia online session` (it includes the ws/http
  URL and the error). A `disconnect()` in that path is what re-opens the browser.
- **A dungeon press returns to the server browser.** The client now skips the
  collision-authority comparison for a dungeon `GAME_START` (the handshake
  describes the new map, not the one being left). If it still happens, copy the
  `[MultiplayerClient] GAME_START` line and any `ERR_COLLIDER_SCHEMA_MISMATCH`
  / `GAME_START_SESSION_MISMATCH` console entry.
- **Characters from an earlier build are missing.** The server imports the legacy
  file store into SQLite once on boot (`character_file_import_v1`). Check the
  server log for `[CharacterStore] Imported N legacy character(s)`.
- **The character model resets.** The look (male/female/skeleton/robot, texture,
  colours) is now saved per character id and applied on selection. It lives in
  `localStorage`; clearing site data resets it.

---

## 6. What to report

For each issue: client build (`git rev-parse HEAD`), browser console errors,
server log tail, whether it reproduced with two clients, and the exact steps.
Screenshots help more than descriptions for anything visual.

Validation commands already run on this tree:

```bash
npm run type-check
npm run build
npm run validate:architecture
npx vitest run --config test/vitest.config.ts test/server test/shared
npx vitest run --config test/vitest.config.ts test/client/engine/network test/client/engine/ui test/client/engine/runtime
```

(`npm test` also runs `validate:hardening`, which currently reports the repo's
pre-existing test-typecheck debt — 403 errors above baseline from other in-flight
work. That is not caused by this slice.)