# Marathon Plan — Verdant Hub Foliage & Atmosphere Overhaul

Status: DRAFT v2 (reviewer feedback incorporated). Horizon: ~6 sprints.
Pre-req landed this session: instanced-prop chunking (1024 m), hub renderScale 0.5,
tier-scaled ground cover/kelp, hub static cull distance, offline-fallback anti-kick.

---

## 0. Verified paths (do not let a worker guess)

| Thing | Exact path |
|---|---|
| Ground cover | `client/src/4-runtime/runtime/verdant/VerdantHubGroundCover.ts` |
| Lake / kelp | `client/src/4-runtime/runtime/verdant/VerdantHubLake.ts` |
| Atmosphere (fog/sky/fireflies) | `client/src/4-runtime/runtime/verdant/VerdantHubAtmosphere.ts` |
| World builder (lead-only) | `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder*.ts` (**layer 4**) |
| Diagnostics hub API | `client/src/4-runtime/diagnostics/hub/hubApi.ts` + `hubSnapshot.ts` |
| Scorecard | `scripts/fps-scorecard.mjs` |
| Reference GPU | GTX 1060 3GB, 1280×800, dev build (headed sign-off) |

Layer note: the builder is **4-runtime**, so a new `4-runtime/runtime/verdant/VerdantZoneStyle.ts`
importing it is SAME-LAYER (4→4) — allowed. No downhill violation.

---

## 1. Goal

Make the Verdant forest demo scene a first-class, **zone-aware foliage + atmosphere layer** in the
multiplayer hub: foliage spread over a ~3× larger patch (no visible rebase edge), no rebasing
artefacts, tuned fireflies, correct skylight, and per-zone addons (castle/mountains/lake/forest).

Non-goals: new gameplay, new maps, netcode.

---

## 2. Resolved design forks (decide ONE before each sprint)

- **S1 rebasing mechanism = PARENT TO THE LEVEL GROUP.** Not cullCenter (that is culling, not
  rebasing). All foliage is added under the render-origin-shifted level group so `RenderOriginShift`
  carries it. One mechanism, no double-shift. Check `InstancedMesh.boundingSphere` + shadow-pass
  culling after (Doctrine #6/#11).
- **S2 math = SAME COUNT OVER 3× AREA (density 1/3).** Patch 110 m → 330 m, instance count
  UNCHANGED (still tier-scaled). This is literally "spread 3× wider over 3× space"; it removes the
  rebase edge and LOWERS overdraw (same tris, sparser). NOT 9× instances (that would blow the
  budget) and NOT "constant density".
- **Lead-only split.** S1/S3/S4 touch lead-only files. Each sprint = (a) worker builds the PURE
  module + test (disjoint file), (b) lead wires it into the builder/atmosphere during merge.
- **S3 layer** = 4-runtime (verified above), no violation.

---

## 3. Sprints (each: Target / In-Scope / Traps / Acceptance + mandatory gate)

Mandatory closing gate for EVERY sprint:
`npm run type-check` · `npm run validate:architecture` · `npm run validate:authority` ·
`npx vitest run --config test/vitest.config.ts <tests>` · mutation check (reintroduce bug → test fails).

### S0 — Baseline & instrumentation
- **Target:** expose live `renderer.info` (drawCalls, triangles, geometries, textures) in the diagnostics hub snapshot + scorecard JSON.
- **In-Scope:** `client/src/4-runtime/diagnostics/hub/hubSnapshot.ts`, `hubApi.ts`, `scripts/fps-scorecard.mjs`, a new `test/client/diagnostics/hubSnapshot.test.ts`.
- **Traps:** single source of truth (extend `readRuntimeDiagnosticSnapshot`, no second store); read from the LIVE renderer (triangles via `renderingPipeline.getLastFrameTriangles()`, drawCalls via `getDiagnostics()`); headless `--gpu` readback inflates frame time vs headed.
- **Acceptance:** unit test asserts `snapshot.renderInfo` returns numeric drawCalls/triangles/geometries/textures from a stub and fails if wiring removed (mutation-checked); live scorecard JSON carries `renderInfo`.

### S1 — Foliage rebasing fix [P1]  (worker module + lead wire)
- **Target:** anchor grass/tufts/kelp to the level group (parent), so the origin shift carries them.
- **In-Scope (worker):** `VerdantHubGroundCover.ts`, `VerdantHubLake.ts` + `test/client/render/VerdantFoliageRebase.test.ts`.
- **Traps:** floating-origin two-spaces (§4b); a local bake is not a substitute for instance transforms; re-read files (tree churn).
- **Acceptance:** after a 256 m origin shift, tuft world positions land on the terrain (mutation: reverting the parenting fails).

### S2 — Foliage scale-up [P4]  (worker module + lead wire)
- **Target:** patch 110 m → 330 m, SAME tier-scaled count (density 1/3), cell-anchored to the terrain grid.
- **In-Scope:** `VerdantHubGroundCover.ts` + extend `VerdantHubGroundCover.test.ts`.
- **Traps:** call the rebuild function DIRECTLY (never rAF — it stalls under saturation); disposal ownership when chunks unload (#10); re-read files.
- **Acceptance:** patch spans 3× area at the same count; rebuild is cell-deterministic; rebuild time inside `cullPassWarnMs`; mutation-checked.

### S3 — Zone-keyed foliage/atmosphere [P5]  (worker module + lead wire)
- **Target:** new `VerdantZoneStyle` resolver (zone/biome → density/palette/fireflies/sky); castle=sparse, mountains=rock/none, deep=dense, lake=reeds.
- **In-Scope (worker):** new `client/src/4-runtime/runtime/verdant/VerdantZoneStyle.ts` + `test/client/render/VerdantZoneStyle.test.ts`.
- **Traps:** unknown id must be observable (no catch-all black hole, §3); same-layer import (4→4) OK.
- **Acceptance:** each zone id resolves a distinct profile; castle/mountain get the none/rock profile; unknown id observable; mutation-checked.

### S4 — Fireflies + skylight polish [P2,P3]  (worker module + lead wire)
- **Target:** firefly count × tier; sky/hemisphere/ambient set explicitly (save/restore by reference, horizon stop = fog colour).
- **In-Scope (worker):** new pure helper + test; lead wires into `VerdantHubAtmosphere.ts`.
- **Traps:** backdrop owns three halves (geometry/light/sky); restore by reference.
- **Acceptance:** firefly count scales with tier; sky+hemisphere set and restored; horizon stop = fog colour; mutation-checked.

### S5 — Multiplayer verification & perf sign-off
- **Target:** real server (8080) + two clients; foliage identical, no rebase drift, fps ≥ 60.
- **Reference:** GTX 1060 3GB, 1280×800, dev build. Command: `node scripts/fps-scorecard.mjs --headless --gpu --menu-url http://localhost:4123/ --game-url "http://localhost:4123/?autostart=aurelia"` (headed sign-off is the real number).
- **Acceptance:** scorecard + two-client playtest note in `docs/SESSION_HANDOFF_*`; all gates green.

---

## 4. Guardrails
Shared files lead-only (§9); workers build pure modules + tests, lead wires. Re-read before edits
(tree churn). Stage only your files; never `git stash`. No draw-distance lowering to hide popping.
No perf claim without machine + exact command + scorecard/console evidence.

## 5. Out of scope
New maps, netcode, balance, the `code=1005` server drop (separate sprint if wanted).