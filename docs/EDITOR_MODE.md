# Editor Mode — how to use it (docs for 2.20)

The in-game editor opens with hotkey **N** (takes the input context away from `'game'`
on open, hands it back on close). It is rebuilt from an empty `editor_world` level by
default — the frontiers are not in it.

## Layout

The panel (`EditorMenu`) is a stack of sections; the tree numbers are the DOM ids:

- `editor-header` — SAVE LEVEL / close
- `editor-save-dialog` — level name input + SAVE/CANCEL (Enter saves, Escape closes)
- `editor-hints` — quick keyboard hints
- `editor-object-spawn` — the spawn section:
  - `editor-spawn-categories` — category sidebar (filter via `editor-spawn-search`)
  - `editor-spawn-catalog` — the card grid (`GridSpawnLibrary`)
- `editor-tools` — physgun / day-night / rotate / fire / damage zone + status lines
- `editor-entity-list` — selected entity list (search + items)
- `editor-properties` — the `InspectorPanel` properties of the selected entity
- `editor-controls` — DELETE and CLEAR ALL

`EditorController` is the free-fly camera (clamped to the world barrier, `y ≥ -2`);
**hold RIGHT MOUSE + drag** to pan. Panning with modifiers (Alt/Ctrl/Cmd) and the
scroll wheel adjust speed.

## Spawning

- Drag a card from the catalog onto the viewport to place a prefab (drag images are
  captured with `setDragImage`).
- A model prop's preview in the catalog shows a red 404 checkerboard while its `.glb`
  is still loading and flips to the real model when the load lands (see
  `GridSpawnLibrary.refreshPreviewWhenModelLands` / `refreshHoverWhenModelLands`).

## Properties (the inspector)

- A selected entity's properties show name, lock, hitbox, script-gate, invisible,
  player-model, transform (position/rotation/scale), material (composite prefabs edit
  each part's colour/surface/roughness), etc.
- One-shot preview thumbnails rebuild when the model they were waiting on lands.
- Editor-placed enemies convert to dummies on the first play cycle (see
  `DummyEnemySystem.seedFromEditorEntities`).

## Tools & selection

- `GizmoSystem` + `TransformGizmo` — select, translate, rotate, scale modes
  (`EditorController`'s gizmo facade).
- `EditorCommandHistory` — `EditorAuthorityCoordinator` pushes
  `TransformEntityCommand` / `SpawnEntityCommand` / `DeleteEntityCommand`; the panel
  also wires undo for edits made in place.
- CLEAR ALL asks for confirmation (`confirm('Delete ALL entities? This cannot be
  undone.')`), detaches the gizmo and clears selection.

## Persistence

- SAVE writes via `saveLevelToStorage` → `Engine.saveMap(name)`; the round trip is
  guarded by `EditorDefaultWorld.test.ts`.
- `SceneSerializationSystem` serializes the world for save/load; `CollisionVisualizer`
  rebuilds on `persistenceLifecycle` events.

## Keyboard shortcuts worth knowing

- `N` — open/close the editor (input-context round trip)
- `E` — pickup bar, `R` — inventory, `1–9` — combat tools (from `ToolbarSystem`)
- Console — `GameConsole` (`Console.ts`), input starts with `/`; input is suppressed
  while it is open (`isConsoleOpen()` guards)

## Notes

- Editor work is gated by `npm run type-check`, `npm run validate:architecture`,
  `npm run validate:authority`, `npm run validate:doctrine` / `:strict` and the touched
  test suites (`npm run validate:doctrine:strict`, per AGENTS.md §6).
- `EditorBootProfiler` measures the boot path (`window.__editorBootMetrics`).
