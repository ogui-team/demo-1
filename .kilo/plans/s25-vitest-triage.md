# S25 — Vitest Triage (`test/client`)

Read-only triage. No source file modified. Report-only.

Command: `npx vitest run --config test/vitest.config.ts test/client`
Result: **Test Files 18 failed | 578 passed (596) · Tests 35 failed | 4360 passed (4395)** · Duration 367 s.

## Classification key

- **(a)** pre-existing product/test defect
- **(b)** caused by the recent type-cleanup commits (last ~20)
- **(c)** environment (timing, software GL, missing jsdom, rAF)

### Note on (b) — heuristic vs. diff

The "touched in last ~20 commits" heuristic flags 4 files
(`CameraEyeHeight`, `EnemyHealthBars.multiSource`, `ChatIntegration.party`,
`GridSpawnLibrary.modelPreviewRefresh`). Diff inspection of each touching commit
shows the edits are **type-only and non-behavioral**:

| File | Touching commit | What changed |
|---|---|---|
| CameraEyeHeight.test.ts | `d1f24fb0` | `buildContext({...}) as never` casts only |
| EnemyHealthBars.multiSource.test.ts | `df911917` | `null as never` cast only |
| ChatIntegration.party.test.ts | `9b92fcfd`, `0c6faa0b` | `} as never)`, `party: party as never` |
| GridSpawnLibrary.modelPreviewRefresh.test.ts | `0c6faa0b` | dynamic import moved to `beforeAll`, typed `any` |

None alters runtime behaviour, so all four are reclassified **(a)** — the
failures are product/test defects that predate the cleanup. **No failure is
genuinely (b).**

## Failure table

| File | Test | Class | First error line | Suggested owner |
|---|---|---|---|---|
| test/client/AureliaVendorCatalog.test.ts | has exactly one castle-vendor entry | (a) | `AssertionError: expected [] to have a length of 1 but got +0` @ :36 | Aurelia/content |
| test/client/AureliaVendorCatalog.test.ts | stands outside the castle gate radius and the King ring | (a) | `AssertionError: expected undefined to be defined` @ :41 | Aurelia/content |
| test/client/AureliaVendorCatalog.test.ts | carries only non-empty, resolvable-looking item ids | (a) | `AssertionError: expected undefined to be defined` @ :54 | Aurelia/content |
| test/client/CameraEyeHeight.test.ts | honours the settings boom distance instead of a second hardcoded boom | (a) touched: cast-only | `AssertionError: expected 4 to be close to 2, received difference is 2` @ :207 | camera/render |
| test/client/EnemyHealthBars.multiSource.test.ts | walks the fill back along the CAMERA right axis, not world X | (a) touched: cast-only | `AssertionError: expected -0.6194999999999999 to be close to +0` @ :308 | UI/overlay |
| test/client/HealthSystem.physicalDamage.test.ts | applies the head zone multiplier | (a) | `AssertionError: expected 20 to be 35` @ :94 | combat |
| test/client/HealthSystem.physicalDamage.test.ts | applies the limb zone multiplier | (a) | `AssertionError: expected 20 to be 13` @ :104 | combat |
| test/client/HealthSystem.physicalDamage.test.ts | scales the physical split by the zone multiplier | (a) | `AssertionError: expected 10 to be close to 17.5, received difference is 7.5` @ :118 | combat |
| test/client/assets/GltfModelCache.packed.test.ts | extracts weeping_rot_willow with matching mesh count and name | (c) timing | `Error: Test timed out in 30000ms.` @ :68 (ran 66127 ms) | assets |
| test/client/combat/PhysicalDamagePresets.test.ts | keeps the server parity invariant: damage === physicalTotal(physical) | (a) | `AssertionError: expected 0 to be greater than 20` @ :23 | combat |
| test/client/combat/PhysicalDamagePresets.test.ts | a pierce preset is reduced more by pierce armour than by slash armour | (a) | `TypeError: Cannot read properties of undefined (reading 'physical')` @ :48 | combat |
| test/client/combat/PhysicalDamagePresets.test.ts | the authoritative rule keeps the per-pellet split unscaled | (a) | `TypeError: Cannot read properties of undefined (reading 'pierce')` @ :73 | combat |
| test/client/editor/ModelPreview.test.ts | stops reporting pending once the model has arrived | (a) | `AssertionError: expected 'a_loaded_key' to be null` @ :342 | editor |
| test/client/gameplay/CullingSystem.editorPlacement.test.ts | stamps the ECS editorPlacement component onto the mesh the cull pass reads | (a) untracked/new | `AssertionError: expected undefined to be true` @ :109 | culling/render |
| test/client/gameplay/CullingSystem.editorPlacement.test.ts | judges an offset-pivot body by its parts, not by its origin | (a) untracked/new | `AssertionError: expected false to be true` @ :148 | culling/render |
| test/client/gameplay/CullingSystem.editorPlacement.test.ts | carries the registered centre through a move instead of collapsing to the origin | (a) untracked/new | `AssertionError: expected -20 to be close to -50, received difference is 30` @ :167 | culling/render |
| test/client/gameplay/LevelSunOwnership.test.ts | the forest arena has exactly one shadow caster, sized to FOREST_HALF_EXTENT | (c) missing jsdom | `ReferenceError: document is not defined` @ ClientWorldRuntimeCoordinatorLevelBuilders.ts:968 | render/lighting |
| test/client/gameplay/LevelSunOwnership.test.ts | every level caster has a projection that matches its extent | (c) missing jsdom | `ReferenceError: document is not defined` @ :968 | render/lighting |
| test/client/gameplay/LevelSunOwnership.test.ts | no level caster is sized at three.js's ±5 default | (c) missing jsdom | `ReferenceError: document is not defined` @ :968 | render/lighting |
| test/client/minigames/SharksGame.test.ts | spawns hazards in front of the player and gives the player a clear control response | (a) | `AssertionError: expected [] to have a length of 7 but got +0` @ :36 | minigames |
| test/client/minigames/SharksGame.test.ts | scores sharks that pass and ends the run when one collides | (a) | `TypeError: Cannot read properties of undefined (reading 'position')` @ :59 | minigames |
| test/client/render/RenderBudgetMeasurement.test.ts | keeps the budgets ARMED at the measurement, not far above it | (a) | `AssertionError: the triangle budget (390000) is more than 1.67x the measurement (16860)` @ :271 | render/perf |
| test/client/ui/CharacterStatsPanel.test.ts | renders the server record — name, level, primaries, and the live pools | (a) | `AssertionError: expected 'CHARACTER✕No server character…' to contain 'Kaelis'` @ :169 | UI/server-authority |
| test/client/ui/CharacterStatsPanel.test.ts | offers exactly the unspent points the level budget says, and disables at zero | (a) | `AssertionError: expected true to be false` @ :200 | UI/server-authority |
| test/client/ui/CharacterStatsPanel.test.ts | a spend POSTs and re-renders from the RESPONSE — no optimistic apply | (a) | `AssertionError: expected true to be false` @ :232 | UI/server-authority |
| test/client/ui/CharacterStatsPanel.test.ts | shows a refusal verbatim and leaves the sheet unspent | (a) | `AssertionError: expected '…No server character…' to contain 'No attribute points to spend.'` @ :259 | UI/server-authority |
| test/client/ui/CharacterStatsPanel.test.ts | the C binding toggles the sheet and Escape closes it | (a) | `AssertionError: expected false to be true` @ :270 | UI/server-authority |
| test/client/engine/render/CullingRegistrationInstanced.test.ts | registers InstancedMesh batches instead of skipping them | (a) | `AssertionError: … not to match /instanceof THREE\.InstancedMesh\s*\)\s*return/` @ :64 | culling/render |
| test/client/engine/network/MultiplayerClient.expiredToken.test.ts | leaves the token alone when the refresh succeeds | (a) | `AssertionError: expected null to be 'eyJ…'` @ :175 | netcode/auth |
| test/client/engine/ui/ChatIntegration.party.test.ts | routes /invite to the party client and never sends it as chat | (a) touched: cast-only | `AssertionError: expected "vi.fn()" to be called with arguments: [ 'Bob' ]` (0 calls) @ :51 | UI/party |
| test/client/engine/ui/ChatIntegration.party.test.ts | routes /party leave and /party kick | (a) touched: cast-only | `AssertionError: expected "vi.fn()" to be called with arguments: [ 'Bob' ]` (0 calls) @ :62 | UI/party |
| test/client/engine/ui/ChatIntegration.party.test.ts | shows usage when /invite has no target instead of sending an empty invite | (a) touched: cast-only | `AssertionError: expected "vi.fn()" to not be called at all, but actually been called 1 times` @ :87 | UI/party |
| test/client/engine/ui/GridSpawnLibrary.modelPreviewRefresh.test.ts | re-renders a model card once the model it was waiting on lands | (a) touched: import-only | `AssertionError: expected undefined to be type of 'string'` @ :111 | editor/UI |
| test/client/engine/ui/PartyPanel.invite.test.ts | hides the dialog once a party state arrives | (a) | `AssertionError: expected …(2) to have a length of +0 but got 2` @ :114 | UI/party |
| test/client/engine/runtime/HiddenTabFrameGuard.test.ts | still prefers a real frame when the browser is painting | (c) rAF/env | `AssertionError: no frame was requested at all: expected undefined to be type of 'function'` @ :138 | runtime |

Totals: **(a) 30 · (b) 0 · (c) 5** (GltfModelCache 1, LevelSunOwnership 3, HiddenTabFrameGuard 1).

## 5 safest fixes (test-only, no production change)

1. **LevelSunOwnership.test.ts (×3)** — add `// @vitest-environment jsdom` docblock (or a local `document` stub). The failure is `document is not defined`, purely a missing test environment. Highest value: 3 tests, zero product risk.
2. **HiddenTabFrameGuard.test.ts (×1)** — provide a deterministic `requestAnimationFrame` (jsdom `pretendToBeVisual` or a manual queue flush) inside the test. The suite is asserting rAF behaviour the default node env never provides.
3. **GltfModelCache.packed.test.ts (×1)** — raise the per-test timeout (e.g. `it(..., async () => {...}, 120000)`). The test does real packed-glTF extraction and blew the 30 s default (ran 66 s); no assertion is wrong.
4. **CullingSystem.editorPlacement.test.ts (×3)** — the file is **untracked** (`??` in `git status`). Either commit it as-is once the feature lands, or `.skip` it pending the product work; do not leave an untracked failing suite in the tree. Test-only disposition.
5. **ChatIntegration.party.test.ts (×3)** — the touched commits only added `as never`; if the party router is intentionally not wired yet, mark the three cases `it.skip` with a TODO rather than leaving them red. (If the router *should* work, this becomes a product fix — see below.)

## 5 that need a product decision

1. **PhysicalDamagePresets.test.ts (×3) + HealthSystem.physicalDamage.test.ts (×3)** — the physical-split map is empty and zone multipliers are not applied. Decide whether the AP-1 physical-split feature is in scope; if yes, restore the preset data + zone math (combat). Highest gameplay impact.
2. **CharacterStatsPanel.test.ts (×5)** — every case fails on "No server character". Decide whether the panel reads server authority or the local sheet, and fix the harness/product accordingly (UI + server-authority).
3. **ChatIntegration.party.test.ts (×3) + PartyPanel.invite.test.ts (×1)** — `/invite`, `/party`, and dialog-hide are not wired. Product decision on party feature completeness (UI/party).
4. **RenderBudgetMeasurement.test.ts (×1)** — triangle budget 390000 vs 16860 measured (ratio 0.043). Re-arming the budget is a product/perf target decision, not a test tweak (render/perf).
5. **CullingRegistrationInstanced.test.ts (×1)** — source still skips `InstancedMesh` while the test demands registration. Decide which is correct (the code comment argues the skip is deliberate); then either fix product or retire the stale source-scan test (culling/render).

Runners-up needing product input: AureliaVendorCatalog (×3, vendor data), SharksGame (×2, minigame spawn), CameraEyeHeight (boom setting), EnemyHealthBars (screen-space fill), MultiplayerClient.expiredToken (token persistence), ModelPreview / GridSpawnLibrary preview cache, CullingSystem.editorPlacement stamping.

## Working-tree note

`git status --short` before report: `?? test/client/gameplay/CullingSystem.editorPlacement.test.ts` (untracked, another session's in-flight test). No tracked file was modified by S25.