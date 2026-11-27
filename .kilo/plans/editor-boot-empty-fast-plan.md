# Plan — Empty, fast, observable editor launch from the main menu

## Goal
Main menu → **Tools → Map / Room Editor** opens a **completely empty editor**
(flat empty terrain, no frontier generation) **quickly**, with a **real staged
loading screen** while the unavoidable game runtime boots, and emits a
**phase-timing breakdown** so the remaining cost is measurable.

## Root cause (mapped, with evidence)

Entry: `MainMenu.openToolsScreen()` item `editor` (`client/src/4-runtime/ui/MainMenu.ts:741-745`)
→ `this.hide(); this._onOpenEditor?.()`.

`_onOpenEditor` is registered **twice** in `client/src/bootloader.menu.ts`; it is a
plain setter (`MainMenu.ts:396`), so **last write wins**:

- `:686-691` lightweight `bootstrapEditorRuntime` — **dead code**, silently overwritten.
- `:697-725` heavy `openEditor` — **the one that actually runs**.

Heavy path (`bootloader.menu.ts:697`):
1. `import('game-runtime')` — full game-runtime chunk (parse + eval).
2. `bootstrapExtendedRuntime()` — entire gameplay/network/UI/coordinator boot (phases 3–6).
3. `buildAureliaHubForEditor()` → `buildPersistentHub('aurelia_hub_editor')`
   (`coordinators/ClientWorldRuntimeCoordinator.ts:2358`) — generates the **whole
   10 km Aurelia frontier** (terrain, ~63k instanced props, set pieces) + `rebuildNavMesh()` + mount.
4. `overlay.openEditor()` — rebind + dock.

Why it feels like forever:
- Dominant costs are (2) full runtime bootstrap **and** (3) full frontier generation.
- **No visible feedback:** `updateBootloaderMessage()` writes into `#bootloader-ui`,
  which is set `display:none` at `bootloader.menu.ts:590-597`; and `buildPersistentHub`
  is called **without** a `reportBuildProgress` callback, so the loading screen never shows.

Primitives already available to fix feedback:
`AureliaLoadingScreen` (`showLoadingScreen`/`setLoadingProgress`/`hideLoadingScreenAfterDelay`/`yieldToFrame`),
`markLaunchStep`, `window.__boot_metrics` + `PerformanceMonitor`.
Fast "empty" default level: `buildEditorPreviewLevel()` → `buildFlatTestMap('editor_preview', true)`
(empty displaced terrain + skybox, no props/mobs) — `ClientWorldRuntimeCoordinatorLevelBuilders.ts:116`.

## Tasks

### 1. Open an empty world by default (remove the frontier build from the menu path)
- In `bootloader.menu.ts` `openEditor` (`:697-725`), **delete the `buildAureliaHubForEditor()` block** (`:713-720`).
- `overlay.openEditor()` then falls through `UICompositionCoordinator.openEditor`
  (`:1052-1057`) to `buildEditorPreviewLevel()` = empty terrain. No frontier, no navmesh rebuild.
- `RuntimeOverlayCoordinator.buildAureliaHubForEditor` (`:189-191`) becomes unused by this path.
  Decide: keep as an explicit opt-in (e.g. a future "Open Aurelia Frontier in editor" item)
  or delete. Recommend **keep the method, remove the call**; note it as now opt-in.
- The per-mode `onOpenModeInEditor` path (`bootloader.menu.ts:659-673`) is unchanged —
  that is a different action ("OPEN IN EDITOR" on a generated mode) and correctly builds + preserves.

### 2. Delete the dead lightweight registration
- Remove `menu.onOpenEditor(... bootstrapEditorRuntime ...)` at `bootloader.menu.ts:686-691`.
- Its intent (a fast editor) is now delivered by task 1. `bootstrapEditorRuntime.ts`
  then has no caller; leave the module in place or delete — recommend leaving with a
  one-line note that it is superseded, to avoid touching unrelated surface.

### 3. Editor-boot timing tool (the "debug tool")
- New `client/src/4-runtime/editor/EditorBootProfiler.ts` (layer 4-runtime):
  - `markEditorBootPhase(name: string): void` — push `{ name, t: performance.now() }`.
  - `finishEditorBoot(): EditorBootReport` — compute per-phase deltas, `console.table`,
    store on `window.__editorBootMetrics`, and mirror into `window.__boot_metrics`
    (`editor_*` keys) so `PerformanceMonitor` sees it.
  - Pure logic separable from `window` for unit testing.
- Instrument `bootloader.menu.ts openEditor`: mark `click`, `chunk_load` (around the
  dynamic import), `runtime_bootstrap` (around `bootstrapExtendedRuntime`), `overlay_open`
  (around `overlay.openEditor`). Call `finishEditorBoot()` after.
- `UICompositionCoordinator.openEditor` already computes `t0..t5` and logs
  `[App] Editor mode entered in …ms` (`:1078`); leave as-is (complementary detail).

### 4. Real staged loading screen during the heavy runtime boot
- In `bootloader.menu.ts openEditor`, replace `updateBootloaderMessage(...)` with
  `AureliaLoadingScreen`:
  - `showLoadingScreen()` first.
  - `setLoadingProgress({ label: 'Loading game runtime', progress: 0.2 })` before the import.
  - `setLoadingProgress({ label: 'Booting engine systems', progress: 0.5 })` before `bootstrapExtendedRuntime`.
  - `setLoadingProgress({ label: 'Preparing editor', progress: 0.85 })` before `overlay.openEditor`.
  - `hideLoadingScreenAfterDelay()` once the editor is up.
- This makes the still-heavy runtime boot legible instead of a silent multi-second freeze.

## Validation
- `npm run type-check`
- `npm run validate:architecture`
- New unit test `test/client/editor/EditorBootProfiler.test.ts` — pure delta math,
  ordering, and that `finishEditorBoot` produces one entry per phase (mutation-check:
  a dropped mark fails the count).
- Manual (`npm run dev:client`): Main menu → Tools → Map / Room Editor opens empty
  terrain fast; loading screen visible during boot; console prints `[EditorBoot]` table;
  `window.__editorBootMetrics` populated.

## Risks / notes
- `bootstrapExtendedRuntime()` remains the fixed cost even with an empty world; task 4
  makes it visible and task 3 quantifies it. If measurement shows it dominates, a
  follow-up could split an editor-only runtime — out of scope here.
- `buildAureliaHubForEditor` / `bootstrapEditorRuntime` become unused; flagged, not deleted,
  to keep this change surgical.
- Reusing the gameplay loading screen is safe (singleton overlay); ensure it is hidden
  on editor entry even on the error path (`finally`).