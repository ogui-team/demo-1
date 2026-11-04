# Wave rescue — 2026-11-04

Uncommitted work rescued from `.kilo/worktrees/` before those directories are
deleted. **Nothing here is reviewed or merged.** These are snapshots of what ten
abandoned worktrees still had in their working trees (tracked modifications
**and** untracked files, folded into one patch per worktree).

Every worktree below sits on `3dc90fcc` (the pre-wave base). `integration/all-plans`
has moved on since, so apply with three-way merge:

```
git apply --3way docs/rescue/2026-11-04-wave-audit/<patch>
```

| Patch | Branch | Contents | Triage |
|---|---|---|---|
| `wave3-w11-mp-client-2` | `wave3/W11-mp-client-2` | `MultiplayerClient.ts` + `commands.ts` + `network/index.ts`, +138 | Only sender work that exists for the wave's new commands |
| `wave3-w11-mp-client-3` | `wave3/W11-mp-client-3` | `MultiplayerClient.ts`, +61 | Strict subset/older variant of `-2`; check the diff before choosing |
| `wave3-w12-coordinator-3` | `wave3/W12-coordinator-3` | `ClientWorldRuntimeCoordinator.ts` + `…SpawnHelpers.ts`, +159 | The only coordinator wiring produced. **Lead-only file** — review, do not blind-apply |
| `wave3-w13-world-map-ui-2` | `wave3/W13-world-map-ui-2` | overlay +145, plus an **untracked second `AureliaMapRenderer.ts` under `ui/`** | ⚠️ The renderer already lives in `runtime/coordinators/`. Applying this adds a SECOND owner of one mapping — salvage what is missing, do not take the file |
| `wave3-w13-world-map-ui-3` | `wave3/W13-world-map-ui-3` | overlay +70, `coordinators/AureliaMapRenderer.ts` +78 | Real additions on the correct owner |
| `wave3-w15-cleanup-catalog-3` | `wave3/W15-cleanup-catalog-3` | untracked `packages/shared-contracts/src/gameplay/itemCatalog.ts` (1,283 lines) | The catalog the W15 branch extracts. Compare against `wave3/W15-cleanup-catalog` (`5919b9bd`) before using either |
| `wave4-w16-server-tests-2` | `wave4/W16-server-tests-2` | 5 `*.scaffold.test.ts` for d2 / pokeemerald / regions / flight / bank-trading-gathering | Scaffolds — they name features the server does not implement yet, so they fail by design |
| `wave4-w18-cleanup-tests-3` | `wave4/W18-cleanup-tests-3` | `test/shared/frontier-items.test.ts`, +9 | Small; check whether the assertion belongs to the W15 catalog contract |
| `wave4-w19-editor-tests-2` | `wave4/W19-editor-tests-2` | `ModelPreview`, `PlayEditCycleRootPListener`, `SpawnLibraryCatalogConsistency` | `ModelPreview.test.ts` exists **nowhere else**. The other two were superseded by `5a88731c` |
| `wave4-w19-editor-tests-3` | `wave4/W19-editor-tests-3` | the same three, different content | Divergent variant of `-2`, not a superset. Compare per file |

## Why this file exists

`AGENTS.md` §9: a worktree older than one wave is a bug, and `git stash` is
shared across worktrees so WIP must be committed instead. These ten worktrees
were stale for the whole wave, held the only copy of the work above, and were
one `rm -rf` from being lost. The patches are the insurance; the branches stay
until each is triaged and merged or dropped.

`MANIFEST.json` holds the machine-readable source (worktree, branch, head, patch).

## Cleanup pass (2026-11-04, later the same day)

The wave left **51 registered worktrees** under `.kilo/worktrees/`. Before
removing anything, every patch above was regenerated from its worktree and
byte-compared with the stored copy: **all ten are identical**, so the patches
describe the live trees exactly.

- **41 removed** — clean, and their branches were ancestors of
  `integration/all-plans` (`git merge-base --is-ancestor` for each).
- **41 branches deleted** with `git branch -d`, which git itself refuses for
  anything unmerged. Nothing was forced.
- **10 kept** — the dirty trees in the table above, still holding the only
  working copy beside the patches. Their branches are `wave3/W11-mp-client-2`,
  `wave3/W11-mp-client-3`, `wave3/W12-coordinator-3`, the two W13 map-UIs, the
  two W15 catalogues, `wave4/W16-server-tests-2`, `wave4/W18-cleanup-tests-3`
  and both W19 editor-test trees. Remove a worktree + branch once its patch is
  merged or rejected.
- Four directories resisted `git worktree remove` (it deleted the admin entry
  and the `.git` link but left the files). They were verified clean first and
  then deleted as orphan copies; `git worktree prune` followed.

To apply and retire one, from this repository:

```
git apply --3way docs/rescue/2026-11-04-wave-audit/<patch>
git worktree remove .kilo/worktrees/<dir> && git branch -d <branch>
```

## Triage outcomes (2026-11-04, after the merges)

Five of the ten are **decided and retired** — worktree force-removed, branch
deleted. Their only remaining copy is the patch above, so nothing was lost by
removing the trees (each patch had already been proved byte-identical to its
tree in the cleanup pass above).

| Patch | Outcome |
|---|---|
| `wave4-w19-editor-tests-3` | **Partly adopted** as `2925aea9`: `test/client/editor/ModelPreview.test.ts` (25 cases over `RenderDataPreview`, which had none). Its sibling files were rejected — see the next row. |
| `wave4-w19-editor-tests-2` | Rejected. Its `ModelPreview` is the shorter variant and imports `registerBuiltinModelAssets` from `AssetRegistry`, where that function does not exist (it is in `@engine/assets/models`), so the file could not even resolve. |
| both W19 patches, other two files | Rejected as duplicate owners. `PlayEditCycleRootPListener.test.ts` and `SpawnLibraryCatalogConsistency.test.ts` already exist from `5a88731c` and cover the same defects **through the real wiring** (`rebindSceneMeshes` reached from the mode listeners; both catalog builders exercised). Both W19 variants rewrote them from scratch and lost that coverage. Two writers of one test file is the multi-agent duplicate-mapping bug, and the existing files were the ones that pass. |
| `wave4-w18-cleanup-tests-3` | **Folded in** as `7590783f`: the authored rune `maxStack` values were never compared to the catalog, only the materials. |
| `wave3-w15-cleanup-catalog-3` | Rejected as a duplicate owner. It creates `gameplay/itemCatalog.ts` (1,283 lines); `658c05f0` merged the one catalog at `gameplay/item-catalog.ts` (1,319 lines) from the actual W15 branch. Two files answering "where is the catalog" is the exact shape W15 existed to remove. |
| `wave4-w16-server-tests-2` | Rejected — scaffolds that fail by design against handlers the server does not have. Keeping them would mean five red suites that assert an absence nothing is scheduled to fill. |

Still open, with the worktrees deliberately kept:

- `wave3-w11-mp-client-2` / `-3` — the only client sender for the wave's new
  commands. Apply only together with a server handler; on its own it is a
  message nothing reads.
- `wave3-w12-coordinator-3` — the only coordinator wiring produced, and it
  touches `ClientWorldRuntimeCoordinator.ts`, a **lead-only** file that another
  session currently has uncommitted edits in.
- `wave3-w13-world-map-ui-3` — real additions on the correct owner
  (`coordinators/AureliaMapRenderer.ts`). It **does not apply cleanly any more**:
  it was authored against the type `AureliaMapView`, which the ratchet fix
  renamed to `MapProjectionView` (a domain-neutral name, `d3e8cb50`), so the
  patch needs that rename carried through before it can be replayed.
- `wave3-w13-world-map-ui-2` — must not be applied as-is: it adds a second
  `ui/AureliaMapRenderer.ts` beside the real one under `runtime/coordinators/`.

