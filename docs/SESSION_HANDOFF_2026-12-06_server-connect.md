# SESSION HANDOFF — 2026-12-06 — Aurelia hub: perf DONE, server-connect OPEN

## TL;DR
- **FPS goal ACHIEVED:** hub runs **~58 fps** (60 cap), render ~8 ms, drawCalls ~831 (was 15 fps / 48 ms / 3,942 calls). Marathon sprints S0–S4 are committed in the working tree, all gates green.
- **OPEN BUG (this handoff):** the hub cannot be joined ONLINE. Client connects, gets `JOIN_ACK`, then the socket drops (`1005`/`1006`) → offline fallback → **ServerBrowser overlay opens over the live world and swallows the canvas click, so pointer lock never engages → "can't move."** Server side: persistent `lobby_1` session stays open with no players → `FATAL: Server WorldState is empty`.
- The user does NOT want the offline fallback. Goal: actually connect to the server on :8080 and stay in-world.

## Reproduce
1. `npm run dev` (server :8080 + client :3000).
2. Menu → AURELIA HUB.
3. Watch: client `JOIN_ACK` → `WebSocket closed 1006` → `Could not join` → ServerBrowser opens over the world.
4. Try to click the 3D view: `window.__Engine.getInputRouter().getDiagnostics().pointerLocked` stays `false`.

## Evidence (from the user's logs)
- Client: `JOIN_ACK {playerId: 'guest_…', roomId: 'lobby_1'}` → `WebSocket closed {closeCode: 1006, wasClean: false}` → `Could not join: no server … WebSocket error` → `Frontier server connection failed, falling back to offline freeplay` → ServerBrowser `show()`.
- Server: `PLAYER_JOIN` → `Player spawn registered` → `late-joined session lobby_1` → `Client disconnected [code=1005]` → `Session lobby_1 is a persistent frontier and stays open with no players` → `FATAL: Server WorldState is empty (source: world_delta)`.
- Also: `POST :8080/auth/mqtt-credential 503` (MQTT not configured → WebSocket fallback, OK), `GET :8080/api/commerce/entitlements 401` (no auth, OK).

## Hypotheses (verify in this order)
1. **Duplicate join / self-disconnect.** `joinLobby` (MultiplayerRuntimeCoordinator.ts:649) calls `prepareMultiplayerLobby` (line 580) which does `if (this.mpClient.connected) this.mpClient.disconnect()` (line 584). If `joinLobby`/`playOnline` runs twice (retry/reconnect), the second `prepareMultiplayerLobby` disconnects the socket that just got `JOIN_ACK` → `1005`. **Check:** log every `joinLobby` / `prepareMultiplayerLobby` / `disconnect()` call site + the `disconnected` payload reason (`disconnected_by_client`?).
2. **Sync gate never promotes.** `startInputSending` BLOCKED `(syncGateState not ready) {state:'locked'}` (line 433). `handleConnected` should set `ready`, but `tryPromoteSyncGate` (line 1659) needs the manifest; if it never comes, gate stays `waiting_manifest`/`locked` and the launch promise never resolves → offline fallback. **Check:** log `syncGateState` transitions + `handleGameStart` / `beginSyncGate`.
3. **Server persistent session empty.** `DiagnosticsHelper.logSnapshotAudit` (server/src/session/DiagnosticsHelper.ts:500) logs FATAL when `allEntities.length===0`. The persistent frontier session is exempt from the empty-session `session.stop()` guards (server/src/index.ts:572, 2102), so it ticks empty after the client drops. This is a SYMPTOM of #1/#2, not the cause — but the FATAL spam should be silenced for persistent sessions.

## Key files / lines
- Client join: `client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts` — `startInputSending` 421, `prepareMultiplayerLobby` 580, `joinLobby` 649, `handleConnected` ~1040, `beginSyncGate` 1651, `tryPromoteSyncGate` 1659, `disconnected` handler 1110.
- Client launch: `client/src/4-runtime/runtime/coordinators/GameLaunchCoordinator.ts` — `finishAureliaFrontierLaunch` ~1053, `connectToPersistentHub` → `playOnline`.
- Server session: `server/src/core/GameSession.ts` — `_broadcastWorldDelta` 3057; `server/src/session/DiagnosticsHelper.ts:500`; `server/src/index.ts:572,2102`.
- Overlay that blocks the click: `client/src/4-runtime/ui/ServerBrowser.ts` (the `disconnected` handler 179 was already gated to not reopen when never visible; `handleDisconnected` in SessionLifecycleCoordinator was gated with `hasEverConnected` — but a brief JOIN_ACK sets hasEverConnected=true, so the kick still happens via the join path).

## Acceptance test for the fix
- Two clients join `aurelia_hub` via the menu, both reach PLAY_ACTIVE, stay connected > 60 s, can move (pointerLocked=true), no ServerBrowser overlay, no `ERR_COLLIDER_SCHEMA_MISMATCH`.
- `npm run type-check`, `validate:architecture`, `validate:authority` green; a regression test that a failed/duplicate join does NOT open the ServerBrowser over a live offline world.

## Perf work already landed (do not redo)
`PROP_CHUNK_SIZE` 1024 (AureliaInstancedProps.ts); hub `renderScale` 0.5 + `internalResolutionScale` 0.5 (VerdantWorldStyle.ts + PS1RenderingPipeline.ts `applyRenderScale`); hub static cull 500 m + world-space atmosphere mount + fireflies×tier + biome zone-density (VerdantHubAtmosphere.ts, VerdantHubGroundCover.ts 330 m patch + `setVerdantZoneDensity`/`invalidate`, VerdantHubLake.ts, new VerdantZoneStyle.ts); `renderer.info` in hub snapshot (EngineDiagnostics.ts `getRenderInfo`, hubSnapshot.ts `renderInfo`, fps-scorecard.mjs); offline anti-kick guards (SessionLifecycleCoordinator `hasEverConnected`, ServerBrowser disconnected handler). Tests: hubSnapshot, VerdantFoliageRebase, VerdantZoneStyle, VerdantHubGroundCover, VerdantHubLake, CullingRegistrationInstanced, VerdantWorldStyle.

## Measure FPS
`setInterval(()=>{const s=window.__Engine.getGameLoopStats(),d=window.__Engine.getEngineDiagnostics().getDiagnostics();console.log(`fps=${s.fps} render=${s.lastRenderMs}ms drawCalls=${d.drawCalls}`)},1000)` in the browser console while in the hub.

---

## RESOLUTION (2026-12-06, server-connect continued)

Reproduced live (Playwright, real menu → AURELIA HUB → create character → ENTER, real
`ws://localhost:8080`) and found the "can't move / falls back to offline" symptom is **two
independent one-line drifts**, both in the "a builder did the right thing and a later pass
silently undid it" family. The server and a single clean WS join are fine (verified with a
headless `ws` client: a lone join stays connected, `readyState=1` after 8 s). Neither
original hypothesis (duplicate join / self-disconnect) was the cause.

### Bug 1 — the READY action name (match never started)
`MultiplayerClient.setReady` sent `action:'READY'`; the server's lobby-action set
(`server/src/index.ts` `lobbyActions`) and `LobbyManager.handleLobbyAction` switch on
`'LOBBY_READY'`. A bare `'READY'` is in neither, so it fell through to
`sessions.get(sessionId)?.handleAction(...)` and — while the room is `'waiting'` and no
session exists — was dropped in silence. The player never became ready, the countdown never
started, **no `GAME_START` was ever sent**, and the client sync gate stayed `'locked'` for
the whole session → `INPUT BLOCKED sendEnabled=false` forever → cannot move.
Commit `8bf672ef` had changed it from the correct `'LOBBY_READY'` under a false comment.
Fix: `setReady` sends `'LOBBY_READY'` again.
Guard: `test/client/engine/network/MultiplayerClient.readyAction.test.ts` (2 tests, mutation-checked).

### Bug 2 — ERR_COLLIDER_SCHEMA_MISMATCH at GAME_START (the socket drop)
With bug 1 fixed, `GAME_START` arrives but the socket closes ~600 ms later with
`ERR_COLLIDER_SCHEMA_MISMATCH: server geometry (60545c34) != client 272af78e`. The playOnline
frontier path builds the world **before** it connects (`preserveActiveWorld`), so
`declaredStructureBoxes` is already populated when GAME_START validates. The GAME_START
protocol check compared those builder boxes against the server's **shared-table** hash. The
docblock says that stage "PROVES VERSION PARITY ONLY" — it must answer from the same shared
table the server hashed.
Fix: `CollisionAuthoritySystem.getLocalColliderChecksum(mapId, …)` for overworld maps returns
`getAureliaStructureColliderChecksum()` (shared table) at protocol time; the no-map (post-build)
path still returns the builder boxes for `verifyRemoteColliderChecksum`'s drift check.
Guard: new case in `test/network/CollisionAuthoritySystem.test.ts` (mutation-checked).

### Verified live after both fixes
`GAME_START` → `startInputSending ENABLED (multiplayer mode)` → `Frontier MP world ready
{children:1321}` → `multiplayer spawn seed {source: server_authoritative}` → socket stays up
(receives WORLD_STATE / ENTITY_SPAWNED / INVENTORY_SYNC / FULL_SYNC_DATA), `appState:in_game`.

### Still open (NOT a blocker, follow-up)
`runMultiplayerMatchLaunch` (GameLaunchCoordinator) rebuilds the frontier a **second** time on
GAME_START even though the `preserveActiveWorld` launch already built it — a "two builders of
one launch" shape. Input is enabled and the session is stable, but the player watches a second
~30–60 s load. The clean fix is to thread `preserveActiveWorld` into `startMultiplayerMatch` and
skip the character gate + `hardResetRuntimeState` + rebuild when the launch already owns the
world. Left out of this pass because it touches the launch coordinator's ordering and the core
connect+move goal is met.

### RESOLVED (2026-12-06, double load)
The follow-up above is fixed. `finishAureliaFrontierLaunch` now sets a one-shot
`multiplayerWorldOwned` flag right before it connects (and clears it on the offline-fallback
path so it cannot leak into a later server-browser match). `runMultiplayerMatchLaunch` consumes
the flag at the top: when set, it does only the non-destructive multiplayer setup
(`setActiveMapCollisionLayout`, `enableMultiplayerFeature`, `setPendingMatchResetMode`,
`setRuntimeMetricsSession`, state transition) and returns — no character gate, no
`hardResetRuntimeState`, no second build. The launch that owns the world spawns, binds and
enables input.
Verified live (real menu → AURELIA HUB): `Frontier geometry BUILT` fires **once** (was twice),
`Frontier MP world ready` is gone, `skipping duplicate build` logged once,
`startInputSending ENABLED`, zero `INPUT BLOCKED`, socket stays connected, `appState:in_game`.
Guard: 3 cases in `test/client/engine/runtime/GameLaunchCoordinator.multiplayer.test.ts`
(skip rebuild+reset when owned, consume the flag so a later match builds, normal path still
builds) — mutation-checked (disabling the guard fails 2).

### Gates run
`npm run type-check` (server+client exit 0), `validate:architecture` (doctrine OK),
`vitest` on MultiplayerClient / LobbyManager / MultiplayerRuntimeCoordinator / CollisionAuthoritySystem
(72 + 8 passing), both new guards mutation-checked.