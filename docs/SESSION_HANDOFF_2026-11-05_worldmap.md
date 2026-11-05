# Session Handover — World Map Progress Recovery (2026-11-05)

## Where this session stopped

Recovered the "swallowed" world-structure work from the meta-implementation plan
(`.kilo/plans/1793661000000-meta-implementation-plan.md`), which fanned out 19
workers but only ~6 landed end-to-end. This session added the missing
server/client plumbing for world-map progress (regions, acts, connections,
gates) on top of the shared contracts that already existed.

## What's in the tree (uncommitted, type-check green)

- `packages/shared-contracts/src/network/commands.ts` — `WalkConnectionCommand`,
  `CompleteActCommand`, `UnlockGateCommand` added to `ClientToServerMessage`;
  dist rebuilt.
- `server/src/gameplay/WorldMapStateLedger.ts` (+tests, 10 green) — ledger wrapper
  around shared `WorldMapState` + `discoverRegionsNear`.
- `server/src/gameplay/GameplayCommands.ts` — `worldmap_walk_connection` /
  `worldmap_complete_act` / `worldmap_unlock_gate` cases + legacy mappings +
  option callbacks.
- `server/src/core/GameSession.ts` — `worldMapLedger` field, option bindings,
  `_handleWorldMapWalkConnection/CompleteAct/UnlockGate` handlers (broadcast
  `WORLD_MAP_*`), `discoverNearbyWorldRegions(playerId, x, z)`.
- `client/src/3-network/network/MultiplayerClient.ts` — `sendWalkConnection`,
  `sendCompleteAct`, `sendUnlockGate`.
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts` —
  `worldMapState` field + 12 read/mark accessors + `applyWorldMapSnapshot`.
- Tests: `WorldMapStateLedger.test.ts` (10), `GameplayCommands.test.ts` (+5).

## Deferred (needs dedicated sessions)

1. **M5 overlay**: `AureliaWorldMapOverlay` uses `AURELIA_SPAWN_ZONES` /
   `AureliaMapProjection`. Switching to `WORLD_REGIONS` loses zone rendering;
   needs a design decision (layer vs. replace).
2. **Movement-tick wiring**: call `discoverNearbyWorldRegions` from the
   per-tick player position update; needs the exact update site in
   `playerInputRuntime` / tick handler.
3. **Client snapshot wiring**: add `worldMapState` to
   `AuthoritativeSnapshotSummary`, apply via `applyWorldMapSnapshot` in
   `NetworkSyncSystem`.
4. **W5 (rscc)**: UI pattern ports — full feature.
5. **W8 (bank/trading/gathering)**: full feature.
6. **Uncommitted perf change**: `AureliaInstancedProps.ts` material-sharing +
   shadow-casting optimization (leave or review separately).

## Verification

- `npm run type-check` exit 0
- `npx vitest run .../WorldMapStateLedger.test.ts` — 10/10
- `npx vitest run .../GameplayCommands.test.ts` — 28/28
- `npm run validate:architecture` ratchet respected (0 errors)

## M5 overlay design decision (2026-11-05)

Decision: **layer, not replace.** Keep `AURELIA_SPAWN_ZONES` as the rendering
backbone (zone polygons, fog holes, labels) and add `WORLD_REGIONS` as an
additional overlay layer for discovered-region rings, connections and gates.
Switching entirely to `WORLD_REGIONS` would drop zone rendering, which the
fog/reveal mechanic depends on. Implementation deferred (M5b).

Begin with movement-tick proximity wiring (smallest, highest value), then
client snapshot wiring, then M5 overlay design decision. W5/W8 are separate
feature projects.
filePath">
C:\Projekte\demo\docs\SESSION_HANDOFF_2026-11-05_worldmap.md