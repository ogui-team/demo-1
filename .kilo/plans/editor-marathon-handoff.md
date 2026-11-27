# Handoff — Editor Marathon (new session)

Goal: finish the editor so it is fast, empty-by-default, and correct end-to-end,
then lock each fix behind a guard so it cannot silently regress. Work in sprints;
validate each with `npm run type-check` + the touched tests.

---

## 0. Session 2 progress (2026-11-24)

### Fixed this session
- **B1 (garland mash)** — DONE. Model was a flat XY-plane cutout (all z=0); from
  the editor's high camera the 11 bones overlapped edge-on into a "mash". Gave
  `createBoneGarland()` real 3-D depth. Test: `test/client/assets/BoneGarlandMeshCount.test.ts`
  (17 meshes, depth > 0.2).
- **B2 (enemies in play)** — DONE. Editor-placed `Prefab_Enemy` entities were
  never converted to `DummyEnemy` records (no system reads `gameplay` components).
  Added `DummyEnemySystem.seedFromEditorEntities()`: converts each `gameplay`-component
  enemy to a dummy on first play `update()`, hides the original mesh via
  `editorProperties.visible=false`, restores on `clearAll()`. Includes a 24-entry
  `aiType→variantId` mapping so different enemy types get distinct models/stats/colors.
  Test: `test/client/gameplay/DummyEnemyEditorSeed.test.ts` (7 tests).
- **B4 (budget override)** — DONE. `PS1RenderingPipeline.enforceRenderBudgets` called
  `evaluateRenderBudgets(sample)` without the live budgets, ignoring the editor
  override. Fixed to pass `getRenderBudgets()`. Test added to `RenderBudgets.test.ts`
  (mutation-discriminating).

### Partially addressed
- **B3 (long tasks)** — The spawn-library cache, lazy previews, and async GLTF loads
  from session 1 are in place. The remaining 363ms long task is likely first-time
  prefab registration (384 prefabs) or shader compilation. Without a browser
  profiler, further reduction needs live measurement.

### Validation (S6/S7)
- `npm run type-check` — clean
- `npm run validate:architecture` — OK (no doctrine regressions)
- `npm run validate:authority` — OK
- `npm run validate:deletions` — OK
- `npm run validate:doctrine:strict` — OK
- `validate:test-types` — pre-existing failure (456 errors from other sessions' work)

### Remaining
- Inspector: enemy settings (AI patterns, attacks) editable per-entity after placement
- B3: further long-task reduction (needs live profiling)

---

## 1. What the previous session fixed (do not redo)

- **Boot**: main-menu editor opens an **empty** `editor_world` level (no 10 km
  frontier), with a real `AureliaLoadingScreen` and an `EditorBootProfiler`
  (`window.__editorBootMetrics` + `[EditorBoot]` console table).
- **Speed**: `ModelBrowserPanel.probeAuthoredModels` is backgrounded + skips while
  the panel is 0×0; `GridSpawnLibrary` previews are lazy (`IntersectionObserver`);
  `TitanContentPipeline.buildEditorSpawnLibrary` caches (invalidated by
  `refreshAssetRegistry`).
- **Navigation**: flycam driven from the **render** channel (`onRender`) so it
  ticks at timeScale 0; "Hold RIGHT MOUSE" hint; default editor camera pose;
  `modeManager` registered with the `EngineController`.
- **Placement**: drag-in no longer double-spawns (`PrefabPlacementSystem` null
  `selectionSystem` guards + late-bind `setSelectionSystem`).
- **Inspector**: scale/position/rotation apply (`entityRenderer` registered in the
  system registry); selection renders from the `EDITOR_ENTITY_SELECTED` event.
- **Hierarchy**: "1 selected" badge no longer stacks; editor ground tagged
  `staticLevelCategory='Ground'`.
- **World**: skybox box removed (uses `scene.background`); scene-root reset is
  top-level only (fixes the `Y=270` P-cycle displacement).
- **Budget**: `EDITOR_RENDER_BUDGET_OVERRIDE` (shadow casters 10 000) installed on
  editor entry, restored on play entry/destroy.
- **Noise**: `PLAY_CONTROLLER_DEBUG = false` (was spamming every 10 frames).
- **Asset integrity**: item `meshKey` no longer validated (dead field).

Validation already run: `npm run type-check` (server+client) green; editor/UI/core
suites green (600+ tests). `validate:architecture` still fails on a **pre-existing**
`GameLoop.ts` domain leak from another session's uncommitted work — not ours.

---

## 2. Open bugs (with evidence)

### B1 — `prop_bone_garland` renders as several copies mashed together
- Prefab: `client/src/assets/prefabs/tropical_horror_prefabs.ts:59`
  (`assetKey: 'model_bone_garland'`, **no** compositeMesh).
- Model: `client/src/assets/models/fetish.ts:396` `createBoneGarland()` — builds a
  proper garland (2 posts + 11 bones + beads, positions set). Helpers
  `mesh()`/`glowMesh()` in `assets/models/shared.ts` create fresh geometry/material
  (no sharing).
- Symptom: **one** correctly-named entity, but the preview box **and** the placed
  object both show the mash → the model/renderer, not placement.
- The previous diagnostic returned `undefined` because it was run in **play mode**.
  Re-run in **editor mode** (before P):
  ```js
  const r = Engine.getEntityRenderer();
  const e = Engine.getEntityManager().getEntities().find(x => x.id.includes('entity_'));
  const m = r.getMeshForEntity(e.id);
  let n = 0; m?.traverse(o => { if (o.isMesh) n++; });
  console.log('children', m?.children.length, 'meshes', n, 'assetKey', e.getComponent('render')?.data?.geometry?.assetKey);
  ```
  - meshes ≈ 16 → model fine, renderer/LOD duplication.
  - meshes huge → LOD (`createLODTemplate`) or builder duplication.

### B2 — Enemies placed in the editor don't work in play (P-cycle)
- Log: `[GameLaunch] Applied active world buffer for freeplay`, player spawns and
  moves, but **no enemy spawn** lines; active path is `DummyEnemySystem + PathfindingSystem`.
- Likely: enemies not in the active world buffer, or their prefab not spawned/ticked
  in the play path. Trace `WorldBuildService` buffer capture/apply + `DummyEnemySystem`.

### B3 — Post-boot long tasks (0.5–2.7 s) + RAF violations
- Log: many `[LongTask] … (self)` after `[EditorBoot]`, `[GltfModelCache] Authored
  model exposes no shoulder pivots` (x10…x28), `[TitanContentPipeline] Skipped 384`
  (still appears), `[Violation] 'requestAnimationFrame' handler took <N>ms`.
- Sources: authored `.glb` parsing (GltfModelCache) + content pipeline re-scans.
- The spawn-library cache + lazy previews helped; the remaining cost is the authored
  model loads. Consider a warm-up budget / deferring non-visible model loads.

### B4 — Verify the editor render-budget override actually took
- `EDITOR_RENDER_BUDGET_OVERRIDE` installed in `UICompositionCoordinator.openEditor`,
  restored in `PlayEditStateMachine.enterPlayMode`/`destroy`. Confirm the
  `RenderBudgetExceededError` is gone in the editor and that gameplay still throws
  over 400.

### B5 — "Very inconsistent" / emoji red herring
- The `glyph` (emoji) is only the 2-D card icon, not the 3-D mesh. Do not chase it.
- Inconsistency is likely B1/B3 (model duplication + long tasks) rather than a
  single deterministic bug.

---

## 3. Sprint milestones (marathon)

### S1 — Diagnose B1 (garland) — 0.5 day
- Run the editor-mode mesh-count snippet above; record children/meshes/assetKey.
- If meshes huge: inspect `createLODTemplate` (`assets/models/shared.ts`) and
  `resolveTemplate` (`AssetRegistry.ts:145`) — confirm only one LOD level is visible.
- Acceptance: a written finding (one mesh vs many) + the responsible file:line.

### S2 — Fix B1 — 0.5 day
- If LOD: make only the active level visible. If builder: fix the shared/duplicate.
- Add a regression test that builds `model_bone_garland` and asserts the mesh count.
- Acceptance: `npx vitest run … <new test>` green; in-editor the garland is one body.

### S3 — Fix B2 (enemies in play) — 1 day
- Trace `WorldBuildService` active-world-buffer capture/apply and `DummyEnemySystem`
  spawn on the P-cycle. Confirm enemies are in the buffer and spawned/ticked.
- Acceptance: place an enemy, press P, it spawns and moves; a test pins it.

### S4 — Kill B3 (long tasks) — 1 day
- Defer/limit authored-model loads (only visible cards / a per-frame budget).
- Cache/skip `refreshAssetRegistry` when nothing changed (the cache exists; verify
  the repeated `Skipped 384` is gone).
- Acceptance: `[LongTask]` count drops sharply; no `Skipped 384` spam.

### S5 — Verify B4 (budget) — 0.25 day
- Confirm editor has no `RenderBudgetExceededError`; gameplay still enforces 400.

### S6 — Hardening (the "can't happen again" work) — 1 day
Add guards (doctrine gate + wiring tests) for each fixed class:
- `modeManager`/`entityRenderer` in `EngineController.registerSystems({...})`
  (extend `test/core/EngineModeManagerWiring.test.ts`).
- Editor flycam ticks on `onRender`, not `onUpdate`.
- `buildEditorSpawnLibrary` caches; `refreshAssetRegistry` invalidates.
- `openEditor` installs the budget override; play entry restores it.
- `placePrefab` with `selectionSystem: null` creates exactly one entity.
- Add the shapes to `AGENTS.md §3` / `docs/AGENT_DOCTRINE.md` and, where static,
  a rule in `scripts/validate-agent-doctrine.mjs` + `test/runtime/AgentDoctrineValidator.test.ts`.

### S7 — Full validation + handover — 0.5 day
- `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`,
  touched tests, `npm run audit:engine`.
- Write `docs/SESSION_HANDOFF_<date>_editor-marathon.md`.

---

## 4. Key files

- Boot/menu: `client/src/bootloader.menu.ts` (`openEditor`), `4-runtime/editor/EditorBootProfiler.ts`.
- Editor open: `4-runtime/ui/UICompositionCoordinator.ts` (`openEditor`, budget override).
- Flycam: `4-runtime/editor/EditorController.ts`, `4-runtime/runtime/bootstrap/bootstrapInputStack.ts`.
- Placement: `4-runtime/editor/tools/PrefabPlacementSystem.ts`, `4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts`.
- Inspector: `4-runtime/editor/ComponentInspector.ts`, `4-runtime/ui/docking/InspectorPanel.ts`, `4-runtime/ui/docking/HierarchyPanel.ts`.
- Content/models: `4-runtime/content/TitanContentPipeline.ts`, `2-systems/gameplay/systems/assets/GltfModelCache.ts`, `assets/models/fetish.ts`, `assets/models/shared.ts`.
- Budgets: `1-kernel/core/PerformanceBudgets.ts`, `2-systems/render/PS1RenderingPipeline.ts`.
- Play/edit: `1-kernel/core/PlayEditStateMachine.ts`, `4-runtime/runtime/WorldBuildService.ts`.

## 5. Traps (from the doctrine)

- **Constructed ≠ registered ≠ ticked.** A system built but not in `registerSystems`
  is dead (the `modeManager`/`entityRenderer` bugs).
- **A flag/branch is owned by every reader.** `frustumCulled`, `timeScale`, `map`.
- **A field whose docblock lies is worse than none** (`meshKey`, old `rotationBase`).
- **Two builders of one mapping** (`resolvePrefabVisualSource` is the one rule).
- **Disposal ownership runs one level deeper** (materials own textures; shared
  module resources are nobody's to release).
- The tree is often dirty with other agents' work — stage only your files; do not
  edit `GameLoop.ts` (another session's domain leak).

## 6. Validation commands

```
npm run type-check
npm run validate:architecture      # note: pre-existing GameLoop.ts leak
npm run validate:authority
npx vitest run --config test/vitest.config.ts <touched tests>
npm run audit:engine
npm run dev:client                 # live check
```