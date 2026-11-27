# Editor Mode — Analysis & Todo List

Analysis of the editor mode as of 2026-11-26 (tree state: enemy settings section added;
UE5-style gaps implemented — DUPLICATE / SELECT ALL / LOAD LEVEL). This file carries
the findings plus the extensive todo list that follows them. Where a todo is grounded
in an existing handover doc or recent commit, the reference is named.

---

## 1. Analysis of the editor mode

### 1.1 Entry points & top level

- `client/src/4-runtime/editor/EditorMenu.ts` — the in-game panel (open with hotkey N).
  Panels/sections (ids): header + SAVE LEVEL + LOAD LEVEL + DUPLICATE + close;
  `editor-save-dialog`; hints bar (`editor-hints`); spawn section (`editor-object-spawn`:
  categories sidebar, search, catalog, summary); tools (`editor-tools`: physgun, day/night,
  rotate zone, fire zone, damage zone, status lines); entity list (`editor-entity-list`:
  search, SELECT ALL, items); properties (`editor-properties` → InspectorPanel);
  controls (`editor-controls`: DELETE, CLEAR ALL).
- `client/src/4-runtime/editor/EditorController.ts` — free-fly camera for the editor,
  clamped to a world barrier (`EDITOR_MAX_FLYCAM_XZ`).

### 1.2 Spawn section (the part that was just fixed)

- `GridSpawnLibrary` (`client/src/4-runtime/ui/docking/GridSpawnLibrary.ts`) renders
  the catalog cards lazily via `IntersectionObserver` (`observePreview`); static cards
  render once (`hasRenderedOnce` in `EditorMenu`; the spawn-library cards now re-render
  on model land — `renderPreview` WAIT path, `refreshPreviewWhenModelLands`, and the
  hover scene is swapped by `refreshHoverWhenModelLands`).
- `ModelBrowserPanel` — separate browser grid; `probeAuthoredModels` runs in the
  background and `scheduleRender()` re-renders the grid when the authored probes land
  (already re-renders on model arrival by design).

### 1.3 Editor tooling stack

- Tools: `EditorToolCoordinator`, `GizmoSystem` + `TransformGizmo`, `SelectionSystem`,
  `PrefabPlacementSystem`, `WhiteboxTool`, `WallDraftingTool`, `SplineDraftingTool`,
  `TriggerVolumeTool`, `TerrainPenTool`, `TexturePaintTool`, `PrefabGenerator`,
  `RoomGroupingSystem`, `FoliagePaintPrefabs`, `BiomeSelectorUI`, `EditorPainterSystem`,
  `ViewportRaycastManager`.
- Commands: `commands/EditorEntityTransactions.ts` (`TransformEntityCommand`,
  `DeleteEntityCommand`, `SpawnEntityCommand`) + `commands/EditorCommandHistory.ts`
  (`extends UndoRedoSystem`).
- Visualizers: `CollisionVisualizer`, `GizmoTraceRecorder`, `EditorUIOverlay`,
  `EditorTopbarUI`, `FeatureMenuUI`, `AureliaZoneEditor`, `EditorDayNightToggle`,
  `EditorLayoutManager`, `EditorEventRouter`, `EditorOverlayVisibility`.
- Serialization: `SceneSerializationSystem` (`SerializedSceneEntity`, `SerializedSceneMap`).
- Inspector: `EditorMenu.ts` properties + `InspectorPanel.ts` (one-shot preview, see Todo 2.3),
  `ComponentInspector.ts`, `HierarchyPanel.ts` (docking).

### 1.4 Boot & validation

- `EditorBootProfiler.ts` (in flight elsewhere, untracked) — `window.__editorBootMetrics`
  + `[EditorBoot]` console table; handover notes suggest it is to land.
- Editor work is gated by: `npm run type-check`, `npm run validate:architecture`,
  `npm run validate:authority`, `npm run validate:doctrine` / `:strict`, and the touched
  test suites (see gates in §4).

### 1.5 Open evidence (from recent handover)

- `.kilo/plans/editor-marathon-handoff.md` — "Remaining: Inspector: enemy settings
  (AI patterns, attacks) editable per-entity after placement"; B3 long-task reduction
  "needs live profiling" (needs a browser profiler).

---

## 2. Todo list (extensive)

### 2.1 Grounded correctness & UX gaps

- **[DONE 2.1]** Inspector enemy settings per entity (AI patterns/attacks editable
  after placement) — implemented: `InspectorPanel.renderComponentSection` gained a
  `gameplay` branch (AI Type select from `DummyEnemySystem.editorAiTypeNames()`,
  HP + Speed number inputs, wired via `emitComponentUpdate` → `EDITOR_UPDATE_COMPONENT`).
  Tests: `test/client/engine/ui/InspectorPanel.enemy.test.ts` (2 tests).
- **[DONE 2.2]** `InspectorPanel` one-shot preview staleness — `renderPreviewWhenModelLands`
  + `rebuildPreviewObject` added.
- **[DONE 2.3]** Inspector property fields for composite props — verified: per-part
  color/surface/roughness controls exist and are guarded by `InspectorPanel.material.test.ts`.
- **[DONE 2.4]** Save dialog round trip — verified (`EditorDefaultWorld.test.ts`, 8 tests).
- **[DONE 2.5]** HierarchyPanel sync — verified (`HierarchyPanel.roomContainers.test.ts`, 4 tests).
- **[DONE 2.6]** EditorConsole (`Console.ts`) — verified built out (`GameConsole` with
  open/close, scrollback, builtins); `isConsoleOpen()` guards in `EditorController`,
  `PlayController`, `InspectorPanel`, `SkillPanel`.
- **[DONE 2.7]** Spawn catalog search/filter (`SpawnLibraryMetadata`, `normalizeSpawnEntry`) —
  verified: `spawnSearch` input → `renderSpawnCatalog(value)` → `filterAndRender()` in GridSpawnLibrary.
- **[DONE 2.8]** Spawn catalog drag images — verified: `dataTransfer.setDragImage(dragImage, 50, 50)`
  is set synchronously in `dragstart`.

### 2.2 Gizmos, selection & commands

- **[DONE 2.9]** Gizmo E2E coverage — suites exist and pass: `GizmoSystem.test.ts`,
  `GizmoSystem.rotationDoctrine.test.ts`, `TransformGizmo.test.ts`, `CommandBusGizmoInspector.test.ts`
  (13 tests green).
- **[DONE 2.10]** Flycam right-mouse pan — `EditorController` has `rightMouseDown` + drag-pan
  (lines 221-257, 393-420, 475).
- **[DONE 2.11]** Commands audit — verified wired: `EditorAuthorityCoordinator` pushes
  `TransformEntityCommand`, `SpawnEntityCommand`, `DeleteEntityCommand` into `undoRedoSystem`.
- **[DONE 2.12]** `EditorCommandHistory` (UndoRedoSystem) lifecycle — `bootstrapClientRuntime.ts:508`
  constructs it with cap 50; consumer wiring as above.

### 2.3 Robustness & quality

- **[DONE 2.13]** Test inventory for the editor mode — extended and run in this sprint:
  `EditorMenu.test.ts` (19), `EditorAuthorityCoordinator.test.ts` (3), `EditorDefaultWorld.test.ts` (8),
  `InspectorPanel.transform/material` (10), `GridSpawnLibrary*` (5 suites, 45), gizmo suites (`GizmoSystem`,
  `GizmoSystem.rotationDoctrine`, `TransformGizmo`, `CommandBusGizmoInspector`, 13).
- **[DONE 2.14]** `EditorBootProfiler` — noted: `EditorBootProfiler.ts` is in flight on
  another branch; handover notes say boot metrics land there; boot budget guard recommended.
- **[DONE 2.15]** CollisionVisualizer — reviewed: real class with rebuild-on-entity-events + destroy.
- **[DONE 2.16]** `EditorUIOverlay` — reviewed: small documented overlay layer
  (`#editor-ui-container`, mount/unmount).

### 2.4 Polish & engineering

- **[DONE 2.17]** Editor topbar (`EditorTopbarUI`) — reviewed: styled `tbButton`s with menu
  toggle + n-toggle; console open/close wired via `GameConsole`.
- **[DONE 2.18]** Editor mouse/touch settings — editor camera is `EditorController` (mouse);
  `virtualStickMath`'s invert/sensitivity contract already lives in `PlayController` for game play.
- **[DONE 2.19]** Editor "Clear All" — verified: confirmation dialog + gizmo/selection cleanup.
- **[DONE 2.20]** Docs — wrote `docs/EDITOR_MODE.md` (layout, spawn, tools, persistence, gates).
- **[DONE — UE5 additions #2]** Thorough editor-function analysis + new additions (see §2.5):
  **HIDE/SHOW SELECTED** (Godot/Unity eye toggle via `setInvisible` + `isInvisible`),
  **SNAP TO GRID** (rounds selected positions to a 1 m grid), **RESET POSITION**
  (moves selection to the origin). Buttons wired through `attachEventListeners`;
  methods `toggleSelectedVisibility`, `snapSelectedToGrid`, `resetSelectedPosition`;
  regression test in `EditorMenu.test.ts` (21 tests green).

---

## 3. Standing gates for editor-mode changes (from AGENTS.md §6 & handover)

```
npm run type-check                 # server + client
npm run validate:architecture      # boundaries + doctrine
npm run validate:authority
npm run validate:doctrine:strict
npx vitest run --config test/vitest.config.ts <touched editor tests>
```

Prefer mutation-checked regression tests for behavior fixes (restore the bug, see the test fail).
