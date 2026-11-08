# Plan: Aurelia Hub World Load Time + Chunking

**Target:** Reduce Aurelia hub/world load from ~60s to under ~5s, and verify/tune prop chunking for frame-time culling.
**Plan file:** `.kilo/plans/1794170519670-aurelia-load-time-chunking.md`
**Author:** Kilo (planning agent, Plan Mode — no source edits)

---

## Context / Current State

### What is already done (chunking, frame-time)
- `PROP_CHUNK_SIZE = 256` in `AureliaInstancedProps.ts:152` — batches keyed by 256 m chunks, not 3.33 km sectors.
- Instanced prop batches set `castShadow = false`, `frustumCulled = true`, `cullMaxDistance = 660`.
- `CullingSystem` reads `userData.cullCenter`/`cullRadius`/`cullMaxDistance` and enforces distance culling every 0.1 s.
- `registerStaticLevelGeometryForCulling` traverses the Aurelia root and registers every Mesh/Sprite for culling (space 'render').
- Tests: `AureliaInstancedProps.chunking.test.ts`, `AureliaInstancedProps.cullBudget.test.ts`, `FrontierTerrainChunking.test.ts`, `RenderBudgetMeasurement.test.ts`.

### What is NOT done (load time, ~60s)
`buildAureliaFrontierWorld` does roughly 40k+ terrain/density samples and ~100k+ `sharedMaterial()` calls, each doing `JSON.stringify`. `getRoadDistance()` iterates 18 road segments per placement check with **no memo** — the height/density memo (`beginHeightMemo`) covers height+forest density but NOT road distance. The terrain worker runs off-main-thread but can hang on init timeouts (90s + 120s races). The nav mesh rebuilds after build from thousands of static colliders.

### The two problems are distinct
- **Chunking** = frame-time culling (shadow map + main pass). Already implemented; needs verification/tuning only.
- **Load time** = main-thread CPU in `buildAureliaFrontierWorld`. Not yet fixed; this is the ~60s problem.

---

## Key Decisions

| Decision | Recommended answer | Rationale |
|---|---|---|
| Load-time target | Under 5 s from launch to playable | Current is ~60s; 5s is a 12x improvement and still leaves headroom |
| Reduce visual counts (trees/grass/boulders)? | No — preserve counts | Visual quality is authored; fix the CPU cost per instance instead |
| Dev vs production build focus | Production build (webpack prod) | Dev has webpack overhead; production is what players measure |
| Chunk size re-tune from 256 m? | Keep 256 m | Already measured against shadow/cull budgets; changing it risks regressions |

---

## Affected Files (in-scope whitelist)

1. `client/src/4-runtime/runtime/coordinators/AureliaInstancedProps.ts` — `sharedMaterial()` per-instance `JSON.stringify`; `build()` per-instance bounding-box pass
2. `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts` — `isPlacementClear`/`getRoadDistance` hot path; yield cadence; `build()` call
3. `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts` — add road-distance memo to build-scoped `heightMemo`
4. `client/src/0-foundation/foundation/TerrainHeightProvider.ts` — optional shared road-distance cache layer (only if builder cache is insufficient)
5. `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts` — nav mesh rebuild timing; build phase instrumentation
6. `client/src/workers/TerrainWorkerClient.ts` — worker init reliability / timeout handling
7. `test/client/engine/world/FrontierWorldBuildProfile.test.ts` — assert phase timings stay under budget
8. `test/client/engine/render/AureliaInstancedProps.chunking.test.ts` — already exists; verify it passes
9. New: `test/client/engine/world/AureliaLoadTimeGuard.test.ts` — load-time ceiling assertion
10. New: `test/client/engine/render/AureliaInstancedProps.materialCache.test.ts` — L1 cache hit + post-dispose fresh-instance test

Out of scope: `PrefabSystem`/composite-vs-model (separate session), mob rig batching (other agents' files), terrain LOD.

---

## Ordered Tasks

### Phase 1 — Measure the 60s (baseline instrumentation)
1. Add per-phase wall timers inside `buildAureliaFrontierWorld` (around forest loop, grass loop, boulder loop, `instancedProps.build()`, collider batch phase) using `performance.now()`.
2. Run `FrontierWorldBuildProfile.test.ts` and capture the phase table; identify which phase dominates.
3. Confirm whether the terrain worker init path (90s/120s timeouts) is contributing.
*Validation: console table shows phase breakdown; dominant phase identified.*

### Phase 2 — Memoize road distance (largest per-candidate cost)
4. In `AureliaFrontierTerrain.ts`, extend the build-scoped `heightMemo` to also cache `getRoadDistance(x, z)` under an `r` prefix (same 0.5 m cell, same `beginHeightMemo`/`endHeightMemo` lifetime).
5. Change `getRoadDistance` to read/write that memo when `heightMemo !== null`, falling back to the 18-road loop when outside a build.
*Validation: road-distance calls collapse from ~60k×18 to ~unique-cell count; `FrontierWorldBuildProfile` phase for placement drops.*

### Phase 3 — Eliminate per-instance material JSON.stringify
6. In `AureliaInstancedProps.ts`, add a per-build L1 cache keyed by the input material object reference (plain `Map<THREE.Material, THREE.MeshLambertMaterial>`), cleared in `dispose()` and `releaseSources()`. `sharedMaterial()` checks L1 first: if the same material object was already converted, return the cached shared material without re-running `JSON.stringify`. Keep the existing property-keyed `materialCache` as L2 source of truth for cross-object dedup.
7. Invalidatation rule: once `dispose()` has run, any material previously handed out by `sharedMaterial()` is disposed; a later `sharedMaterial(sameInputObject)` must generate a fresh shared material, never return the disposed one.
*Validation: `sharedMaterial` call count equals unique material count, not instance count; `uniqueMaterials` in profile unchanged.*

### Phase 4 — Tune build yielding and terrain worker reliability
8. Review `reportBuildProgress` await cadence in the forest (every 3000) and grass (every 4000) loops — ensure yields don't add overhead but still paint the overlay.
9. In `TerrainWorkerClient`/`buildAureliaFrontierWorld`, ensure a failed/slow worker does not block the build for 90–120s: degrade to placeholder faster and continue world dressing in parallel.
*Validation: no 90s/120s hang in logs; overlay paints during build.*

### Phase 5 — Nav mesh rebuild cost
10. Measure `pathfindingSystem.rebuildNavMesh()` time after build; if it is a significant fraction, batch collider registration before rebuild or defer rebuild until after first frame.
*Validation: nav rebuild ms logged; not a dominant phase.*

### Phase 6 — Verification tests
11. Add `AureliaLoadTimeGuard.test.ts`: builds the real world (same mocked env as existing profile test) and asserts total build time < 5 s (adjustable constant, measured at CI speed).
12. Ensure `AureliaInstancedProps.chunking.test.ts` still passes (chunk size < 600, shadow submission < 1000 instances).
13. Add `test/client/engine/render/AureliaInstancedProps.materialCache.test.ts` (happy-dom):
    - `sharedMaterial(mat)` called twice with the same object returns the same shared instance (L1 hit, no re-stringify).
    - After `instancedProps.dispose()`, `sharedMaterial(mat)` with the same input object returns a *new* shared instance (not the disposed one) — guards against stale closures / disposed-material reuse.
14. Run `npm run type-check`, `npm run validate:architecture`, `npm run validate:doctrine`.
*Validation: load-time guard green; chunking guard green; material-cache test green; no doctrine violations.*

---

## Validation Plan

| Check | Command | Expected |
|---|---|---|
| Type check | `npm run type-check` | Clean |
| Architecture | `npm run validate:architecture` | Clean (layer order, no leakage) |
| Doctrine | `npm run validate:doctrine` | Clean (v0.3.2 has no `--strict` flag) |
| Chunking test | `npx vitest run test/client/engine/render/AureliaInstancedProps.chunking.test.ts` | Pass (sphere < 600 m, shadow < 1000 instances) |
| Load-time guard | `npx vitest run test/client/engine/world/AureliaLoadTimeGuard.test.ts` | Build < 5 s |
| Build profile | `npx vitest run test/client/engine/world/FrontierWorldBuildProfile.test.ts` | Phase table printed, no phase > 2 s |

---

## Open Questions (ask implementation agent to resolve)

1. **Load-time target:** User said current is ~60s but did not give a target. Recommend under 5 s — confirm or correct before implementation.
2. **CI speed factor:** The 5 s ceiling in the load-time guard assumes local machine speed; CI may be slower. Should the guard use a relative threshold (e.g., baseline × 0.5) instead of an absolute 5 s?
3. **Terrain worker timeout:** Should a failed worker fall back to placeholder immediately (no 90s wait), or keep the resilient timeout for first-time worker bootstrap?

---

## Rollback / Risk

- Road-distance memo shares the `heightMemo` map; prefix `r` prevents key collision with height/density keys. Safe to remove if it causes issues — `getRoadDistance` falls back to the 18-road loop.
- Material-key cache uses object identity; if two material objects with identical properties are passed, they won't dedup via L1 but will via the existing property-keyed L2 cache. No correctness impact.
- Chunk size stays at 256 m — no frame-time regression risk from this plan.

---

**Next step:** Implementation-capable agent picks up Phase 1 (instrumentation + baseline) and reports the phase table before proceeding to Phase 2.