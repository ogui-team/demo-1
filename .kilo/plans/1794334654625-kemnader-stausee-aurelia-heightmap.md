# Kemnader Stausee → Aurelia Hubworld Heightmap Plan

**Goal:** Add the Kemnader Stausee (reservoir near Witten/NRW, Germany) as additive terrain features into the Aurelia hubworld — a lake, surrounding roads/paths, and terrain relief — without changing all existing terrain. Built for swimming (enterable lake, not an unwalkable boundary).

**Repo:** `C:\Projekte\demo\.kilo\worktrees\editor-levelup`
**Layer constraints:** `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`. `packages/shared-contracts` is below all client layers and is headless (Node-importable, no DOM/Three.js).
**Plan file:** `.kilo/plans/1794334654625-kemnader-stausee-aurelia-heightmap.md`

---

## Decisions (locked)

| Decision | Locked value |
|----------|--------------|
| D1 Height source | Exactly one: `getAureliaSurfaceHeight`. Kemnader feeds into it; never a parallel heightfield. |
| D2 Placement | East side / Verdant Deep (x > +2100). Extend an existing road from center into the forest, terminate at the lake dam. Thematic lake district, reachable by road. |
| D3 Water | Carved bowl + scoped water surface mesh at ~72 m within the lake footprint. Reads as a real lake, not flat ground. |
| D4 Blend order | Kemnader carve/blend applied BEFORE roads and settlement pads in `getDeterministicSurfaceHeight` (roads/pads applied last — doctrine: later pass must not undo the builder). |
| D5 Scope | Part A (data-only, authored landforms/roads/river) ships now. Part B (real DEM heightmap) is a follow-up, not blocking. |
| D6 Walkability | Lake is **enterable / swimmable**, NOT unwalkable. `isAureliaWalkable` returns `true` inside the lake footprint. Add `isAureliaSwimmable(x, z)` predicate marking it as water. Swimming mechanic is future work; the lake is built for it (walkable surface at 72 m until swimming ships). |

---

## Context — What Already Exists

The Aurelia terrain is a single pure height function:

- `getAureliaSurfaceHeight(x, z)` in `packages/shared-contracts/src/spatial/aurelia-terrain.ts:1024`
- Everything reads from it: terrain mesh chunks (TerrainWorker), collision authority, spawn resolution, `TerrainHeightProvider`, road ribbons, flat zones, river channels, landforms.
- `TerrainHeightProvider` (`client/src/0-foundation/foundation/TerrainHeightProvider.ts`) layers on top; editor can override at runtime but falls back to the analytic base provider.

**Axis convention (grounded from `AureliaMapProjection.ts`):** `atan2(dx, -dz)` — **X positive = east, Z negative = north**. Origin (0,0) = citadel center. World is ±5000 m, playable ±4900 m (`AURELIA_PLAYABLE_HALF = 4900`, `AURELIA_WORLD_HALF = 5000`). `worldHalf = 5000` matches `AURELIA_TERRAIN_CONFIG.worldHalf = 5000` (the 2026-10-06 bug is fixed).

**Existing context:** Regions at Sunwell Meadow (178, 128), High Kirk (170, -3250), Grey Harbour (-860, -420). Roads radiate from center. One river (`emberspring`) at x≈244. Landforms test enforces: feather ≥ 50 m, no form overlap, no summit inside a settlement pad, citadel pad stays flat.

---

## Real-World Data — Kemnader Stausee (researched)

| Fact | Value | Source |
|------|-------|--------|
| Center | 51°25′23″N, 7°15′59″E ≈ 51.4231°N, 7.2664°E | Wikipedia/Wikidata |
| Built | 1976–79, on the Ruhr river | ruhrverband.de |
| Water surface | ~1.25 km², ~3 km long × ~420 m wide | Wikipedia |
| Water elevation | ~72 m ü. NN (at stauziel) | Wikipedia |
| Max depth | ~4 m (avg ~2.4 m) | anglermap.de |
| Surrounding path | ~8–10 km loop (RuhrtalRadweg) | nrw-tourismus.de |
| Terrain around | 68–191 m elevation | topographic-map.com |
| Nearest towns | Witten (6.4 km E), Bochum (7.4 km NW), Hattingen (6.2 km SW) | placesofearth.com |

**Aurelia scale note:** Aurelia's lowlands sit near 0-3 m above `AURELIA_SEA_LEVEL` (-1.6). Kemnader at 72 m is a ~70 m elevation step above Aurelia's baseline lowland. The carved bowl + surrounding hills must produce that relief without clashing with the dry-floor guard (`AURELIA_DRY_FLOOR = AURELIA_SEA_LEVEL + 0.8 = -0.8`), which compresses deep dips. The lake bed (~60-65 m) is far above the dry floor, so the guard won't interfere.

---

## Coordinate Transform & Placement

New module for WGS84 ↔ Aurelia meters:

```ts
// packages/shared-contracts/src/spatial/kemnader-geo.ts (new)
export const KEMNADER_CENTER_LAT = 51.4231;
export const KEMNADER_CENTER_LON = 7.2664;
export const METERS_PER_DEGREE_LAT = 111_000;
export const METERS_PER_DEGREE_LON_AT_KEMNADER = 111_000 * Math.cos(KEMNADER_CENTER_LAT * Math.PI / 180);

export function latLonToAureliaMeters(lat: number, lon: number): { x: number; z: number } {
  // x = (lon - centerLon) * METERS_PER_DEGREE_LON      (east positive)
  // z = -(lat - centerLat) * METERS_PER_DEGREE_LAT      (north = negative Z, per Aurelia convention)
}
```

Placement: Kemnader center → Aurelia (x ≈ +2500 to +3000, z ≈ -500 to -1500) in Verdant Deep. The ~3 km lake spans roughly ±1500 m X and ±200 m Z around its center — fits inside ±4900 m playable bounds with margin.

---

## Part A — Data-Only Additions (shared-contracts)

### A1. Kemnader lake bowl (negative landform)
Add to `AURELIA_LANDFORMS` in `aurelia-terrain.ts`:
- `kemnader-lake-bed`: center at Kemnader coords, radius ~1600 m (half of 3 km length), feather ~200 m, height ~-65 m (brings terrain from ~70 m down to ~5-10 m lake bed below 72 m water).
- Feather blends into surrounding hills; negative landform = hollow.

### A2. Shoreline road (RuhrtalRadweg)
Add segments to `AURELIA_ROADS`:
- Loop around the lake (~8-10 km total), segmented into 5-8 road pieces following the shoreline
- Width 6-8 m (path/track), standard road depth 0.35 m
- Connects to an existing Aurelia road at one point (road extended from center into Verdant Deep)

### A3. Ruhr inflow/outflow channel
Add to `AURELIA_RIVERS`:
- Ruhr river entering at east (Heveney), dam/weir at west (Oveney)
- Channel cut ~2-3 m deep, width ~40 m
- Cuts into terrain so water bed and drawn water surface agree

### A4. Dam/weir flat zone
Add to `FLAT_ZONES`:
- Dam/weir area at Oveney (west end), level pad at ~72 m
- `FLAT_ZONE_CITADEL`-style but at lake elevation

### A5. Surrounding hills (landforms)
Add positive landforms around the lake for the 68–191 m relief (Kiesberg, Ruhr valley hills).

---

## Part B — Real Heightmap Overlay (follow-up, not blocking)

Prerequisite: source a DEM (BKG DGM / SRTM / NASADEM / Copernicus) for the Kemnader area.

- `packages/shared-contracts/src/spatial/kemnader-heightmap.ts` (new): DEM → bundled `Float32Array`, bilinear sampler, lat/lon→index.
- Blend into `naturalHeight` within Kemnader bounds with smoothstep feather, applied BEFORE roads/pads (D4).
- Re-run Part A tests after blending.

---

## Files to Create

| File | Layer | Purpose |
|------|-------|---------|
| `packages/shared-contracts/src/spatial/kemnader-geo.ts` | shared | WGS84 ↔ Aurelia meters transform + Kemnader coords |
| `packages/shared-contracts/src/spatial/kemnader-terrain.ts` | shared | Kemnader authored data (lake bowl, roads, river, flat zone, hills) merged into config |
| `packages/shared-contracts/src/spatial/kemnader-heightmap.ts` | shared (Part B) | DEM-backed heightmap array + bilinear sampler (stub until DEM sourced) |
| `test/shared/kemnader-terrain.test.ts` | test | Lake bed below water surface, roads cut through lake, pads level, no second height source, lake enterable |

## Files to Modify

| File | Change |
|------|--------|
| `packages/shared-contracts/src/spatial/aurelia-terrain.ts` | Import & merge Kemnader data into `AURELIA_TERRAIN_CONFIG` (landforms, roads, rivers, flatZones); apply Kemnader blend before roads/pads; add `isAureliaSwimmable(x, z)` predicate |
| `packages/shared-contracts/src/index.ts` | Export new kemnader modules |
| `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts` | Add scoped Kemnader water surface mesh at 72 m within lake footprint; mark lake enterable (not unwalkable) |
| `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts` | Re-export Kemnader helpers if needed by client call sites; extend `isAureliaWalkable` to not reject lake; add `isAureliaSwimmable` |
| `test/shared/aurelia-terrain.test.ts` | Add Kemnader region samples to the sweep (worldHalf normalisation still correct with Kemnader data) |

---

## Validation Gate (after each phase)

- `npm run type-check` (server + client)
- `npm run validate:architecture`
- `npm run validate:doctrine` (0 errors; no `duplicate-mapping-ownership` or `black-hole-classifier-default` hits on Kemnader code)
- `npx vitest run --config test/vitest.config.ts test/shared/kemnader-terrain.test.ts`
- `npx vitest run --config test/vitest.config.ts test/shared/aurelia-terrain.test.ts` (existing suite must stay green — Kemnader must not flatten existing relief)
- `npx vitest run --config test/vitest.config.ts test/shared/aurelia-landforms.test.ts` (landform rules still hold with Kemnader forms added)
- Live check: spawn player at Kemnader region, verify feet at lake surface, road walkable, lake enterable, terrain relief ~68–191 m, no visual seams at region edge

## Rollback

All changes are additive data + one config merge. Revert = remove Kemnader entries from `AURELIA_TERRAIN_CONFIG` and delete new files. No existing terrain data is modified, so rollback restores the pre-Kemnader world exactly.

---

## Task List (ordered, implementation-capable agent)

### Phase 0 — Research & transform
1. Confirm Aurelia X/Z axis convention (done: X=east, Z=-north, from `AureliaMapProjection.ts`).
2. Create `kemnader-geo.ts` with WGS84↔Aurelia meters transform + Kemnader coords.

### Phase 1 — Part A data-only (shared-contracts)
3. Add Kemnader lake bowl (negative landform) to `AURELIA_LANDFORMS`.
4. Add shoreline road segments to `AURELIA_ROADS`.
5. Add Ruhr inflow/outflow channel to `AURELIA_RIVERS`.
6. Add dam/weir flat zone to `FLAT_ZONES`.
7. Add surrounding hills as positive landforms.
8. Merge all into `AURELIA_TERRAIN_CONFIG`; apply Kemnader blend before roads/pads in `getDeterministicSurfaceHeight`.
9. Add `isAureliaSwimmable(x, z)` predicate; ensure `isAureliaWalkable` does not reject lake.
10. Export from shared-contracts `index.ts`.

### Phase 2 — Part A tests
11. Create `kemnader-terrain.test.ts`: lake bed below water surface, roads cut through lake, pads level, sweep over Kemnader region, lake enterable, worldHalf normalisation still correct.
12. Run vitest for `kemnader-terrain.test.ts`, `aurelia-terrain.test.ts`, `aurelia-landforms.test.ts` (all green).

### Phase 3 — Client integration (water surface + walkability)
13. Add scoped Kemnader water surface mesh at 72 m in `AureliaFrontierWorldBuilder.ts`.
14. Extend `isAureliaWalkable` to not reject lake; add `isAureliaSwimmable` in `AureliaFrontierTerrain.ts`.
15. Run validation gate (type-check, architecture, doctrine).

### Phase 4 — Part B heightmap (prerequisite: DEM sourced — follow-up)
16. Source DEM for Kemnader area; convert to bundled `Float32Array` in `kemnader-heightmap.ts`.
17. Add bilinear sampler + lat/lon→index.
18. Blend DEM into `naturalHeight` within Kemnader bounds with smoothstep feather (before roads/pads).
19. Re-run Phase 1–3 tests to confirm DEM blend doesn't break roads/pads/lake.

### Phase 5 — Live validation
20. Start dev client, spawn at Kemnader region, verify: feet at lake surface, road walkable, lake enterable, terrain relief ~68–191 m, no visual seams at region edge.
21. `npm run dev:client` live check.

---

## Validation Commands

```
npm run type-check
npm run validate:architecture
npm run validate:doctrine
npx vitest run --config test/vitest.config.ts test/shared/kemnader-terrain.test.ts
npx vitest run --config test/vitest.config.ts test/shared/aurelia-terrain.test.ts
npx vitest run --config test/vitest.config.ts test/shared/aurelia-landforms.test.ts
```
