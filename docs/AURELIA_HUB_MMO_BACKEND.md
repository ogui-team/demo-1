# Aurelia Hub / Shared MMO Backend — Explicit Design (v0.3.2 working state)

## Goal
Run Aurelia as a **shared MMORPG-style backend**: a permanent server-hosted hub/overworld that players connect to, with **instanced dungeons entered via teleporter/portal**. Initial Hetzner target: **16 concurrent overworld players** in one shared session, measured and tuned upward only after observing tick time, CPU, RSS, and snapshot bandwidth.

## Current explicit topology

### 1) Client `aurelia_hub` launch (client-side hub entry)
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` `startAureliaHub(...)`
- Builds/reuses the Aurelia hub world locally (`ClientWorldRuntimeCoordinator.buildPersistentHub`).
- Runs character select, snapshots hub buffer, initializes local player/inventory/input.
- Activates non-combat `ffa` for the hub lobby feel (frontier combat pack director is not the hub mode).
- Connects to the shared multiplayer backend via `connectToPersistentHub` → `MultiplayerRuntimeCoordinator.playOnline(...)`.

**Explicit:** this is a client entry flow. The *permanent shared world* is the server room/session it joins.

### 2) Persistent shared overworld (live server authority)
- **Client:** `MultiplayerRuntimeCoordinator.playOnline()` joins/hosts the shared frontier by map (`AURELIA_FRONTIER_MAP_ID` / `aurelia_frontier`), `persistent: true`, late join allowed.
- **Server live runtime:** `server/src/system/LobbyManager.ts` (rooms, persistent room reuse/retention, caps) + `server/src/index.ts` (WebSocket/room/session wiring) + `server/src/core/GameSession.ts` (authoritative simulation, snapshots, frontier pack runtime, persistent behavior).
- **Contracts:** `packages/shared-contracts/src/gameplay/session.ts` (`hostGameModeForMap`, `persistent` round semantics — no timer/kill-limit teardown sentinels via `persistent` flag).

**Explicit dungeon answer:** dungeons are **not** in the same overworld instance by default. They are **separate instanced sessions/rooms entered via a teleporter/portal**. This matches MMORPG needs: party isolation, reset/seed control, encounter state, and independent scaling.

### 3) Dungeon foundations (now explicit, partially wired)
- **Shared contracts:** `packages/shared-contracts/src/world/dungeon-portals.ts`
  - `DungeonPortalDefinition` (authored portal, world position, interact radius, `topology: 'separate_instance_via_portal'`)
  - `SUNWELL_DUNGEON_PORTAL` near Sunwell spawn (`178+15, 128-15`), outside vendor auto-open/NPC offset ranges.
  - `DungeonInstanceRequest/Allocation/Result` shapes for future network transition protocol.
  - `MMO_HETZNER_STARTER_PROFILE`: 16 overworld players, instanced dungeons (default 5), `persistent_overworld_plus_instanced_dungeons`.
- **Client world marker:** `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts` places dungeon portal visuals/metadata from `AURELIA_DUNGEON_PORTALS` (tagged `isDungeonPortal`, `portalId`, `dungeonId`, topology metadata). Full interaction/network transition is a follow-up.
- **Server allocation policy:** `server/src/match/HubSessionMatchmaker.ts`
  - Pure in-memory hub/dungeon instance allocation (hub sharding by `maxPlayersPerHub`, dungeon instances max players/seed).
  - `allocateDungeonInstance(...)` returns an explicit allocation (`separate_instance_via_portal`).
  - **Important:** `HubSessionMatchmaker` is currently an **allocation/routing layer**, not the live `LobbyManager`/`GameSession` runtime owner. The live server uses `LobbyManager`/`GameSession`. Integrating dungeons fully means provisioning real LobbyManager rooms/GameSessions from these allocations and implementing client room/session transition.

### 4) Existing dungeon generation/orchestration code (client-side foundations)
- `client/src/1-kernel/dungeon/BSPDungeonGenerator.ts` — deterministic BSP tile/room/corridor generation from `WorldSeed`.
- `client/src/1-kernel/dungeon/DungeonGraphResolver.ts` — assigns entrance/boss/exit/treasure/key roles.
- `client/src/2-gameplay/dungeon/DungeonFloorOrchestrator.ts` — floor/room clear, doors, mob spawning hooks, events (data/orchestration layer).
- `client/src/assets/prefabs/dungeon_*.json` — corridor/corner/ritual room/vertical shaft prefabs.

These are useful for building dungeon content/instances; they are not yet the server-authoritative streamed dungeon runtime.

## Hetzner 16-player starter profile (explicit)
- Target: **16 concurrent players** in the persistent overworld session.
- Client shared frontier host request: `SHARED_FRONTIER_MAX_PLAYERS = MMO_HETZNER_STARTER_PROFILE.targetConcurrentOverworldPlayers` (16) in `MultiplayerRuntimeCoordinator`.
- Server capacity is env-resolved (`server/src/system/CapacityConfig.ts` / `RoomCapacity.ts`). Recommended starter env for the rented box:
  - `MAX_PLAYERS_PER_PERSISTENT_ROOM=16` (or measured value)
  - `MAX_PLAYERS_PER_ROUND_ROOM=16`
  - `MAX_SESSIONS_PER_PROCESS` sized for 1 overworld + N dungeon instances (measure memory/tick cost)
  - Keep `SERVER_TICK_RATE_HZ` at a stable measured value (default 60; do not raise blindly)
- Do **not** treat defaults/caps as MMO scale guarantees. `RoomCapacity` documents measured caveats; 256 players/session is not a measured Hetzner target and has heap/bandwidth implications.

## Fully server-streamed MMORPG world — explicit roadmap
Current state is **server-authoritative session state** (players, mobs, snapshots, game rules as implemented) with **client-built/generated visuals** for large world content. A fully server-streamed MMORPG requires:

1. **Authoritative world partitioning/streaming**: server owns world/chunk state of record; clients receive interest-managed chunk/entity deltas (AOI grid exists; extend to world content streaming).
2. **Instance service integration**: `HubSessionMatchmaker`/new instance manager provisions real `LobbyManager` rooms + `GameSession`s for dungeons; return join tokens/descriptors; handle party routing and cleanup.
3. **Portal transition protocol**: explicit WS/HTTP messages for `ENTER_DUNGEON_PORTAL`, server validation (proximity/party/cooldown/capacity), instance allocation, client unload/load/handshake to dungeon session, return/exit handling.
4. **Persistence model**: explicit durability for character progression, inventory, quest/map state, dungeon lockouts/checkpoints, overworld state snapshots. Define what survives disconnect, idle unload, and server restart.
5. **Observability & ops**: per-session tick/CPU/RSS/snapshot bytes, player counts, instance counts, snapshot age/save failures, admin controls. Required for a permanent rented server.
6. **Security/anti-cheat**: all movement, combat, loot, instance entry, and economy remain/ become server-authoritative; validate portal proximity and transition intents.
7. **Scale path**: from 16-player single overworld + instanced dungeons to sharded/instanced overworlds, cross-instance transfer, and distributed matchmaking only after single-box limits are measured.

## Tests added for this slice
- `test/shared/dungeon-portals.test.ts` — Sunwell portal contract near spawn, outside auto-trigger ranges, explicit topology/profile.
- `test/server/match/HubSessionMatchmaker.dungeon.test.ts` — dungeon instance allocation for Sunwell portal and 16-player hub shard overflow behavior.
- Existing `test/server/match/HubSessionMatchmaker.test.ts` kept passing (fixed missing `vi` import in that test file context).

## Sunwell dungeon entry test (current, explicit)
Automated: the Sunwell test portal is defined in shared contracts and allocated by the server-side matchmaker as a **separate instanced dungeon** (`maxPlayers 5`, seeded).  
Manual follow-up once transition protocol is wired: walk to the portal marker near Sunwell spawn (`~(193,113)` world coords, labeled “SUNWELL CATACOMBS (TEST)”), interact, confirm client transitions to a dungeon instance and can return to overworld.

## Open decisions / TODOs
- Wire `HubSessionMatchmaker.allocateDungeonInstance` to live `LobbyManager`/`GameSession` provisioning.
- Add `ENTER_DUNGEON_PORTAL`/instance handoff network messages and client session transition.
- Decide dungeon authority: server-generated from seed (deterministic BSP/DungeonGraph) vs authored templates; for server streaming, prefer server-generated/validated layouts.
- Make idle-unload/snapshot-before-unload policy explicit and tested for persistent overworld and dungeon instances.
- Remove or fully repurpose `HubSessionMatchmaker` singleton ambiguity; keep one explicit owner for live room allocation.