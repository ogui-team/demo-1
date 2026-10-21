# Wave 1 — the merge pass

**The lead's running ledger for Milestone M3.** One row per worker branch, in
the order it was merged, with the gates that were run and their results.

This file is the receipt. A merge without a row here did not happen.

---

## 1. The order, and why it is this order

**Team A → `team-a/integration`**

| # | Branch | Merged | Note |
|---|---|---|---|
| 1 | `feature/team-a-a1-fixed-step` | | the SPINE — the fixed-step backbone. Merges first because A2's clip time comes from the simulation clock this introduces, and because every other ticking system lands on top of it. |
| 2 | `feature/team-a-a3-error-boundary` | | owns `client/src/bootloader.ts`, which A8 also needs (the analytics consent UX). A3 first: A8's REQUEST lands on top of A3's `bootloader.ts`, not beside it. |
| 3 | `feature/team-a-a4-localisation` | | owns `MainMenuRenderer.ts` + `HUDSystem.ts`. A4 before A5: A5's `SettingsPanel.ts` strings are a REQUEST onto A4's table. |
| 4 | `feature/team-a-a5-accessibility` | | owns `SettingsPanel.ts`, `OGUITheme.ts`, `FeelLayer.ts`. |
| 5 | `feature/team-a-a6-resource-residency` | | owns `2-systems/gameplay/systems/assets/**` + `EntityRenderer.ts`. |
| 6 | `feature/team-a-a7-adaptive-quality` | | owns `PerformanceBudgets.ts` + `PS1RenderingPipeline.ts`. A7 after A6: both touch the render path and A6's asset budget reports into A7's numbers. |
| 7 | `feature/team-a-a8-observability` | | owns `4-runtime/analytics/**` + `4-runtime/diagnostics/**`. |
| 8 | `feature/team-a-a2-animation` | | **started last, by the lead**: A2 waits for A1's fixed-step backbone. Its branch is rebased onto the merged `team-a/integration` so the animation clock is the merged one, not a parallel copy. |

> **A2's worktree was deleted by mistake** (it was the one task that had not
> started, so nothing was lost — the branch was still at `main`). The git
> worktree and branch have been recreated by hand, which means the Agent
> Manager no longer holds a row for it. **When A2 starts:**
> 1. `git -C .kilo/worktrees/team-a-a2-animation` is clean and disposable —
>    remove it (`git worktree remove .kilo/worktrees/team-a-a2-animation`).
> 2. Fast-forward the branch onto the merged backbone:
>    `git branch -f feature/team-a-a2-animation team-a/integration`
>    (A2's base is the merged fixed-step clock, not `main`).
> 3. Start the session in `worktree` mode with
>    `branchName: feature/team-a-a2-animation` so the Agent Manager creates
>    the worktree and registers the row properly.

**Team B → `team-b/integration`**

| # | Branch | Merged | Note |
|---|---|---|---|
| 1 | `feature/team-b-b1-capacity-config` | | the caps and the `simulation` handshake block. Merges first: B5 reads the tick rate out of it. |
| 2 | `feature/team-b-b2-idle-unload` | | `sessionLifecycle.ts` + `LobbyManager.ts`. |
| 3 | `feature/team-b-b3-instrumentation` | | owns `server/src/index.ts`. B1's `/status` block is applied here as a REQUEST, on top of B3's file. |
| 4 | `feature/team-b-b4-load-harness` | | the measurement half. Its numbers are the input to B1's final cap values, so it merges after B1 — and its numbers are applied into `RoomCapacity.ts`'s docblock in the same pass. |
| 5 | `feature/team-b-b5-lag-simulator` | | reads the tick rate from B1's handshake block. |
| 6 | `feature/team-b-b6-deploy` | | `deploy/**` + `server/scripts/build.ts`. |
| 7 | `feature/team-b-b8-netcode-backlog` | | `client/src/3-network/**` (minus B5's two files) + `playerInputRuntime.ts` + `server/src/snapshot/**`. |

**B7** carries only a marker — its task WAS Milestone M2.1 and the lead
executed it before the wave was fanned out.

---

## 2. The per-merge gates

Every row in the tables above was validated with, in this order:

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npm run validate:doctrine
npx vitest run --config test/vitest.config.ts <touched suites>
```

**A clean type-check alone is not done.** It cannot see a wrong scene graph, a
duplicate mapping, or a test that asserts nothing. The gates' results go in
§3 with the command and the summary line, not as a paraphrase.

### The baseline, on `main` @ `e044afdb`

Measured before the first merge, so a failure after a merge is attributable to
the merge:

| gate | result |
|---|---|
| `npm run validate:architecture` | exit 0 — doctrine: **0 errors, 21 warnings** (`black-hole-classifier-default`=9, `in-place-vector-mutation`=10, `duplicate-mapping-ownership`=2) |

**The 21 warnings are PRE-EXISTING and are not this wave's business.** A merge
that changes the warning count is a merge that introduced a finding; diff the
counts, not the exit code. `validate:doctrine:strict` is NOT the gate for this
wave — strict turns the 21 pre-existing warnings into errors and would block
every merge on work that is not in scope.

---

## 3. The merge ledger

| # | Branch | type-check | architecture | authority | doctrine | touched suites | merged as |
|---|---|---|---|---|---|---|---|
| B-1 | `feature/team-b-b2-idle-unload` | exit 0 (153.3s) | exit 0 (349.2s) | exit 0 (30.9s) | exit 0 (226.1s) | exit 0 (75.8s) | fast-forward → `f56d8001` — `sessionLifecycle.ts` (new), `LobbyManager.ts`, `test/server/SessionIdleUnload.test.ts` (new) |
| B-2 | `feature/team-b-b3-instrumentation` | exit 0 (451s) | exit 0 (664.7s) | exit 0 (53.5s) | exit 0 (131.6s) | exit 0 (17.7s) | merge commit → `545406e6` — `index.ts` (+516, the `/metrics` route), `DiagnosticsHelper.ts` (new), `RuntimeMetricsStore.ts` (+900), 3 new server test suites |
| B-3 | `feature/team-b-b4-load-harness` | exit 0 (100.1s) | exit 0 (322.6s) | exit 0 (65.8s) | exit 0 (220.6s) | exit 0 (152.3s) | merge commit → `55319e59` — 12 files under `scripts/load-harness/` (new), `scripts/stress-test.mjs`, 9 new suites under `test/scripts/` |
| B-4 | `feature/team-b-b2-idle-unload` (follow-up) | exit 0 (200.7s) | exit 0 (343.7s) | exit 0 (9.2s) | exit 0 (142.3s) | exit 0 (4.5s) | merge commit → `c0969c71` — B2's three follow-up commits (the hookup guard) |
| B-5 | `feature/team-b-b1-capacity-config` | exit 0 (27.8s) | exit 0 (172.6s) | exit 0 (46.1s) | exit 0 (217.7s) | **exit 1** (105.9s) | merged, then **BLOCKED** — see below |
| A-1 | `feature/team-a-a1-fixed-step` | exit 0 (31.8s) | exit 0 (122.1s) | exit 0 (1.6s) | exit 0 (87s) | exit 0 (12.1s) | merge commit → the SPINE — `GameLoop.ts`, `TickManager.ts`, `TripleBuffer.ts`, `RapierPhysicsKernel.ts`, `PhysicsSystem.ts`, new `CollisionGroups.ts`, 5 new suites |
| A-2 | `feature/team-a-a3-error-boundary` | exit 0 (22.2s) | exit 0 (84.2s) | exit 0 (1.4s) | exit 0 (123.8s) | exit 0 (57.1s) | merge commit → new `ErrorBoundary.ts`, new `ErrorPanel.ts`, `bootloader.ts` (+401), 3 new suites |
| A-3 | `feature/team-a-a6-resource-residency` | exit 0 (27.2s) | exit 0 (147.6s) | exit 0 (1.8s) | exit 0 (138.7s) | exit 0 (6.9s) | merge commit → the asset subsystem: `AssetCache`, `AssetLoader`, `ResourceManager`, new `AssetFetchBudget`/`AssetLoadReport`/`IndexedDbAssetCache`, `EntityRenderer` (+shared CanvasTexture cache), 7 new suites |
| A-4 | `feature/team-a-a8-observability` | exit 0 (23.6s) | exit 0 (115s) | exit 0 (1.7s) | exit 0 (120s) | exit 0 (22.1s) | merge commit → `4-runtime/analytics/**` (the consent gate), `RuntimeMetricsReporter`, 4 new suites. **NOTE: A8's branch carries a TREE MERGE of A7's branch** (`178c91de`) to reach the render-budget API — a wave-rule deviation, resolved by merging A7's TIP afterwards so the newest of each wins. |
| A-5 | `feature/team-a-a4-localisation` | exit 0 (25.3s) | exit 0 (176.2s) | exit 0 (1.5s) | exit 0 (82s) | exit 0 (21.6s) | merge commit → new `0-foundation/foundation/i18n.ts` (the `StringTable` + `t()`), `HUDSystem.ts`, `MainMenuRenderer.ts`, the i18n literal rule, 2 new suites |
| A-6 | `feature/team-a-a5-accessibility` | exit 0 (20s) | exit 0 (87.8s) | exit 0 (1.6s) | exit 0 (86.5s) | exit 0 (30.9s) | merge commit → `AccessibilityPreferences.ts`, `FeelLayer` reduced-motion gating, `SettingsPanel` (accessibility + the adaptive-resolution row), `NPCConversationUI` captions, 5 new suites. **Also carries a tree merge of A7's branch** (`44cb4401`). |
| A-7 | `feature/team-a-a7-adaptive-quality` (tip) | exit 0 (22.1s) | exit 0 (94.6s) | exit 0 (1.3s) | exit 0 (84.8s) | exit 0 (11.3s) | merge commit → the render budgets + the adaptive-resolution loop, and the DELETION of `QualityTierController.applyAdaptive()` (a fully built mechanism with no call site) with a guard that fails if it comes back |

### B1 — merged, and the merge found a REAL cross-worker conflict

B1's own guard caught it, which is the guard doing its job:

```
test/server/CapacityConfigOneOwner.test.ts:372
× reads every new capacity variable in exactly one server file
  expected [ 'server/src/session/sessionLifecycle.ts' ] to equal [ 'server/src/system/CapacityConfig.ts' ]
  1 failed | 1405 passed
```

**Two modules resolve the same environment knob.** `PERSISTENT_WORLD_IDLE_UNLOAD_MS`
is read by B1's `CapacityConfig.ts:280` (which THROWS on a bad value and
rejects `0`, because its `readInteger` has a minimum of 1) and by B2's
`sessionLifecycle.ts:99,146` (which WARNS and falls back, treats an empty
string as absent, and treats `0` as the documented "disable the policy"
value). The two policies are not merely different — they are incompatible on
a value B2 documents as supported.

The finding went **back to B1**, because `CapacityConfig.ts` and its two test
files are B1's, not the lead's. The lead's recommendation: the idle-unload
timeout is a lifecycle POLICY knob and stays with B2 (which owns the sibling
`PERSISTENT_WORLD_IDLE_SWEEP_MS` already); B1's `CapacityConfig` keeps only
the four capacity ceilings; `RoomCapacity`'s constant goes back to being the
literal default; and B1's guard becomes an explicit **owner map** rather than
a list with a variable dropped from it — a guard with a hole in it protects
nothing. The lead does not rewrite another worker's module to settle a
cross-worker conflict; the worker does, and the lead verifies.

### A6 — merged, then ROLLED BACK on the architecture gate

`feature/team-a-a6-resource-residency` (commit `f8a49c10`) was merged into
`team-a/integration` and **failed `validate:architecture`**:

```
📊 Ratchet layers: 1149 token(s) across 113 file(s).
   Baseline ceiling: 1149 token(s) across 112 file(s).
❌ NEW LEAKAGE IN UNAPPROVED FILES (1):
   [1] client/src/2-systems/gameplay/systems/assets/IndexedDbAssetCache.ts
🚨 DOMAIN LEAKAGE VALIDATION FAILED: 1 violation(s).
```

Verified before acting on it: `IndexedDbAssetCache.ts:37` is
`export const ASSET_CACHE_DB_NAME = 'aurelia-asset-cache';`, and the ratchet
token pattern is `/\b(?:Aurelia|AURELIA|aurelia)[A-Za-z0-9_]*\b/g`. `2-systems`
is a RATCHET layer, so a file with **no baseline entry** that carries the token
is a FAIL, not a warning — the domain vocabulary must not spread into the
engine, and an IndexedDB name is engine infrastructure.

**The file is A6's, so the lead did not patch it.** The finding went back to
A6 with the validator output and the exact line. `team-a/integration` was
reset to `e044afdb` so the integration branch only ever holds **green**
merges; A6's commit is untouched on its own branch and will be re-merged when
it lands green.

Second finding on the same commit, raised at the same time: **A6 shipped no
tests.** The wave's contract is that a defect closes with a test that can
fail, plus the planted-defect proof that it fails before the fix.

### A note on gate cost

Under 14-worker contention a full gate set takes **~14 minutes** (type-check
153s, architecture 349s, authority 31s, doctrine 226s, touched suites 76s).
That is the price of the discipline, paid per merge, and it is why the merge
pass is sequential rather than parallel.
| | | | | | | | |

---

## 4. The REQUEST ledger

Lead-only files are the leads' to edit. A worker that needs one files a
one-line REQUEST; the leads batch them here and apply them during the merge
pass, **on top of the merged branch** — never inside the worker's branch, and
never by a second worker.

The lead-only set for this wave:

- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator*.ts`
- `client/src/4-runtime/runtime/bootstrap/phase5-ui.ts`
- `client/src/4-runtime/runtime/bootstrap/UICompositionCoordinator.ts`
- `client/src/2-systems/assets/PrefabSystem.ts`
- `client/src/2-systems/assets/PrefabVisualSource.ts`
- `packages/shared-contracts/**`
- `AGENTS.md`, `docs/AGENT_DOCTRINE.md`, `scripts/validate-agent-doctrine.mjs`
- `server/src/core/GameSession.ts`
- `client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts`
- `client/src/4-runtime/runtime/foundation/GameLoop.ts` — **assigned to A1** for this wave; A1 may edit it.
- `client/src/4-runtime/runtime/bootstrap/bootstrapInputStack.ts`

| # | From | File | The request | Applied in | Result |
|---|---|---|---|---|---|
| 1 | B1 | `packages/shared-contracts/src/network/snapshot.ts` + `network/index.ts` | declare the `SimulationProfile` wire type | `16a1d533` | applied — the type is exported from the package both sides import |
| 2 | B1 | `server/src/core/GameSession.ts` (LEAD-ONLY) | `getProtocolHandshake()` carries the `simulation` block | `16a1d533` | applied — built through `withSimulationProfile`, the only way an envelope acquires the block |
| 3 | B1 | `server/src/index.ts` | `createRoomProtocol()` carries the `simulation` block | `16a1d533` | applied — same helper, so both handshakes build it the same way |
| 4 | B6 | `packages/shared-contracts/src/gameplay/chat.ts` | `CHAT_HISTORY_FILE` was the absolute path `/data/chat_history.jsonl`, OUTSIDE the data root | `16a1d533` | applied — renamed to `CHAT_HISTORY_FILE_NAME`; the server resolves it through `resolveServerDataPath`, the `NewsFeedStore` shape. A constant named `..._FILE` holding a bare name would be a name that lies. |
| 5 | B6 | `server/src/index.ts` | crash dumps went to `path.resolve(process.cwd(), 'server/data')` — INSIDE the release dir, so a deploy deletes them | `16a1d533` | applied — resolved under the data root, which the backup already covers |
| 6 | B6 | `server/package.json` | `start:prod` passed `--always-compact`, which node rejects | `16a1d533` | applied — **verified, not taken on trust**: `--always-compact` and `--initial-semi-space-size=16` are rejected ("bad option"); `--jitless=false` is rejected ("use `--flag` or `--no-flag`"); `--no-lazy` and `--no-flush-bytecode` are **accepted**, so the report was partly inaccurate and only the broken three were touched. New flag set boots: exit 0. |
| 7 | B4 | `server/src/system/RoomCapacity.ts` | put the measured numbers in the docblock that says "Nothing here is measured yet" | — | **sent to B1** (the file is B1's) with the numbers and the host caveat |
| 8 | B4 | `server/src/index.ts` | publish the tick duration under a name containing "tick" + duration/latency/elapsed/time_ms | — | **already satisfied** by B3's `game_server_tick_duration_ms` — no change needed |
| 9 | A6 | `client/src/2-systems/gameplay/systems/assets/GltfModelCache.ts` | replace the literal `?v=1` with the content-hash cache-bust | — | **sent to A2** (the file is A2's) — the literal never changed, so it never invalidated anything |
| | | | | | |

---

## 5. The rules that survive the merge pass

1. **Never `git stash`.** The stash is shared across every worktree in this
   repository; `git stash pop` in one worktree applies another's stash. It has
   already cost a session's worth of edits. Commit WIP to the branch.
2. **Never merge a branch tree into `main`.** Every recovery this wave was
   additive (a file `main` lacks), a diff applied onto `main`'s newer version,
   or a cherry-pick of one named commit. A tree merge takes `main`'s newer
   work with it.
3. **Never delete an `archive/*` branch or tag** before the manifest is
   published. They are the only copies of some things.
4. **A guard that scans for something has to prove it MATCHED** — in the same
   test. Seven of the wave's 29 failures were guards pointing at a file that
   had MOVED.
5. **A failure that is swallowed is a failure that is invisible.**
6. **A measurement of the machine is not a measurement of the code** — take the
   MINIMUM of several samples.
