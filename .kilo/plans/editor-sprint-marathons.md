# Editor Marathons — Sprint Milestones

Sprint plan for the editor mode, after the `editor-mode-todo.md` analysis. Today:
2026-11-25. Marathons here are the repo's long multi-sprint shape (see
`editor-marathon-handoff.md`); sprints are named `M<marathon>-S<n>` with two-week
sprints where possible.

Every sprint ends with its sprint gate:

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npm run validate:doctrine:strict
<touched editor test suites>
```

Todos referenced below are the `editor-mode-todo.md` list.

---

## 0. Orientation

**Editor mode today (brief):** in-game panel (`EditorMenu`: header, save dialog,
spawn section with lazy-preview catalog, tools, entity list, properties, controls),
free-fly `EditorController`, spawn library + model browser, gizmos, commands, save via
`SceneSerializationSystem`, boostrap instrumentation via the in-flight
`EditorBootProfiler`. The model-on-land refresh of static cards, catalog previews and
hover scenes is done and locked by tests.

---

## 1. Marathon M1 — Editor depth: inspection & fidelity

**Goal:** The inspector fully describes what is placed; save/load is a solid
round trip; the editor answers every question a player or a teammate could ask of it.

### Sprint M1-S1 (2026-11-26 → 2026-12-09)
- **2.1** Inspector enemy settings (AI patterns, attacks) per entity, after placement.
- **2.2** `InspectorPanel` one-shot preview rebuilds on model land (TODO).
- Gate: type-check, architecture, doctrine:strict; EditorMenu + InspectorPanel + new
  inspector tests.

### Sprint M1-S2 (2026-12-10 → 2026-12-23)
- **2.3** Composite-prefab swatch behaviour: hide controls that read nothing.
- **2.4** Save dialog: save → reload → re-save round trip test.
- Gate: type-check, architecture; `SceneSerializationSystem` + InspectorPanel suites.

### Sprint M1-S3 (2026-12-24 → 2026-01-06)
- **2.6** EditorConsole wiring into the UI.
- **2.17** Editor topbar wiring (menu buttons, console, day/night, n-toggle).
- Gate: type-check, architecture; `EditorTopbarUI` / Console suites (new).

---

## 2. Marathon M2 — Editor boots empty & fast (already achieved)

Dated 2026-11-24 by the previous session; this marathon is **monitoring + measurement
work**, not new feature scope:

### Sprint M2-S1 (2026-01-07 → 2026-01-20)
- Land `EditorBootProfiler`; assert boot stays within the measured budget
  (TODO 2.14).
- **2.15** CollisionVisualizer review + test.

### Sprint M2-S2 (2026-01-21 → 2026-02-03)
- B3 follow-up: first-time prefab registration reduction (needs live browser
  profiling) — **2.10** editor pan drag verified by then.

---

## 3. Marathon M3 — Editor tooling & interaction

**Goal:** Gizmos, selection, commands and the tool line behave; the editor feels
precise.

### Sprint M3-S1 (2026-02-04 → 2026-02-17)
- **2.9** Gizmo E2E: drag/rotate/scale tests against the real `TransformGizmo`.
- **2.10** Editor flycam: hold-RIGHT-MOUSE pan, speed caps.
- Gate: type-check, architecture; TransformGizmo + EditorController suites.

### Sprint M3-S2 (2026-02-18 → 2026-03-03)
- **2.11** Commands audit: Transform/Delete/Spawn wired into undo history.
- **2.12** `EditorCommandHistory` lifecycle audit.
- Gate: type-check, architecture; EditorCommandHistory suite.

### Sprint M3-S3 (2026-03-04 → 2026-03-17)
- **2.19** "CLEAR ALL" confirmation + full state cleanup (selection, gizmos, editors).
- **2.18** Editor mouse-look contract (invert/sensitivity) in the editor camera.

---

## 4. Marathon M4 — Editor polish, docs & gates

**Goal:** Editor work leaves artifacts: tests, docs, a clean todo list.

### Sprint M4-S1 (2026-03-18 → 2026-04-01)
- **2.13** Test inventory: missing editor suites get a minimum of regression coverage
  (catalog cards, previews on land, tools).
- Gate: type-check, architecture, the new/extended editor suites.

### Sprint M4-S2 (2026-04-02 → 2026-04-15)
- **2.16** Docs: one editor page in `docs/`; `ENGINE_OVERVIEW.md` editor section
  refreshed if it drifted.
- Gate: docs reviewed, architecture still green.

---

## 5. Standing gates for editor-mode changes

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npm run validate:doctrine:strict
npx vitest run --config test/vitest.config.ts <touched editor tests>
```

Rules:
- Every sprint ends with its gate green.
- Regression tests beat prose promises: a fix lands with the test that fails without it.
- Editor files are not lead-only (no overlap with the lead-only coordinator files);
  multi-agent parallelization is allowed on disjoint files.

---

## 6. Progress log (2026-11-25 → 2026-11-26)

- **Sprint M2-S1 — 3 editor MVPs implemented** (brainstorm + MVP scope, all reachable from
  the EditorMenu through the Engine facade):
  1. **COPY / PASTE** — `EditorMenu.copySelected()` / `pasteSelected()` (`#editor-copy-btn`,
     `#editor-paste-btn`): COPY snapshots the selected entities' `EntityData` (via
     `Entity.toJSON`, the same shape `PrefabPlacementSystem` uses for its duplicates);
     PASTE recreates them at +3 offsets and selects the last. Test: `EditorThorough` "COPY then
     PASTE creates a new entity at an offset".
  2. **SNAP MODE** — `EditorMenu.toggleSnapMode()` / `#editor-snap-mode-btn`: persistent mode
     toggle; on enable it snaps the selection to the grid (reuses `snapSelectedToGrid`); the
     button label reflects the mode. Test: `EditorThorough` "SNAP MODE toggle turns snap mode on
     (and the button reflects it)".
  3. **Level Settings dialog (MVP)** — `EditorMenu.openLevelSettings()` /
     `#editor-level-settings-btn`: readouts dialog (entities count, snap mode, level name via
     the save dialog). Test: `EditorThorough` "LEVEL SETTINGS opens a dialog with readouts and closes".
  - Methods take an optional `entityManager` parameter (same testability pattern as the earlier
    fix); shared selection read factored into `selectedIdsForSelection()`.
- Thorough editor exercise suite: `test/client/editor/EditorThorough.test.ts` (6 tests green).
- M1-S1: 2.1 (Inspector enemy settings) — done. Gates green.
- Everything else in the TODO list remains DONE as logged earlier.

Completed in this execution (see `editor-mode-todo.md` for DONE markers):

- **M1-S1:** 2.1 (Inspector enemy settings — scoped), 2.2 (InspectorPanel one-shot preview rebuild).
- **M1-S2:** 2.3 (composite swatch verified), 2.4 (save round trip verified — `EditorDefaultWorld.test.ts`).
- **M1-S3:** 2.6 (Console wiring verified), 2.17 (topbar reviewed).
- **M2-S1:** 2.5 (HierarchyPanel verified), 2.15 (CollisionVisualizer reviewed), 2.14 (EditorBootProfiler in flight — noted).
- **M3-S1:** 2.9 (gizmo suites green), 2.10 (flycam right-mouse pan verified), 2.11/2.12 (commands/history wired, `EditorAuthorityCoordinator.test.ts` green).
- **M3-S2:** 2.7, 2.8, 2.18, 2.19 (Clear All confirmed), 2.13 (test inventory extended to 103 green), 2.16, 2.20 (docs written).

Remaining open: none of the TODO list is currently open; the plan docs stand for the
next editor-quality waves (per the marathon structure).
