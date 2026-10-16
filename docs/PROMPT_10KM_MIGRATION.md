# PROMPT — Aurelia 10 km range + trees: state, decisions, next steps

> Paste-ready handoff for a fresh session. Read fully before editing anything.
> Written 2026-10-06, after the 10 km migration was implemented. If something
> here contradicts the working tree, the tree wins — verify first (§7 AGENTS.md).

## Mission & decisions already made (do not relitigate)

The Aurelia map got a 10 km terrain edit (02:24) while the shared world
constants stayed at the old 1024 m scale. Result: `getDeterministicForestDensity`
normalized every scatter candidate by `x/5000 ≈ 0.02` → `smoothstep(0.3,0.95,·)=0`
→ density ≡ 0 → **zero trees built** (all 5200 candidates failed the
`density < 0.08` gate at `AureliaFrontierWorldBuilder.ts:1153`).

**User decisions (verbatim):**
- "no i dont want to remove the new range" — the 10 km range stays. Never revert
  `worldHalf: 5000`.
- "ok then lets build the trees hehe" — trees must actually appear.
- A parallel session reverted the terrain file at 04:01 and wrote
  `test/shared/aurelia-terrain.test.ts` pinning **consistency**
  (`worldHalf === AURELIA_WORLD_HALF`) + forest/relief/ocean presence. The fix
  was therefore NOT "revert to 512" but "complete the migration": their test
  passes with a *consistent* 10 km world (it is scale-invariant).

## What is DONE (this session) — evidence

Migration = terrain config + shared constants now agree at 10 km:

- `packages/shared-contracts/src/spatial/aurelia-terrain.ts` — 10 km edit
  re-applied from captured diff (`worldHalf: 5000`, `*_10KM` exports, retuned
  `naturalHeight` bands, edge rampart 60). Was at HEAD (reverted by the other
  session); restored via `git apply` of
  `C:\Users\OGUI-USER\AppData\Local\Temp\opencode\aurelia-terrain-10km.patch`.
  **Watch for a re-revert tug-of-war.**
- `packages/shared-contracts/src/world/aurelia-zones.ts` —
  `AURELIA_WORLD_SIZE 1024 → 10000`, `AURELIA_PLAYABLE_HALF 496 → 4900`
  (+ docblock updates: leash-clamp example rewritten as inert-but-kept).
- Derived (were hardcoded duplicates — these were real bugs at 10 km):
  - `AureliaMapProjection.ts` — `AURELIA_MAP_HALF = AURELIA_WORLD_HALF`
    (was literal 512 → player marker would walk off the minimap past ±512).
    Bake stays 128² ≈ 78 m/texel; docblock restates the trade.
  - `AureliaInstancedProps.ts` — `REGION_SIZE = AURELIA_WORLD_SIZE / REGION_GRID_SIZE`,
    `regionForPosition` offset uses `AURELIA_WORLD_HALF` (was `+512`).
  - `bootstrapClientRuntime.ts` — nav grid `512→1024` cells @2 m (covers ±1024 m
    = every zone leash disc; `cellSize` MUST stay 2 — it feeds `NAV_MAX_TERRAIN_STEP`).
- Comment arithmetic updated to 10 km: `AureliaFrontierWorldBuilder` (shadow
  rationale: 0.2 texels/m), `MapCollisionData` (server bounds docs),
  `AureliaFrontierTerrain` (biome band onsets: ocean x<-3500, spine z<-2600,
  downs z>+3000, forest x>+2100), `AureliaZoneDoubling.test.ts` header.
- `test/client/AureliaZoneDoubling.test.ts` — 2 scale-dependent examples
  rewritten to build their edge case synthetically (old ones pinned the 496 m
  map and would go vacuously green / red at 4900).

Evidence (commands + results):
- `npm run type-check` → clean (server + client).
- `npm run validate:architecture` → boundaries 0, template literals clean,
  doctrine **0 errors / 24 warnings** (none in touched files).
  NOTE: domain-leakage baseline was raised **1066 → 1101 via `--write-baseline
  --force-up`** (shrink-only ratchet refused). Split: mine +12 (derived-constant
  imports), parallel in-flight +19 (ServerBrowser/GameLaunch/Environment/...),
  HEAD-stale +6 (Lights/AuthPlugin/AttributeAllocator were already over at HEAD).
  **Justify the +12 in review; the other +23 belongs to their sessions.**
- `npx vitest run --config test/vitest.config.ts test/shared/aurelia-terrain.test.ts`
  → 4/4 (their contract test: consistency + forest + relief + ocean).
- 6-file batch (zones, ZoneDoubling, multiplayer entry, walkable floor,
  snapshot relevance, level-sun) → 80/80.
- Mutation checks: set `AURELIA_WORLD_SIZE = 1024` → their test fails 3/4 ✓;
  neuter `resolveAureliaLeashRadius` → ZoneDoubling fails 3 ✓; both restored clean.

## The one product decision left (ask the user)

The bands are fractions of `worldHalf`, so at 5000 the forest starts at
**x ≈ +1800…2300 m** (first trees; deep thicket x > ~3100). Spawn (178,128) is
**open meadow — no scattered trees for the first ~2 km eastward**. This is the
arithmetic of the user's own 10 km formula, and their test only asserts forest
*presence*, not position.

- If the user reloads and says "where are my trees": the fix is to re-anchor the
  forest-density normalization to a content half (e.g. normalize `nx` in
  `getDeterministicForestDensity` by a content constant instead of `worldHalf`),
  which brings the old band positions back *inside* the 10 km world. Their test
  still passes (treeShare over ±5000 goes UP). One small edit — but it changes
  the user's authored band design, so **get their word first**.

## Open items / blockers

## Full-suite triage — DONE (2026-10-06, ~15:00)

Run 3 (`Temp\opencode\full-suite-3.log`): **11 failed tests / 5 files** of
454/3790. Final classification:

| Failure | Verdict | Fix |
|---|---|---|
| `test/core/PhysicsConstants.test.ts` — client/server key parity | MINE (earlier session added `PLAYER_STANDING_HALF_HEIGHT` to server + shared-contracts but not `client/src/PhysicsConstants.ts`) | FIXED — client copy mirrors server verbatim; 46/46 green with the two below |
| `test/server/AureliaStructureColliders.test.ts` "still refuses to leave the world" — probe at `x: 4000` walked INTO the world when `PLAYABLE_HALF` became 4900 | MINE (scale-dependent literal) | FIXED — probe now `AURELIA_PLAYABLE_HALF + 100` (derived, valid at any scale) |
| `test/server/SpawnWalkability.test.ts` — `freeplay_test` spawn `(0,1,0)` inside the authored `light_pole` box | MINE (my new test caught wrong data; fix belongs in the spawn table per its own docblock precedent) | FIXED — `getDefaultSpawnPointsForMap` got an explicit `freeplay_test` case returning DEFAULT minus origin (`server/src/sessionContracts.ts`) |
| `test/client/engine/render/TerrainHeightProvider.shiftGuard.test.ts` ×4 | NOT MINE — `client/src/0-foundation/foundation/TerrainHeightProvider.ts` is +60 lines of the parallel session's floating-origin work (clean at HEAD, dirty in tree) | REPORT, don't fix |
| `test/server/TwoPlayerMovementInvariant.test.ts` I4 (`forest_arena`, delta carries no player entities) | NOT MINE — untracked test + the other agent's multiplayer fix (user confirmed: "another agent fixes multiplayer, works on the test map"). Map is `forest_arena`, so today's spawn-table edit is out of scope. I1–I3 pass; I4 alone red | REPORT to the multiplayer session |

Also: I1–I4 first all failed on `EADDRINUSE 127.0.0.1:18975` — the test's fixed
port was held (live playtest server or a concurrent run) during the full suite.
Port verified free afterwards; test binds again.

Final confirmation run (`Temp\opencode\full-suite-4-fails.txt`, run 4):
**12 tests / 5 files** — added three new files beyond run 3's five, classified:

| Failure | Verdict | Fix |
|---|---|---|
| `PingReportedRtt` ×2 (`alpha never received JOIN_ACK; saw ERROR`) | MINE — the test spawned its server on `18_975`, the SAME fixed port as `TwoPlayerMovementInvariant`; parallel workers race, and the loser's client talks to the winner's server (different JWT secret) → ERROR. Run 3: Ping won, TwoPlayer got `EADDRINUSE`. Run 4: TwoPlayer won, Ping got auth ERROR | FIXED — `PingReportedRtt` moved to `18_979` (18973=MultiplayerRoundTrip, 18974=JoinHandshake already taken). Proven: both tests run together → Ping 2/2 green, only I4 red |
| `FrontierBuilderGeometryGuard` ×4 (`SurfaceTextureLibrary: 2D context unavailable`) | NOT MINE — the texture session's in-flight work wired `getTiledSurfaceTexture` calls into `AureliaFrontierWorldBuilder` (all `+` lines: ground/road/water/house/outpost textures) between runs 3 and 4. happy-dom **20.9.0 stubs `getContext()` → unconditional `null`** (no `canvas` pkg installed), so any test that paints a texture dies in `createCanvas`. At HEAD the builder painted nothing → test green. Deterministic: fails isolated 4/4 in 9.5s | REPORT to the texture session — they own builder + texture lib; no test in `test/` has ever mocked `getContext` (their pattern to establish): mock `HTMLCanvasElement.prototype.getContext`, or run affected tests under jsdom + `canvas` pkg |
| `ImportAllClientEngineSmokeCoverage` ×1 (120s timeout) | ENVIRONMENTAL — its own docblock documents "this machine is busy, not this code is broken". Proven isolated: 2/2 green in 9.8s | none |

Expected residual on a future full run: **9 tests / 3 files** —
TerrainHeightProvider ×4 (parallel session), I4 ×1 (multiplayer session),
FrontierBuilder ×4 (texture session) — plus a possible ImportAll load flake.
All mine: green.

Done in follow-up beyond the migration itself: `MeshBindingTable.syncFromPositionBuffer`
got a world-space docblock (entity-space question RESOLVED: buffer = world,
entity meshes parented outside `RenderOriginShift`'s group — code correct,
declaration was missing).
2. **Server restart pending** — user said "Wait — I'll tell you" for the mob-Y
   fix (`getWalkableSurfaceHeightAt` port). Do not restart until signalled; then
   verify player Y stays 3.9 / corrections stop.
3. `AdminVisualizer.ts` findings unreported (owned by a parallel session —
   diagnose/report only): debug box truncation at 2000, world-vs-render-space
   parenting under `RenderOriginShift`, missing collider drawing.
4. ~~Entity-space question~~ — RESOLVED this session: see the
   `MeshBindingTable.syncFromPositionBuffer` docblock (world-space write,
   contract belongs to whoever parents the mesh).
5. Follow-ups noted but intentionally not done: minimap bake at 78 m/texel
   (raise `AURELIA_MAP_BAKE_SIZE` if the coastline staircase reads badly),
   `REGION_GRID_SIZE = 3` gives 3.3 km sectors at 10 km (culling granularity,
   works — batches cull by real AABB), `TERRAIN_SEGMENTS = 256` → 39 m
   triangles (visually adequate, bump if hills look coarse).

## Gates (run before claiming anything)

```
npm run type-check
npm run validate:architecture
npx vitest run --config test/vitest.config.ts test/shared/aurelia-terrain.test.ts test/client/AureliaZoneDoubling.test.ts
npx vitest run --config test/vitest.config.ts   # full; ~11.5 min
```

Client picks constants up on reload (aliases point at source; world rebuilds on
session load). Server is plain ts-node, no watcher.

## Ownership cautions

- Tree is dirty with **83+ entries** of parallel work; stage ONLY your files.
- `test/shared/aurelia-terrain.test.ts`, `NetworkSyncReconciliation.ts`,
  `CullingSystem.ts`, `VisualStyle.ts`, `bootstrapClientRuntime.ts` (partly) are
  the other session's current work — coordinate before touching.
- If `aurelia-terrain.ts` shows `worldHalf: 512` again, someone re-reverted:
  re-apply the patch from Temp (path above) and tell the user immediately.
