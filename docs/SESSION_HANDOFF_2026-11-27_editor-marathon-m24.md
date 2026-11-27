# Session Handover — 2026-11-27 — Editor Marathon (M1–M24) + Curious Agent

The editor tooling substrate was built out across **24 milestones** as tested,
engine-aligned TypeScript modules, plus a **Curious Agent** fuzz harness and a
headless **UI shell** foundation. Everything is additive and verified; the
runtime boot path was **not** modified.

**Status: COMPLETE & GREEN.** Do not re-implement; extend.

---

## 1. Verification (run these)

```
npx vitest run --config test/vitest.config.ts test/client/kernel test/client/editor
npm run type-check
npm run validate:architecture
```

Last result: **44 suites / 253 tests pass**, type-check clean, architecture
**0 violations**, doctrine OK.

Headless-only `stderr` noise (NOT failures): `THREE.WebGLRenderer: Error creating
WebGL context` (happy-dom has no GPU), happy-dom `AbortError` on fetch teardown,
`SaveLoadManager not initialized`, `THREE.Material: map undefined`. The suites
that print these still pass.

---

## 2. Milestone → module → test

| Milestone | Module | Test |
|---|---|---|
| M1 Transaction kernel | `1-kernel/core/editor/{EditorCommand,CommandHistory,SnapshotDiff,TransactionRunner}.ts` | `kernel/{EditorCommandHistory,SnapshotDiff,TransactionRunner}.test.ts` |
| Contracts (authority of truth) | `1-kernel/core/contracts/EditorContracts.ts` (`ICommand`, `ICommandBus`, `IEditorViewport`, `IVirtualFileSystem`, `IAssetDatabase`, `IPrefabInstance`, `ISelectionManager`, `IPlayInEditorKernel`; `createCommandBus`, `defineCommand`) | `kernel/EditorContracts.test.ts` |
| M2 Viewport | `4-runtime/editor/tools/{CameraFraming,CameraBookmarks,MarqueeSelection}.ts`, `2-systems/render/InfiniteGrid.ts` | `editor/CameraFraming.test.ts`, `render/InfiniteGrid.test.ts` |
| M3 Outliner | `4-runtime/editor/outliner/OutlinerQuery.ts` | `editor/OutlinerQuery.test.ts` |
| M4 Assets/VFS | `1-kernel/core/assets/AssetDatabase.ts` (`MemoryVFS`, `AssetDatabase`, `contentHash`) | `kernel/AssetDatabase.test.ts` |
| M5 Prefab overrides | `1-kernel/core/editor/PrefabOverrides.ts` | `kernel/PrefabOverrides.test.ts` |
| M6 Schema inspector | `1-kernel/core/editor/SchemaInspector.ts` | `kernel/SchemaInspector.test.ts` |
| M7 Spline | `1-kernel/core/geometry/Spline.ts` | `kernel/GeometryTime.test.ts` |
| M8 Lighting | `1-kernel/core/lighting/Lighting.ts` | `kernel/PhysicsLighting.test.ts` |
| M9 Collision/joints | `1-kernel/core/physics/CollisionMatrix.ts` (`LayerCollisionMatrix`) | `kernel/PhysicsLighting.test.ts` |
| M10 Sequencer | `1-kernel/core/sequencer/Sequencer.ts` | `kernel/GeometryTime.test.ts` |
| M11 Node graph | `1-kernel/core/nodegraph/NodeGraph.ts` | `kernel/NodeGraph.test.ts` |
| M12 PIE | `1-kernel/core/editor/PlayInEditorKernel.ts` | `kernel/PlayInEditorKernel.test.ts` |
| M13 Profiler | `1-kernel/core/profiler/FrameProfiler.ts` | `kernel/FrameProfiler.test.ts` |
| M14 Cooking | `1-kernel/core/build/Cooking.ts` | `kernel/Cooking.test.ts` |
| M15 Material graph | `1-kernel/core/material/MaterialGraph.ts` (STD140 packing) | `kernel/MaterialGraph.test.ts` |
| M16 Particles | `1-kernel/core/particles/ParticleGraph.ts` | `kernel/ParticleGraph.test.ts` |
| M17 Audio | `1-kernel/core/audio/AudioGraph.ts` | `kernel/AudioUi.test.ts` |
| M18 Navmesh + BT | `1-kernel/core/nav/NavMesh.ts` (`findPath`, `tickNode`) | `kernel/NavMesh.test.ts` |
| M19 Terrain | `1-kernel/core/terrain/Terrain.ts` (`Heightmap`, `Splatmap`) | `kernel/Terrain.test.ts` |
| M20 World partition | `1-kernel/core/partition/WorldPartition.ts` | `kernel/WorldPartition.test.ts` |
| M21 UI canvas | `1-kernel/core/ui/UiCanvas.ts` | `kernel/AudioUi.test.ts` |
| M22 Localization | `1-kernel/core/localization/Localization.ts` | `kernel/Localization.test.ts` |
| M23 Replication | `1-kernel/core/replication/Replication.ts` | `kernel/Replication.test.ts` |
| M24 Plugins + shell | `1-kernel/core/plugin/EditorPluginRegistry.ts`, `1-kernel/core/shell/{DockLayout,EditorShell}.ts` | `kernel/EditorPluginRegistry.test.ts`, `kernel/EditorShell.test.ts` |
| Curious Agent | `1-kernel/core/agent/CuriousAgent.ts` | `kernel/CuriousAgent.test.ts` |

All public exports are in `1-kernel/core/public-api.ts`.

Earlier in the same marathon (also done): per-entity **Scripts** section in
`InspectorPanel`, `editorScript` params → inspector controls, real
`trigger.exit` in `BlockoutTriggerRuntimeSystem`, `GameRulesSystem`, infinite
grid, placement band fix.

---

## 3. Hand-test (in-game console: press `0`)

- `agent_selftest` → `Curious Agent: no findings across the probe chain`
- `editor_kernel_selftest` → `{ afterExec 7, afterUndo 3, afterRedo 7, undoDepth 2, memoryBytes 16 }`
- `editor_contracts_selftest` → `{ afterExec 7, afterUndo 3, afterRedo 7, history [add 3, add 4] }`
- `grid_infinite_toggle` → `ON` / `OFF`

To see the agent catch a real bug: temporarily break a module (e.g. align
`packUniforms` to 8) → `agent_selftest` prints `[error] uniforms: …`; revert.

---

## 4. Design decisions / traps avoided

- **`EntityId` kept as the engine's `string`** — did NOT introduce a branded
  `number` (would cascade through the ECS registry). Contracts align to it.
- **Pure, layer-correct logic** — kernels are headless (no three.js/DOM), so 253
  tests run in ms with no mock-hell. 1-kernel for logic; 4-runtime only for
  viewport/outliner tools.
- **No duplicate single-source types** — renamed to `LayerCollisionMatrix`,
  `BehaviorNode`/`BehaviorStatus` (engine already had `CollisionMatrix`, `BTNode`).
  Two tsc duplicate-identifier clashes caught and resolved by renaming.
- **Boot path untouched** — experimental/editor hooks are dev-console only
  (`grid_infinite_toggle`, `agent_selftest`, …); no production bundle bloat.
- **Curious Agent probe correction** — its first run flagged a spline "defect"
  that was a wrong invariant in the probe (Catmull-Rom overshoots the control
  hull); fixed the probe, not the module. The harness is proven to fail via an
  injected-defect test.

---

## 5. Deferred / next (needs a clean tree or the lead)

- ~~**Commit & tag** the marathon (`milestone-m24-complete`)~~ — DONE (2026-11-27):
  the tree cleared to just the two marathon files (`registerDeveloperConsoleCommands.ts`,
  `editor/index.ts`); a concurrent agent's commit `da962530` swept them in, and the
  tag `milestone-m24-complete` now points at `da962530` (contains the full M1–M24
  build-out from `82647f73` plus the M24 shell/epoch wiring). Do NOT `git add -A` —
  the tree is shared with other agents.
- ~~**UI shell DOM mount**~~ — DONE (2026-11-27):
  `client/src/4-runtime/editor/shell/EditorShellMount.ts` binds the headless
  `EditorShell`/`DockLayout` view-model to a live DOM layer (dock panels, tabs,
  toolbar, schema inspector), subscribes to the runtime `EditorSelectionStore`,
  and exposes `getViewportBody()` as the `InfiniteGrid` attachment point. Wired
  to the dev console as `editor_shell_toggle`. Guard:
  `test/client/editor/EditorShellMount.test.ts` (5 tests).
- ~~**Epoch I on `aurelia_frontier`**~~ — DONE (2026-11-27): the Curious Agent
  multi-seed runner is wired to the dev console as `agent_epoch [n]` (deterministic
  per seed, default 8, capped 256), and the live-hub run was executed via
  `experiments/curious-agent/ignite.mjs` against the dev server on :3100. Result:
  2 Testaments written across 2 generations, **0 defects, 0 page errors**, and the
  agent demonstrably drove the body (18 `[JUMP_DEBUG]`/`[MovementIntent]` console
  lines applying jump impulses to `local_freeplay_player`). The harness's
  `probe: player=none` line is a post-run snapshot artifact — the probe reads the
  entity list after the final "Issuing P-cycle reload intent" log, by which point
  the body is mid-teardown; the jump logs during the run are the real evidence the
  agent had and drove a body. Report: `.artifacts/curious-agent-ignite.json`.