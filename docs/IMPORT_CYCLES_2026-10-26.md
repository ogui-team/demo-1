# Import Cycles — the 2026-10-26 measurement

**Status:** one real synchronous cycle group remains. It is architectural debt,
not a live init-order failure. Do not start the 27-port refactor from
`docs/ENGINE_JOURNEY.md` to chase it.

## Why the old numbers disagree

Two figures are still quoted:

| Source | Files | Cycles | What it actually counted |
|---|---:|---:|---|
| `docs/ENGINE_JOURNEY.md` | 1,852 | 37 | skott over the source tree, including type-only imports |
| `tmp/skott-dependency-graph.txt` (2026-10-23) | 1,823 | 29 | the same class of raw edge, one week later |
| `npm run audit:cycles` (this note) | 1,088 | **1 group (19 files)** | synchronous **value** imports only |

The old figures are not wrong arithmetic; they answer a different question.
`import type { Foo }` is erased by TypeScript and cannot produce an undefined
runtime binding. A dynamic `import()` is a lazy chunk boundary — it is the
opposite of an init-order edge. Counting either turns ordinary code-splitting
and type-only layering into "cycles."

The same analysis *with* dynamic imports included is 2,598 edges and one
100-file component. Excluding them is 2,557 edges and one 19-file component.
Forty-one lazy edges are the difference between "the runtime is one knot" and
"the runtime has one knot."

Reproduce:

```
npm run audit:cycles
npm run audit:cycles -- --include-dynamic
npm run audit:cycles -- --json
```

The tool lives in `scripts/audit-import-cycles.mjs`. It is diagnostic, not a
gate; the remaining group would have to be baselined before it could block CI.

## The one remaining group

All 19 files are in `client/src/4-runtime`:

```
editor/EditorMenu.ts
editor/tools/EditorPainterSystem.ts
editor/tools/SelectionSystem.ts
editor/tools/TerrainPenTool.ts
editor/tools/TriggerVolumeTool.ts
editor/tools/WhiteboxTool.ts
runtime/BootstrapKit.ts
runtime/foundation/CorridorOrchestrator.ts
runtime/foundation/Engine.ts
runtime/foundation/EngineBootstrapCore.ts
runtime/foundation/EngineBootstrapper.ts
runtime/foundation/EngineRuntimeApi.ts
runtime/foundation/PlayController.ts
runtime/foundation/state/StateManager.ts
runtime/foundation/state/hydrateStateManager.ts
ui/InventoryCharacterView.ts
ui/InventoryGridUI.ts
ui/LevelPersistence.ts
ui/SettingsPanel.ts
```

The short version of the knot:

```
Engine.ts
  -> EngineBootstrapper / EngineBootstrapCore / EngineRuntimeApi
EngineBootstrapper / EngineBootstrapCore
  -> BootstrapKit (a barrel)
BootstrapKit
  -> EditorMenu / SelectionSystem / EditorPainterSystem / TriggerVolumeTool
EditorMenu / tools / InventoryGridUI / SettingsPanel / LevelPersistence / hydrateStateManager
  -> Engine.ts
```

and a second path:

```
EngineRuntimeApi
  -> CorridorOrchestrator
  -> EngineBootstrapCore
  -> BootstrapKit
  -> EditorMenu
  -> Engine.ts
  -> EngineRuntimeApi
```

`Engine.ts` is both the public facade and the module that imports the bootstrap.
Every editor/UI consumer imports the facade, so the facade's own dependency on
the bootstrap closes the loop.

### It is not a one-line fix

Cutting any single internal edge leaves a 17-file component. The best pair of
cuts leaves 13 files. The knot has several independent back-edges (the facade,
the `BootstrapKit` barrel, and `CorridorOrchestrator`'s use of
`createSystemContext`), not one accidental import. A "just change this import"
patch will look green and leave the cycle intact.

### It is also not currently a bug

The app boots, the bootstrap phase tests pass, and all 6,695 tests in the suite
pass. The cross-module calls are inside functions, not at module top level, so
webpack's partial-module handling has nothing undefined to hand out. That is why
this has survived several playtests. It is a hazard for the next init-order
change, not a present failure.

## What was fixed in this pass

- `runtime/bootstrap/phase6CoordinatorWiring.ts` imported `BootstrapPhaseContext`,
  `Phase3_GameplayRuntime`, `Phase4_NetworkingRuntime` and `Phase5_UIRuntime`
  through `./phases`, while `./phases` re-exports phase 6. Direct imports remove
  that two-file barrel cycle. `npm run audit:cycles` went from two groups to one.
- The previously known kernel → `public-api` barrel cycle is gone in the current
  tree (`SimulationKernel` imports the bus directly). Do not "re-fix" it.

## If it is ever paid down

Do it in this order, one branch per step, with the bootstrap suites after each:

1. **Unbarrel the runtime core.** `EngineRuntimeApi` and `EngineBootstrapCore`
   import dozens of classes from `BootstrapKit`. Most are types. Split the
   import into the few value functions (from their direct modules) and
   `import type` for the rest, so the core no longer evaluates the editor/UI
   re-exports.
2. **Point the editor/UI at the implementation.** Change the 11 facade
   consumers (`EditorMenu`, the five editor tools, `InventoryGridUI`,
   `InventoryCharacterView`, `SettingsPanel`, `LevelPersistence`,
   `hydrateStateManager`) from `Engine` to `EngineRuntimeApi`. `Engine` keeps
   its public surface; it stops being the import that pulls in the bootstrap.
3. **Invert the corridor factory.** `CorridorOrchestrator` imports
   `createSystemContext` from `EngineBootstrapCore`, which is what makes
   `EngineRuntimeApi → CorridorOrchestrator → bootstrap` a cycle. Move the
   factory to a lower module (re-exporting it from `EngineBootstrapCore` keeps
   the documented owner) or pass it into the orchestrator.
4. Re-run `npm run audit:cycles` and the bootstrap suites:
   `test/client/engine/runtime/bootstrap/phases.test.ts`,
   `test/client/runtime/BootstrapPhaseContracts.test.ts`,
   `test/client/runtime/BootstrapMinimalRuntimeCoverage.test.ts`.

That is a 1–2 day inversion, not a test cleanup. It should not be tacked onto
the end of a long session, and it should be live-playtested because the failure
mode it could introduce (a partially initialized module) is exactly the class
of bug that a unit test with mocked modules will not see.

## Recommendation

Stop here. The 37-cycle figure is stale; the real synchronous graph has one
group; the one group has no known runtime failure; the small barrel cycle found
this pass is fixed. The next useful move is a deliberate inversion branch, not
another "fix circular dependencies" pass at the end of a session.
