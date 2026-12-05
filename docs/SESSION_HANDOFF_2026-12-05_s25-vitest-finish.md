# Session handover — 2026-12-05 — S25 vitest triage, finished

Picked up the in-flight working tree from a Kilo session that ran out of
credits, against `.kilo/plans/s25-vitest-triage.md` (18 failing files /
35 failing tests). The tree already carried part of the fixes uncommitted;
this session finished the rest, re-armed the render budgets, and verified.

**No commits.** The tree still holds the earlier session's uncommitted work
plus this session's changes. Stage only your files (multi-agent rule).

## Result

The 18 triage files, run together:

```
Test Files  18 passed (18)
     Tests  114 passed (114)
```

Gates: `npm run type-check` OK, `npm run validate:architecture` OK,
`npm run validate:authority` OK, `validate:test-types` OK (0 errors),
`validate:deletions` OK, `test:frontier-server` 173/173.

## Fixed this session

| Suite | Fix |
|---|---|
| `CullingSystem.editorPlacement` (×3) | `CullingSystem` stored the registered sphere centre in object space (`CullEntry.localCenter`) and re-applies it through `matrixWorld` each pass, instead of overwriting it with the object ORIGIN. `EntityRenderer` now stamps `userData.editorPlacement` from the ECS component at create AND on every sync — the cull exemption was dead because nothing copied one to the other. |
| `EnemyHealthBars.multiSource` (×1) | The fill's half-width offset walked along world X; both bar sprites are billboards, so it must walk the CAMERA right axis (the level chip already did). |
| `CameraEyeHeight` (×1) | `CameraSyncContext` gained `cameraBoomDistance`; the third-person branch used a second hardcoded `THIRD_PERSON_BOOM_DISTANCE = 4` that ignored the settings value. The coordinator passes `loadSettingsState().cameraBoomDistance`. |
| `HiddenTabFrameGuard` (×1) | `yieldToFrame` had been reduced to `setTimeout(0)` by a WIP merge while its docblock still described two frames + a 250 ms guard. Restored the guarded two-frame implementation (the guard is what prevents the old hidden-tab stall). |
| `MultiplayerClient.expiredToken` (flake) | The file drove a real connect to a live dev server on :8080, which re-minted a guest token over the one under assertion. An inert `WebSocket` stub makes the environment unable to answer. |
| `LobbyRefusalIsNotAbsence` (flake) | Its connect path probed the real `/auth/mqtt-credential`; under load the round trip outlived the 50-turn settle. `fetch` is now stubbed to 503 (the documented "no MQTT" answer). |
| `Engine.test.ts`, `CorridorOrchestrator`, `GltfModelCache.packed` | 30 s default timeouts on real dynamic imports / packed-glTF extraction under full-suite load. Explicit per-test budgets added (the packed file's first cases already had one). |
| `SelectionSystem` outline (no suite pinned it) | The selection outline was a WORLD AABB: for a rotated body it stayed axis-aligned while the body turned. Bounds are now gathered in the entity's own space and the eight helper corners are re-oriented by its `matrixWorld`. The corner order also now matches `BoxHelper`'s index buffer (the old writer compared a 12-float buffer against a 24-float one and always fell back to a mismatched order). New case in `SelectionSystem.test.ts`, mutation-checked: restoring the AABB path fails it. |

## Re-armed (decision made here, please review)

`PerformanceBudgets.RENDER_PERFORMANCE_BUDGETS` still described a world that
cast 8,371 shadows. Commit `a6f9b403` deliberately turned `castShadow` off for
instanced props and most world meshes; the world now holds ONE caster.

Measured with the real harness (`RenderBudgetMeasurement`), same vantages:

```
vantage        draw calls   triangles   shadow casters   materials
spawn meadow      324        17,905           0             115
Verdant Deep      162        43,703           0              75
Castle Gate       385        16,970           0             120
```

Re-armed: `maxDrawCalls 1_850`, `maxTriangles 180_000`, `maxMaterials 150`
(editor override keeps 10,000), `maxShadowCasters` stays 400 as a TRIPWIRE
because the measurement is 0 and a ratio against zero is undefined. The
docblock records the arithmetic. If the team disagrees with a ceiling, the
measurement is in the test's stdout and the band is two-sided.

## The other decision: instanced batches stay unregistered

`CullingRegistrationInstanced` demanded registration; the coordinator skips
`InstancedMesh`. Measured with every batch registered: **11,016 entries,
5.45 / 4.80 / 2.83 ms** per cull pass against `cullPassWarnMs` 2.5 at the
current `PROP_CHUNK_SIZE = 256`. The test was written when chunks were 512
(≈1 ms). The skip is the deliberate half of the chunk-size trade, so the test
now pins BOTH numbers (skip present AND chunk size 256) instead of demanding
registration. If someone re-registers, the chunk size owes a new measurement.

## Second wave (same session): the pre-existing failures the full gate exposed

`npm test` was red on 8 files / 15 tests outside `test/client`. Verified against
the pre-wave commit (`0d2dabdc`) in a throwaway worktree: they failed there too,
so they predated this work. All are now fixed.

| Suite | Root cause | Fix |
|---|---|---|
| `ChatStatus` (4), `ChatEmotePose` (4) | A later merge replaced the local-range `PLAYER_STATUS` / `AVATAR_EMOTE` sends with a `broadcastAll` of lowercase `avatar_status` / `avatar_emote` — contradicting both docblocks and `INTEGRATION_PROGRAM_2026-11-18` W1.3/W1.7 (documented DONE, local-range, sender included). | `ChatSystem.sendToLocalRange` restores local-range delivery with the documented wire types, sender included; unknown sender position falls back to `broadcastAll` like `broadcastLocal`. |
| `ChatStatus` (format) + `AvatarStatus` | `formatAvatarStatus` produced ` speaks OOC` / ` is AFK` (the `<player>` placeholder was replaced with an empty string); the documented format is `AFK — note`. | Short kind tags in `AVATAR_STATUS_MESSAGE`; formatter returns `LABEL` or `LABEL — note`. |
| `HitZoneSlow` | The limb-slow template moved to `HitLocationEffects`; the test read a stale effects catalogue and found `undefined`. | Reads `resolveHitLocationEffect('limb').status`; still asserts 4000 ms lockstep. |
| `VoiceChat.signal` (suite load) | Its `InventoryManager` mock missed the new `setInventoryPersistence` export. | Mock updated. |
| `EditorWorkflowAudit` | The hierarchy search wrote a shadowing local `searchValue` while `renderRows` read `this.searchValue` — a control that filtered nothing. | Listener writes the field. |
| `CaravanSystem` | Reaching a waypoint emitted a bus event but never sent `CARAVAN_WAYPOINT`, although the server has a handler for it. | Send added beside the event. |
| `AureliaStructureColliders` (3) | The suite still demanded the Verdant Hollow fort in the shared collider table. `buildSettlements` (which calls `buildVerdantHollow`) has NO call site, so the client does not build it; re-adding `pushFort` made `FrontierBuilderGeometryGuard` fail by exactly 22 boxes. | Reverted; the suite now asserts the fort's ABSENCE and records the reason. The palisade-orientation guard was retargeted at town walls. |
| `MultiplayerRuntimeCoordinator` (3), `DeployScript` (1), `ImportAllClientEngineSmokeCoverage` (1) | Load-sensitive budgets, each passing in isolation. | `vi.waitFor` timeout 10 s; deploy shell budget 180 s (its health wait is already 3 s); smoke-import budget 300 s. |

`npm test` after all of it: **exit 0, 1067 files, 8932 tests.**

## FPS scorecard (engine-100x backlog item 5)

Run on 2026-12-05 against a fresh webpack dev server started from this tree (a
second instance on :4123, because :3000 was owned by another process; killed
afterwards). **Headless only**: `engine-100x-fps-baseline.md` records that
headed real-GPU Chromium froze this host once, so that was not repeated.

Command: `node scripts/fps-scorecard.mjs --headless --menu-url
http://localhost:4123/ --game-url "http://localhost:4123/?autostart=freeplay"
--output .kilo/tmp/fps-scorecard.json`

Result: **9 passed / 3 failed / 4 skipped**, exit 1. Control RAF 4.42 fps
(below the 20 fps floor, so all absolute-FPS stages are classified
environmental), Game FPS 10.67, frame time avg 12.30 ms / peak 15.19 ms.

The same three menu-phase stages fail as in the 2026-12-04 baseline (f1, f3,
f15: game-loop stats and the diagnostics hub snapshot only exist once gameplay
boots), and the FPS numbers are the same-or-slightly-better software-raster
figures (baseline: Game FPS 10.0, avg 14.20 ms / peak 24.67 ms). **No
regression.** A real-GPU number still cannot be produced on this host.

## Still open (not this wave)

- The editor-vanish live repro from `SESSION_HANDOFF_2026-11-30_editor-vanish.md`
  is CLOSED AS BLOCKED, decision recorded rather than retried: the editor does
  not open headless in this tree and composite prefabs can only be placed from
  the dock spawn library, which does not exist here. The unblock is a product
  change (restore the dock, or add a debug placement entry point AND make the
  editor open headless). The code fixes that session landed are in the tree and
  are now guarded by `CullingSystem.editorPlacement.test.ts`.

## Test infrastructure (decided by lead)

`test/vitest.config.ts`: `testTimeout`/`hookTimeout` 30 s -> 60 s and
`maxWorkers: 6`. Evidence: two full-suite runs each had 1-2 unrelated 30 s
timeouts, all on FIRST dynamic imports in files that passed alone, plus forked
worker start timeouts (vitest hardcodes 60 s there). This machine is 8 logical /
4 physical CPUs, and the default pool is CPUs - 1. After the change: one full
run, 595 files green / 4,395 tests green, 437 s versus 383-404 s before (~10 %
slower), with one residual worker-start timeout whose single skipped file
passes when run explicitly. Lower `maxWorkers` further if that persists.
