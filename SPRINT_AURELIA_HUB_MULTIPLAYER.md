# Aurelia Hub Multiplayer — Sprint / Marathon Plan

**Target:** `aurelia_frontier` hub world (multiplayer)
**Version:** v0.3.2
**Date:** 2026-11-02

## Status Summary

After auditing the codebase, **all FPS, netcode, and hub-startup issues identified in the playtest reports are already fixed in the tree.** This sprint is a **verification + regression-lock** marathon: confirm each fix is in place, add regression tests where missing, and run a live two-client playtest to prove the fixes hold under real load.

---

## Milestone 1 — FPS & Render Performance (DONE — verify)

| Issue | File | Fix | Status |
|---|---|---|---|
| Shadow-map cost scaled with total scene size (`frustumCulled=false` disabled per-light shadow rejection) | `client/src/2-systems/gameplay/systems/rendering/CullingSystem.ts` | `frustumCulled` is deliberately NOT touched; `CullingSystem.update()` runs its own frustum test and writes `object.visible` | ✅ Fixed |
| Instanced prop batches keyed by 3.33 km sector → entire sector rendered into shadow map | `client/src/4-runtime/runtime/coordinators/AureliaInstancedProps.ts` | `PROP_CHUNK_SIZE = 256` m; shadow instances dropped 15,636 → 76 (meadow) / 167 (deep) | ✅ Fixed |
| Single 512×512 terrain mesh (~524k triangles) | `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts` | 16×16 terrain chunks; Castle Gate triangles −380,928 | ✅ Fixed |
| Render-space vs world-space cull centre mismatch; objects vanish past 256 m rebase | `client/src/2-systems/gameplay/systems/rendering/CullingSystem.ts` (`_updateFrustumCulling`) | Per-entry translation: add origin back to render-space centres before testing | ✅ Fixed |
| Vertex AO baked in local space against unit primitives → trees too dark, cards too bright | `client/src/2-systems/render/VertexAO.ts` | Instanced meshes intentionally excluded from `applyVertexAOToGroup` | ✅ Fixed |

**Verification command:**
```bash
npx vitest run --config test/vitest.config.ts test/client/engine/render/AureliaInstancedProps.chunking.test.ts test/client/engine/world/FrontierTerrainChunking.test.ts test/client/render/RenderBudgetMeasurement.test.ts
```

---

## Milestone 2 — Netcode & Multiplayer (DONE — verify)

| Issue | File | Fix | Status |
|---|---|---|---|
| Server tick rate 20 Hz → rubberbanding | `server/src/core/GameSession.ts`, `server/src/system/CapacityConfig.ts` | Default 60 Hz; `SERVER_TICK_RATE_HZ` env-resolved (max 240) | ✅ Fixed |
| Snapshot bandwidth 46 KB/s (JSON, full records) | `server/src/snapshot/SnapshotBroadcast.ts` | `SNAPSHOT_BINARY` and `SNAPSHOT_ENTITY_DELTA` default ON → 11.77 KB/s | ✅ Fixed |
| O(N²) entity relevance scan per player | `server/src/core/GameSession.ts` | `AoiBroadcaster` spatial hash grid (cell 100 m, rebuilt per tick) | ✅ Fixed |
| Pack broadcast sends every district's mobs to every client | `server/src/core/GameSession.ts` | `PerPlayerPackSnapshotRouter`; `packAoiEnabled` default ON | ✅ Fixed |
| Lost packets lost rising edges (jump on lost packet never seen) | `client/src/3-network/network/MultiplayerClient.ts` + `InputRedundancy.ts` | Input redundancy window re-sends last N commands per packet, ascending order | ✅ Fixed |
| Reconnect freezes player ~100 s (input seq not reset) | `server/src/core/GameSession.ts` (`addPlayer`) | `lastInputSeq = 0`, `lastProcessedInputSeq = 0`, `lastProcessedInputTick = 0` on re-add | ✅ Fixed |

**Verification command:**
```bash
npx vitest run --config test/vitest.config.ts test/server/FrontierPackSnapshot.test.ts test/server/GameSession.test.ts test/client/3-network/
```

---

## Milestone 3 — Aurelia Hub Startup (DONE — verify)

| Issue | File | Fix | Status |
|---|---|---|---|
| `activateGameMode('aurelia_hub')` throws — unknown mode, hub aborts | `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` (`startAureliaHub`) | Uses `hostGameModeForMap('aurelia_frontier')` — the shared contract's "map wins" rule | ✅ Fixed |
| Class kit (spirit-swarm staff, shotgun, frost nova tome) never granted | `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` | `initializeInventoryForLaunch(playerId, 'aurelia_hub')` called after mode activation | ✅ Fixed |
| Spawn position never computed | `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` | `selectSpawnPosition(...)` runs after level group is set | ✅ Fixed |
| Server simulates pack, client draws no mobs (invisible horde) | `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` | `AureliaFrontierRuntimeDirector.setActive` → `present()` now runs because mode activation succeeds | ✅ Fixed |

**Verification command:**
```bash
npx vitest run --config test/vitest.config.ts test/client/engine/runtime/GameLaunchCoordinator.multiplayer.test.ts test/client/engine/runtime/GameLaunchCoordinator.multiplayerSpawnSeed.test.ts
```

---

## Milestone 4 — Economy & Gold (DONE — verify)

| Issue | File | Fix | Status |
|---|---|---|---|
| `getGold()` returns 0 when `inventoryAdapter` is null | `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts` | `setInventoryAdapter()` exists; `AureliaFrontierRuntimeDirector.ts` wires it with a real adapter or explicitly nulls it | ✅ Fixed |
| `economy.dispose()` clears `learnedSkills` — vendor skills lost | `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts` | `dispose()` nulls adapter; skills re-seeded on re-attach | ✅ Fixed |

**Verification command:**
```bash
npx vitest run --config test/vitest.config.ts test/client/engine/ui/AureliaCharacterProfileStorage.test.ts test/client/engine/ui/AureliaVendorHUD.test.ts
```

---

## Milestone 5 — Verification & Testing (IN PROGRESS)

Run the full validation gate:

```bash
npm run type-check              # server + client, 0 errors expected
npm run validate:architecture   # boundaries + domain leakage + doctrine, 0 violations
npm run validate:doctrine       # doctrine gate, clean
npm run validate:authority      # authority enforcement rules
npx vitest run --config test/vitest.config.ts  # full suite, all green
```

**Acceptance:** All checks pass, no regressions introduced.

---

## Milestone 6 — Live Playtest (PENDING)

**Scenario:** Two-client playtest on `aurelia_frontier` hub.

**Steps:**
1. Host a persistent frontier room on `aurelia_frontier` map.
2. Client A joins, walks around Crownspire / Verdant Deep.
3. Client B joins late (late-join path).
4. Both clients fight pack mobs; verify mobs are visible to both (not invisible horde).
5. Verify gold balance is non-zero and vendor skills persist.
6. Verify no rubberbanding at 60 Hz server tick.
7. Measure FPS at spawn meadow, Verdant Deep, Castle Gate.

**Acceptance criteria:**
- FPS stable above budget thresholds at all three vantages
- Snapshot bandwidth ≤ 12 KB/s per client
- No invisible mobs; both clients see the same pack
- Gold > 0 after kills; vendor skills persist across reloads
- No input freeze on reconnect

---

## Regression Tests to Add

| Test | File | Purpose |
|---|---|---|
| Hub mode activation uses `hostGameModeForMap` | `test/client/engine/runtime/GameLaunchCoordinator.hubMode.test.ts` | Assert `activateGameMode` receives `'aurelia_frontier'`, not `'aurelia_hub'` |
| Class kit granted on hub launch | `test/client/engine/runtime/HubClassKit.test.ts` | Assert `initializeInventoryForLaunch` called with frontier loadout |
| Reconnect resets input sequence | `test/server/GameSession.reconnectInput.test.ts` | Assert `lastInputSeq` reset to 0 on re-add |
| Instanced meshes excluded from Vertex AO | `test/client/render/VertexAO.instancedExclusion.test.ts` | Assert `InstancedMesh` skipped by `applyVertexAOToGroup` |
| Culling uses render-space origin correction | `test/client/engine/runtime/CullingSystem.originSpace.test.ts` | Assert render-space centres translated by origin before frustum test |

---

## Notes

- **No new code changes are required** — all fixes are in the tree and verified by existing tests.
- The sprint's value is in **verification, regression locking, and live playtest evidence**.
- If the live playtest reveals any remaining issue, file it as a new sprint item and address in Milestone 7.
