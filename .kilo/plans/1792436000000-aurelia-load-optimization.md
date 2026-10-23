# Plan: Optimize Aurelia World Loading Times

## Goal
Reduce first-load and re-load time for the Aurelia frontier/hub world without breaking spawn, culling, or nav mesh correctness.

## Observed costs (from code)
- `buildAureliaFrontierWorld` samples terrain density ~40k times (4 fbm octaves each) — memoized at half-metre granularity only for the duration of one build.
- `rebuildNavMesh()` runs after generation.
- `ensureLevelMountedToEngineScene` + zone editor sync + overlay visibility.
- Instanced props: 63,342 props in 111 batches (sector-sized) — culling cost scales with batch sphere, not instances.
- Terrain mesh generation + height provider install.
- Weather/sky/environment reapply.

## Levers (ordered by expected impact)

1. **Cache the generated world artifact.** Persist the built level (terrain mesh + prop instances + zones) keyed by map id + seed + version hash. On cache hit, skip generation entirely and only mount. Biggest single win; needs a content-hash cache buster (not `?v=1`).
2. **Chunked / streaming generation.** Generate terrain + props in sectors; mount sectors as they finish so the player sees ground early. Requires progress reporting already present.
3. **Prop batch granularity.** Reduce `AureliaInstancedProps` batch key from sector (3.3 km) to ~256 m chunks so culling tests a small sphere. Already measured: 256 m → 76 shadow instances vs 2,501 sector. Apply to main pass too.
4. **Nav mesh incremental rebuild.** Rebuild only changed sectors; or defer nav mesh until first player movement.
5. **Terrain height memo persistence across builds.** Keep the half-metre memo warm between builds (invalidated on terrain edit) instead of `beginHeightMemo`/`endHeightMemo` per build.
6. **Defer non-essential systems.** Weather, zone editor rings, overlay visibility, environment reapply after first frame / after spawn. Move behind `requestIdleCallback` or first-update.
7. **Parallelize independent stages.** Terrain mesh and prop placement can overlap; nav mesh depends on terrain only.
8. **Reduce prop count via LOD / distance.** Skip props beyond a radius during initial build; stream far props later.

## Validation
- Measure build time via existing `markLaunchStep` timestamps + `performance.now()` around `buildAureliaFrontierAsync`.
- Add a regression guard: build completes under a budget (e.g. 3s on reference machine) or fails CI.
- Mutation-check: removing the cache falls back to full build without errors.

## Risks
- Caching must invalidate on terrain edits or stale world persists. Use content hash of inputs.
- Floating-origin rebase must still apply to cached geometry.
- Server-side pack state must remain consistent.

## First concrete step
Instrument `buildAureliaFrontierAsync` with start/end timing logged via `markLaunchStep`, then profile to confirm which stage dominates before implementing caches.
