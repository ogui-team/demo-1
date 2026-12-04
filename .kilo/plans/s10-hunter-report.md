# S10 — Silent-Failure Hunter Report

Session: S10 (silent-failure hunter)
Goal: hunt the doctrine §3 `duplicate-mapping-ownership` shape — **two builders of
one mapping, each correct against its own code, disagreeing on the wire.**

Result: **one genuine second owner found and pinned with a mutation-checked
regression test.** No production source was edited.

---

## Chosen candidate — "which weapon is the local player holding?"

Two readers of one question, each correct against its own store:

| Reader | Source of truth | file:line |
|---|---|---|
| A. Toolbar slot (authoritative) | `ToolbarSystem.getActiveSlot()` | `client/src/2-systems/gameplay/systems/inventory/ToolbarSystem.ts:590`; consumed by `HUDSystem._updateHeldItemLabel` (`HUDSystem.ts:1471-1482`) and `WeaponPresentationSystem.resolveHeldModelKey` (`WeaponPresentationSystem.ts:2422-2431`) |
| B. Combat cache (derived) | `WeaponSystem.getEquipped()` | `client/src/2-systems/gameplay/systems/combat/WeaponSystem.ts:740`; consumed by `CharacterStatsPanel` via `phase5-ui.ts` `getEquippedWeaponKey` (`phase5-ui.ts:480-491` → `CharacterStatsPanel.ts:534`) |

**Why they can disagree.** The toolbar changes the instant a slot is selected; the
combat cache is a *derived copy* updated only by events — `syncToolbarWeaponSelection`
on fire/reload (`RuntimeAuxiliaryAssembly.ts:1932-1938`) and `removeWeapon` on a
committed drop (`RuntimeAuxiliaryAssembly.bindDropReconciliation:840-854`). The
doctrine's `DroppedWeaponStaysHeld` entry is exactly this: drop the last weapon, the
toolbar clears its active slot, but the cache still returns the dropped pistol — so
the stats panel and the HUD label disagree for the same frame, silently.

This is the same shape as the doctrine's canonical "two stores, one of them stale,
and a resolver that asked the stale one precisely when the answer mattered."

**Test added:** `test/client/gameplay/HeldWeaponMapping.test.ts` (2 tests)
- *equipped* — both readers name the same weapon (compared through the shared
  `resolveCombatWeaponKey` normaliser, because the toolbar carries catalog ids like
  `weapon_pistol` and the cache carries def keys like `pistol`).
- *dropped last weapon* — after the `removeWeapon` reconciliation both readers
  report the same absence (`null`).

**Mutation check performed:** commented out `weapons.removeWeapon(PLAYER, INSTANCE_ID)`
in the drop step (the un-wired combat layer — `removeWeapon` with zero call sites).
Result: `AssertionError: expected 'pistol' to be null` — reader B still returns the
dropped pistol while reader A is `null`. Reverted; suite green again (2 passed).

Note (scope): the test pins the *invariant* (the two readers agree iff the
reconciliation runs). It does **not** prove `bindDropReconciliation` is wired at the
production call site — that is the doctrine's separate "constructed is not wired"
shape, and driving the full `onDropCommitted` flow needs the Engine global.

---

## Candidates ruled out (and why)

1. **Prefab visual source — single owner (already fixed).**
   `resolvePrefabVisualSource` (`systems/assets/PrefabVisualSource.ts`) is called by
   `PrefabSystem.toSpawnDef`, `TitanContentPipelineUtils`, `EditorAuthorityCoordinator`.
   The raw-`assetKey` readers left (`RenderDataPreview.ts:103,196`,
   `InspectorPanel.ts:1845,2239`) answer a *display/label* question, not "which body
   to draw" — different question, not drift. (`RenderDataPreview.ts` is also owned by
   another session.)

2. **Keymap — single owner (already fixed).**
   `KeybindingStore` (`0-foundation/foundation/KeybindingStore.ts`) is the one owner;
   every consumer imports `isActionBindingActive` / `keyCapForAction`. No second table.

3. **itemId → weapon key — single owner.**
   `resolveCombatWeaponKey` (`packages/shared-contracts/src/gameplay/weapons.ts:1354`)
   is the one table; `normalizeSilhouetteKey` (`WeaponViewModelFactory.ts:117`) and
   `AvatarBuilder.resolveRemoteWeaponKey` (`AvatarBuilder.ts:191`) both route through
   it. Fallback differences are intentional (tool pass-through vs null for non-weapons).
   Only latent asymmetry: `AvatarBuilder` lowercases input (`:196`) — irrelevant under
   the lowercase id convention.

4. **Spawn position — one shared constant on the frontier.**
   `registerAureliaSpawnPoints` (`ClientWorldRuntimeCoordinator.ts:1233`),
   `GameLaunchCoordinator` singleplayer (`:1108`) and `resolveMultiplayerDefaultSpawn`
   (`:1146`) all use `getAureliaWalkableSurfaceHeight + AURELIA_SPAWN_CLEARANCE` — one
   formula, one constant. The **arena** path (`ClientWorldRuntimeCoordinatorSpawnHelpers.ts:44`,
   literal `clearance = 1`) is a *separate* duplicate of `GROUND_SPAWN_CLEARANCE = 1.0`
   (`GameLaunchCoordinator.ts:37`), but that constant is **not exported**, so a clean
   two-reader comparison against the real module is not possible without a production
   edit. Noted for a future session; not pinned here.

5. **Ground / terrain height — intentional difference, not drift.**
   `TerrainHeightProvider.getHeightAt` (analytic) vs `PlayerPossessionService` raycast
   are two *mechanisms* for the same Y, documented as world-space; and
   `getAureliaWalkableSurfaceHeightAt` (walkable, includes authored slabs) vs
   `getDeterministicSurfaceHeight` (bare terrain) answer deliberately different
   questions. A test asserting equality would be wrong; a test asserting the
   difference would pin intended behaviour, not catch a bug.

6. **"Is this an enemy?" — multi-owner, different questions.**
   `SimulationActivationSystem.isAiEntity` (components), `PrefabSystem` category
   (`id.includes('enemy')`), server `SnapshotFilter` (`type === 'Prefab_EnemyGrunt'`).
   Each answers a distinct question (activation vs category vs snapshot inclusion);
   a disagreement is more likely intentional than a bug.

7. **Colour/material, entity-root, render-vs-world-space — single owner / governed.**
   `EntityRenderer.applyMaterialSettings`, `resolveEntityRoot`
   (`EntityRootOriginOffset.ts:111`), and the `space` field on cull entries are each
   single-owner already.

---

## Acceptance

- `npx vitest run --config test/vitest.config.ts test/client/gameplay/HeldWeaponMapping.test.ts`
  → **2 passed**.
- Mutation (reconciliation removed) → **1 failed** (`expected 'pistol' to be null`),
  then reverted → green.
- `git status --short`: only new file `test/client/gameplay/HeldWeaponMapping.test.ts`
  added by this session (other `M`/`??` entries pre-existed and are owned by other
  sessions). No production file touched.