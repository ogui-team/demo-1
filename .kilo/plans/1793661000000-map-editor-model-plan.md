# Plan: Map editor — persistent, P-cycle-safe model handling

**Goal:** Fix the editor's model handling so models resolve consistently across every editor↔play (P) cycle. The editor has no single source of truth for model keys (`assetKey`/`modelKey`): they're scattered across `assets/models/index.ts`, `assets/prefabs/*.json`, `shared-contracts`, and `PrefabSystem`. On P cycles, `replaceSceneRoot` swaps scene children for clones; systems holding stale `entityRoot` references create meshes into detached groups — present in hierarchy, absent from viewport.

**Constraint (doctrine):** No gameplay behaviour change. Shared-contracts modules: zero engine/THREE imports. One owner per mapping. Every task gets a mutation-checked test. Run `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`, and touched tests before declaring done.

---

## What already exists (do not re-build)

| Concern | Where it lives | Status |
|---|---|---|
| `rebindSceneMeshes(liveScene)` — re-targets `EntityRenderer.meshMap` to live `entityRoot` by name | `client/src/2-systems/render/EntityRenderer.ts:2654` | Complete |
| `resolveEntityRoot(scene)` — finds `entityRoot` by name, falls back to scene | `client/src/2-systems/render/world/EntityRootOriginOffset.ts:111` | Complete |
| `setSceneRoot(root)` — THE funnel for scene-root swaps; calls `rebindSceneMeshes` | `client/src/4-runtime/runtime/foundation/EngineRuntimeApi.ts:713` | Complete |
| `resolvePrefabVisualSource(prefab)` — ONE rule: `assetKey` if it resolves, else `compositeMesh`, else primitive | `client/src/2-systems/gameplay/systems/assets/PrefabVisualSource.ts:90` | Complete |
| `hasAsset(key)` — checks registered templates + loaded cache | `client/src/2-systems/gameplay/systems/assets/AssetRegistry.ts` | Complete |
| `registerBuiltinModelAssets()` — ~200 procedural templates + 106 authored `.glb` refs | `client/src/assets/models/index.ts` | Complete |
| `PrefabSystem.getSpawnCatalog()` — spawn-library entries from registered prefabs | `client/src/2-systems/gameplay/systems/spawning/PrefabSystem.ts:728` | Complete |
| `SpawnLibraryMetadata` — canonical catalog shape the editor UI consumes | `client/src/4-runtime/ui/SpawnLibraryMetadata.ts` | Complete |
| Play/edit cycle root-sync test | `test/client/editor/PlayEditCycleRoot.test.ts` | Complete |

---

## What is broken

1. **No shared model manifest.** Model keys live in ≥5 places (`assets/models/index.ts`, `assets/prefabs/*.json`, `assets/prefabs/*.ts`, `shared-contracts/frontier-waypoints.ts`, `PrefabSystem.registerModelPrefab()`). Editor + runtime each maintain their own idea of which keys exist.
2. **P-cycle mesh binding not editor-owned.** `rebindSceneMeshes` is called from `setSceneRoot()` and `WorldBuildService`, but no editor-owned ModeManager listener rebinds on enter-editor/enter-play. Editor placement re-homes individual meshes via `ensurePlacedPrefabMeshAttachment` — a band-aid, not a root fix.
3. **No runtime model-integrity check.** Tests run under vitest, not at editor startup. Unresolvable `assetKey` draws grey wireframe silently.
4. **Two spawn-library build paths.** `EditorAuthorityCoordinator.syncEditorPrefabLibrary()` and `TitanContentPipeline.buildEditorSpawnLibrary()` both call `EditorMenu.setSpawnLibrary()` from `getSpawnCatalog()` — the last caller wins, with no guaranteed ordering.
5. **`builtinSpawnEntries` is editor-specific** (cube, sphere, weapons, tomes) — NOT in the prefab catalog, read directly via `getSpawnEntries()`. It stays as-is; it is not part of the catalog consolidation.

---

## Tasks (ordered)

### Task 1 — Shared model manifest in shared-contracts

**Problem:** Model keys have no single owner.

**Decision:** Hand-maintained `MODEL_MANIFEST` in `packages/shared-contracts/src/world/model-manifest.ts`:
- `ModelManifestEntry`: `{ key; source: 'procedural' \| 'glb'; path?: string; category?: string; displayName?: string; tags?: string[]; previewScale?: number }`
- `MODEL_MANIFEST`: readonly array — one entry per model key registered in `registerBuiltinModelAssets()` / `registerAuthoredModelAsset()`.
- `modelManifestKey(key)`: lookup helper returning `ModelManifestEntry \| undefined`.
- Zero engine/THREE imports.

`assets/models/index.ts` keeps owning the factories and `.glb` registration (client-side content). The manifest is the reader's single source of truth.

**Target files:**
- `packages/shared-contracts/src/world/model-manifest.ts` (new)
- `packages/shared-contracts/src/index.ts` — re-export

**Validation:**
- `test/shared/model-manifest.test.ts` — keys unique; every entry has `key` + `source`; `glb` entries have `path`
- `test/shared/model-manifest.prefab-parity.test.ts` — every `assetKey`/`modelKey` in `BUILTIN_PREFABS` and `assets/prefabs/*.json` appears in `MODEL_MANIFEST` (manifest ⊇ referenced keys)

---

### Task 2 — Runtime model-integrity validation at editor startup

**Problem:** Unresolvable `assetKey` draws grey wireframe silently.

**Decision:** Add `validateModelIntegrity()` that checks every registered prefab's `assetKey`/`modelKey` against `hasAsset()` and logs a clear error per unresolvable key. Runs once when the editor spawn library is built (via `EditorAuthorityCoordinator.syncEditorPrefabLibrary` / `TitanContentPipeline.buildEditorSpawnLibrary`). Not fatal.

**Target files:**
- `client/src/2-systems/gameplay/systems/assets/ModelIntegrity.ts` (new) — `validateModelIntegrity(prefabSystem)`
- `client/src/4-runtime/runtime/EditorAuthorityCoordinator.ts` — call in `syncEditorPrefabLibrary`
- `client/src/4-runtime/content/TitanContentPipeline.ts` — call in `buildEditorSpawnLibrary`

**Validation:**
- `test/client/gameplay/ModelIntegrity.test.ts` — unresolvable key reported; resolvable key passes; missing `assetKey` + `compositeMesh` passes; both missing passes (primitive)

---

### Task 3 — Editor-owned P-cycle rebind listener

**Problem:** No editor-owned ModeManager listener calls `rebindSceneMeshes` on enter-editor/enter-play. `setSceneRoot()` calls it, but editor placement paths may run between scene swaps without rebinding.

**Decision:** Register a ModeManager listener in the editor bootstrap (`createRuntimeUiCompositionCoordinator.ts`, alongside the existing listener at line 1662) that calls `EntityRenderer.rebindSceneMeshes(Engine.getEngineScene())` on `onEnterEditor` and `onEnterPlay`. `rebindSceneMeshes` is idempotent — double calls with `WorldBuildService` are harmless.

**Target files:**
- `client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts` — add rebind to existing ModeManager listener
- `client/src/4-runtime/editor/tools/PrefabPlacementSystem.ts` — audit: confirm no cached `entityRoot`/`scene` references (all access via `resolveEntityRoot(Engine.getEngineScene())` at call time)

**Validation:**
- `test/client/editor/PlayEditCycleRootPListener.test.ts` (new) — listener calls `rebindSceneMeshes` on enter-editor/enter-play; meshMap re-targets to live scene
- Existing `PlayEditCycleRoot.test.ts` stays green

---

### Task 4 — Single spawn-library build path from catalog

**Problem:** Two callers (`EditorAuthorityCoordinator` and `TitanContentPipeline`) independently call `setSpawnLibrary()` from `getSpawnCatalog()` — last caller wins, no guaranteed ordering.

**Decision:** Keep both callers (they serve different bootstrap paths) but ensure both build from `getSpawnCatalog()` via `resolvePrefabVisualSource`, so `assetUrl`/`previewRenderData`/`buildSpawnRequest` come from one rule. `builtinSpawnEntries` (editor primitives/tools) is NOT part of this — it stays editor-specific.

**Target files:**
- `client/src/4-runtime/runtime/EditorAuthorityCoordinator.ts` — `syncEditorPrefabLibrary` already uses catalog; confirm `buildSpawnRequest` uses `resolvePrefabVisualSource`
- `client/src/4-runtime/content/TitanContentPipeline.ts` — `buildEditorSpawnLibrary` already uses `getSpawnCatalog()`; confirm `buildPrefabRenderData` uses `resolvePrefabVisualSource`

**Validation:**
- `test/client/editor/SpawnLibraryCatalogConsistency.test.ts` — every catalog entry has `assetUrl` or `previewRenderData`; no duplicate ids produced by either builder

---

### Task 5 — Model preview/thumbnail reliability (depends on Task 1)

**Problem:** 360+ per-card preview scenes/renderers; `previewRenderData` falls back to generic thumbnails when `buildSpawnRequest` is absent.

**Decision:** Previews resolve through `resolvePrefabVisualSource` + model manifest: model entries render a clamped instance; composite entries render composite parts; primitive entries render generic shape. Preview canvases created lazily, disposed on teardown — no leaked WebGL renderers.

**Target files:**
- `client/src/4-runtime/ui/preview/RenderDataPreview.ts` — model-aware preview rendering
- `client/src/4-runtime/ui/docking/GridSpawnLibrary.ts` — preview lifecycle/disposal

**Validation:**
- `test/client/ui/preview/ModelPreview.test.ts` — model key renders non-empty scene; unresolvable key renders fallback without throwing; teardown disposes renderer

---

### Task 6 — Serialization round-trip preserves model references

**Problem:** Confirm `assetKey` inside `render` component data survives save→load.

**Decision:** Audit `SceneSerializationSystem.serializeScene`/`deserializeScene` for render component preservation. Confirm `PrefabSystem.create()` re-resolves models through `resolvePrefabVisualSource` on load.

**Target files:**
- `client/src/4-runtime/editor/SceneSerializationSystem.ts` — audit render component serialization
- `client/src/2-systems/gameplay/systems/spawning/PrefabSystem.ts` — confirm `create()` re-resolves model

**Validation:**
- `test/client/editor/SceneSerializationModelRoundTrip.test.ts` — entity with `assetKey` survives serialize→deserialize; `assetKey` preserved in render component

---

## Out of scope

- `.glb` authoring pipeline at runtime — manifest declares `.glb` paths; loading is `GltfModelCache`'s job
- Model browser UI redesign — data contract and preview reliability only
- Server-side model validation — manifest is shared; server checks are separate
- `builtinSpawnEntries` consolidation — editor-specific primitives, not catalog duplicates

---

## Guardrails

- No gameplay behaviour change
- Shared-contracts: zero engine/THREE imports
- One owner per mapping: manifest owns model key list; `PrefabSystem` owns prefab registration; `resolvePrefabVisualSource` owns visual-source decision
- Layer order: `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`
- Mutation-checked tests that fail when behaviour returns

---

## Recommended order

1. Task 1 (model manifest) — foundation
2. Task 2 (model integrity) — catches broken references at startup
3. Task 3 (P-cycle rebind listener) — fixes invisible-after-P-cycle symptom
4. Task 4 (single spawn-library build path) — removes dual builders
5. Task 5 (preview reliability) — polish, depends on Task 1
6. Task 6 (serialization round-trip) — confirms saved levels preserve models

## Resolved open questions

| Question | Decision |
|---|---|
| Manifest: auto-generated or hand-maintained? | Hand-maintained table; parity test catches drift |
| Double-rebinding risk with WorldBuildService? | `rebindSceneMeshes` is idempotent — harmless |
| Is `builtinSpawnEntries` part of catalog consolidation? | No — editor-specific primitives/tools, stays as-is |
| Are there two spawn-library builders? | Yes — `EditorAuthorityCoordinator` and `TitanContentPipeline`; both build from `getSpawnCatalog()`, unify the build rule not the caller |
