# Fix Plan — aurelia_hub Loading Stuck + {0,1,0} Flash

**Goal:** Entering aurelia_hub should load directly to the hub spawn without flashing the crownspire citadel at `{0,1,0}` with spawn-point circles, then showing a loading screen that seems stuck.

**Agent:** client-gameplay

**Evidence from playtest (Global preconditions + Session A):**
- Precondition: "`aurelia_hub` loads and you spawn into the world" — partially: briefly sees HUD + red square, then loading screen.
- `A1.3 Spawn` — "briefly see the sky, then the player in the 0 1 0 coordinates inside the crownspire citadel with the buggy circles that show spawn points or smth.. before going into the loading screen"
- `A1.4 Loading` — loading screen appears and dismisses but with the `{0,1,0}` flash first.

**Code to inspect:**
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts:1281-1339` — `startAureliaHub`, especially `:1322` `activateGameMode(hostGameModeForMap('aurelia_frontier'))` and `:1333` `syncOrPossessLocalPlayer(spawnPosition)`.
- `client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator.ts:222` — `activateGameMode` implementation; unknown mode throw.
- `packages/shared-contracts/src/gameplay/session.ts:34-40` — `hostGameModeForMap` ("the map wins" rule).
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts:311` — `getEngineMode` editor vs play.

**Steps:**
1. Reproduce: Main Menu → Play → Frontier → START → aurelia_hub. Observe `{0,1,0}` flash + loading screen.
2. Confirm `hostGameModeForMap('aurelia_hub')` returns `'aurelia_frontier'` (the shared contract rule).
3. Trace the sequence: build hub → set active level group → register culling → set player id → activate game mode → initialize inventory → spawn. Identify where the `{0,1,0}` flash comes from (likely a temporary spawn at origin before `syncOrPossessLocalPlayer` moves the player).
4. Fix: ensure the player spawns directly at the hub spawn point, not at `{0,1,0}` first. Possibly defer player entity creation until the spawn position is resolved.
5. Confirm loading screen doesn't appear stuck (it may just be the world build taking time; verify it dismisses).

**Verification:**
- Enter aurelia_hub: no `{0,1,0}` flash, spawn directly at hub spawn, loading screen appears and dismisses cleanly.
- `npm run type-check`
- `npm run validate:architecture`
- Re-run Session A1.1–A1.4 from the playtest plan: all Worked? = Y

**Playtest reference:** `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Global preconditions, Session A A1.1–A1.4)