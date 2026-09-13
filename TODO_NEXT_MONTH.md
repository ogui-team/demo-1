# TODO - Next Month

Last updated: September 7, 2026

This is the active follow-up list after the layer architecture refactor, editor-to-play symmetric toggle, and Drift Bomb role selection fixes.

## Current state
- Editor DOM overlay is active and visible above the canvas.
- Editor <-> Play symmetric two-way `P` toggle transitions between `in_game` and `play_in_editor` cleanly without getting stuck in `menu`.
- Drift Bomb role selection activates pointer lock on gesture and aligns spawn orientation facing the arena center.
- Layer boundary architecture validator (`npm run validate:architecture`) passes with 0 violations across 515 client files, 60 server files, and 22 shared contract files.
- Full repo type-check (`npm run type-check`) passes; kernel test baseline is 88/88 green (`npx vitest run test/kernel --config test/vitest.config.ts`) including multi-instance and teardown isolation.
- SystemContract architecture (v0.3.1) is live: `EngineBootstrapCore.createSystemContext()` is the single source of truth; registry-owned `SystemContractStore`; no system-access globals.

## 1. Verify room authoring end-to-end
- Create at least one drafted room in the live editor and confirm the hierarchy shows:
- room parent
- wall children
- floor child
- Confirm grouped selection and deletion behave correctly for room parents.
- Confirm room metadata persists across save/export/import.
- Target files:
- `client/src/4-runtime/editor/tools/WallDraftingTool.ts`
- `client/src/4-runtime/editor/tools/RoomGroupingSystem.ts`
- `client/src/4-runtime/ui/docking/HierarchyPanel.ts`

## 2. Lock down editor -> play regression coverage [COMPLETED]
- Regression test added in `test/client/runtime/RuntimeControllerSymmetry.test.ts` for symmetric `P` toggle, typing target suppression, and spawn rotation.
- Target files:
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts`
- `client/src/4-runtime/ui/UICompositionCoordinator.ts`
- `test/client/runtime/RuntimeControllerSymmetry.test.ts`

## 3. Consolidate editor UI layering
- Decide whether the lightweight overlay toolbar and the dock toolbar should coexist or be merged.
- Remove redundant controls if they create conflicting editor entry points.
- Keep the bootloader layer separate from editor runtime UI.
- Target files:
- `client/src/4-runtime/editor/ui/EditorToolsUI.ts`
- `client/src/4-runtime/editor/ui/EditorUIOverlay.ts`
- `client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts`

## 4. Remove hot-path debug noise [COMPLETED]
- High-frequency logs in movement/interpolation/runtime loops gated behind debug flags or removed (`NetworkMovementPrediction.ts`).

## 5. Restore clean client type-check [COMPLETED]
- Fixed all adapter mismatches and layer imports.
- `npm run type-check` (client & server) passes with zero errors.

## 6. Close documentation gaps
- Keep `docs/DOM_OVERLAY_ARCHITECTURE.md` as the reference for the new UI layering model.
- Update editor docs once room grouping is manually verified in-browser.
- Remove or archive stale notes that still describe the old UI/runtime assumptions.

## Execution order
1. Manually verify drafted room grouping in the live editor.
2. Add regression coverage for editor -> play and overlay layering.
3. Consolidate overlapping editor UI controls.
4. Remove hot-path debug logging.
5. Fix the remaining client type-check blocker.
6. Refresh docs after behavior is confirmed.

## Constraints
- Keep changes narrow and behavior-focused.
- Prefer regression tests over more runtime logging.
- Do not reopen broad feature work until the editor/play loop and hierarchy behavior are stable.
