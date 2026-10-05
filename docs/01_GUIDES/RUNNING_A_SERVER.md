# Running a server

Everything below was executed, not inferred: the build exits 0 and a booted server
answers `HTTP 200 text/html` on `/`.

Two ways to run it. They are not interchangeable — see below.

---

## Development (what you want while building)

```
npm run dev
```

One command. It builds the shared contracts, then starts the server (`:8080`) and the
webpack dev server (`:3000`) side by side.

**Play on `localhost:3000`, not `:8080`.** `:8080` serves the last *built* client out
of `client/dist` — a different bundle than the one the dev server compiles. Hosting a
character on one and joining on the other puts two builds in front of one server, which
looks like netcode and is not.

**Two players need two browsers, not two tabs.** The player id is derived from the auth
cookie (`resolvePlayerIdForConnection` → `userId`), and cookies are shared across tabs
of one profile. Two tabs are one player. Use two browsers, or one normal and one
private window in the same browser — the private window gets its own cookie.

If a tab has been open longer than `GAME_API_JWT_TTL_SECONDS` (default 900), the client
now discards the expired token and reconnects as a guest rather than dead-ending. A
guest is a new identity, so its inventory is not carried over — that is the cost, and
it is smaller than being locked out.

## Production

```
npm run build      # contracts → server → client, in that order
npm start
```

The order matters and is not negotiable. The server resolves `@shared/contracts`
through `node_modules` → `packages/shared-contracts/dist`, while webpack aliases the
client to `src`. So an unbuilt contracts change is invisible to `npm run type-check`
and to every client-side test, and shows up in the browser as a collider checksum
mismatch. `test/server/FrontierColliderFingerprint.test.ts` fails if `dist` is older
than `src`.

Verified: `npm run build` exits 0, `client/dist` ≈ 5.8 MB in 14 files, `server/dist`
≈ 2.2 MB in 476 files.

---

## Configuration

The server reads exactly these, and nothing else:

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8080` | HTTP + WebSocket port |
| `HOST` | `0.0.0.0` | Bind address |
| `GAME_API_JWT_SECRET` | — | **Required for a real server.** Signs the socket tokens. |
| `GAME_API_JWT_TTL_SECONDS` | `900` | Token lifetime |
| `AUTH_SESSION_TTL_MS` | 7 days | Sign-in session cookie lifetime |
| `FRONTIER_SNAPSHOT_INTERVAL_MS` | `15000` | Pack snapshot cadence |
| `FRONTIER_PACK_AOI` | off | Set to `1` for area-of-interest pack snapshots |
| `NODE_ENV` | — | `test` / `VITEST` **suppress `server.listen`** (see below) |

### Two settings that will bite

**`GAME_API_JWT_SECRET` is not optional in production.** Without it the server either
refuses to start or falls back to a development value, and every client shares it.

**Do not set `NODE_ENV=test` or leave `VITEST` set when you spawn the server as a child
process.** `index.ts` ends with
`const shouldStartServer = process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true'`
so that *importing* it from a test does not bind a port. That is correct for an import
and fatal for a spawn: the process starts, prints its configuration, and never listens —
the symptom is a timeout, ninety seconds later, with no cause.
`test/server/MultiplayerRoundTrip.test.ts` strips both variables and documents why.

---

## Character persistence

Characters are a server fact, and they already work:

- `server/src/auth/character-store.ts` — the durable store, with `characterForJoin`
  reading and `markPlayed` writing.
- `hostLobby` calls `stageOwnedCharacter(...)` **before** the socket opens, so the
  character is uploaded, then frozen at `HOST_GAME`. That freeze is what makes the same
  character reappear in the next session.

The lobby shows the character it is about to use: name, ready state and host flag, with
the paper doll beside it (`InventoryCharacterView`, the same one the inventory panel
uses — a second offscreen WebGL context per lobby is not worth it).

---

## Where the players are

- The lobby screen lives in `client/src/4-runtime/ui/ServerBrowser.ts`
  (`screen = 'lobby'`). Not in `LobbyManager.ts`, which is an older, dead module whose
  `_showLobbyUI()` looks for a `#lobby-root` element nothing ever creates.
- Frontier mobs require the **frontier map**. On `map_default` the server simulates no
  pack, which is not a bug — it is the map.
- A dev autostart path exists for testing without the menu:
  `?autostart=host&map=map_default&bots=0` to host,
  `?autostart=join&roomId=<id>&player=Beta&autoReady=1` to join.

---

## If something is wrong, look here first

| Symptom | Where to look |
|---|---|
| Grey viewport on the frontier | Console: `ERR_COLLIDER_SCHEMA_MISMATCH`. The client refuses to build a world whose walls disagree with the server's — that is the check working. |
| Hosted, but the server list is showing | `ServerBrowser.refreshServers` used to re-render the list over a joined lobby; fixed, with a test. |
| `Auth token expired` | The client now discards the token and continues as a guest. If you see it repeatedly, the session cookie is gone — clear site data. |
| Two tabs, one player | Expected. Use two browsers. |
| Mobs do not appear | `__getPackStats()` in the console. Zero means the server never armed the zones, which is a zone-data question, not a rendering one. |
