# Fix Plan — Editor Play Toggle Teardown (Ghosts, Stale, Double-Spawn, Delete Unresponsive)

**Goal:** Repeated editor ↔ play toggles should not leave ghost entities, stale players, leaked listeners, double-spawned models, or make the editor unresponsive (gizmo not appearing, delete in hierarchy not removing entities).

**Agent:** editor-tools

**Evidence from playtest (Session B):**
- `B1.2 Place entity` — "once i drag in a model, all previous things turn invisible etc.. very buggy"
- `B1.3 Play toggle 1` — "all turn invisible afterwars" / brackish fern stays through cycles but inventory changes between cycles (gold bag → aurelia frontier loadout)
- `B1.4 Return to editor` — "isolate button does work, but there is no unisolate button"
- `B2.3 Spawn-library drag` — "after some cycles everything becomes unresponsive, i click the fern but no gizmo and i delete it in the scene hierarchy and it doesnt dissapear"
- Additional note: "models spawning twice, once where i placed them and then once very very high above at the same coordinates"
- `B1.5`/`B1.6` — second/third cycle behavior degrades

**Code to inspect:**
- `client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts` — `ui:toggle-editor-play` handler, editor↔play transitions.
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` — `resumeGameMode`, `closeSessionToMainMenu`, play-mode entry/exit.
- `client/src/4-runtime/editor/**` — entity placement, gizmo, hierarchy, isolate/unisolate, delete.
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts` — phase teardown, listener registration/disposal.
- Look for: entities created on play entry that aren't disposed on play exit; listeners registered on toggle without cleanup; spawn-library drag re-registration.

**Steps:**
1. Reproduce: Open editor, place entity, press P (play), press P (editor), repeat 3×. Observe: models double-spawn, entities turn invisible, gizmo stops appearing, delete in hierarchy stops working.
2. Trace play entry: what entities/systems are created? Trace play exit: are they disposed? Look for registered listeners that accumulate across cycles.
3. Trace editor re-entry: is the entity hierarchy cleared/restored correctly? Is the gizmo re-wired?
4. Fix teardown: ensure every runtime-owned component (listeners, nodes, subscriptions, DOM roots) registers teardown on play exit. Ensure editor re-entry restores a clean state.
5. Fix double-spawn: ensure placement doesn't create a second entity at elevated coordinates.
6. Add unisolate button if missing (editor UX gap).

**Verification:**
- 3× editor↔play toggle cycle: no ghost entities, no double-spawn, gizmo appears each cycle, delete in hierarchy works, isolate/unisolate both present.
- `npm run type-check`
- `npm run validate:architecture`
- `npx vitest run --config test/vitest.config.ts test/client/engine/editor`
- Re-run Session B1.1–B2.5 from the playtest plan: all Worked? = Y

**Playtest reference:** `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Session B, B1.1–B2.5)