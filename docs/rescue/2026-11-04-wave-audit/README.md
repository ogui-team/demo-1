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
