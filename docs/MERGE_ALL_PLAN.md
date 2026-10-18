# Merge-All Plan: reunite the sprint worktrees back into `main`

**Goal:** Bring every `sprint/*-2` worktree branch back into `main` without losing any content and without one agent's changes overwriting another's.

**Status as of 2026-10-18**
- `main` is **dirty** (uncommitted changes: ~45k additions / ~35k deletions, ahead 8). This must be preserved before any merge.
- 10 worktree sessions on `sprint/*-2` branches, all **behind** `main` by 19–21 commits, all idle:
  - netphysics-2, world-engine-2, editor-core-2, gameplay-combat-2,
  - interface-ux-2, content-quest-2, gamemode-logic-2, visuals-mesh-2,
  - audio-core-2, engine-platform-2
- Integration branches already exist: `integration/final-merge`, `sprint/merge-all`. Use `integration/final-merge` as the staging target (never merge straight into `main`).

---

## Phase 0 — Safe the dirty tree on `main` (do this first)

1. `git checkout main`
2. `git status --short` — review what is uncommitted.
3. **Commit** the dirty tree (only stage files you intend to keep), e.g.:
   ```
   git add -A
   git commit -m "wip: preserve uncommitted main tree before merge-all"
   ```
   Or `git stash push -m "pre-merge-all wip"` if you are not ready to commit.
4. `git status --short` must be clean after this.

> Never run a merge while `main` has uncommitted changes — Git will abort, or worse, carry dirty files into the merge result.

---

## Phase 1 — Create / reset the integration staging branch

1. `git checkout integration/final-merge` (create from `main` if it does not exist yet).
2. `git reset --hard main` — make the staging branch identical to `main` so merges start from a known point.
3. `git status --short` must be clean.

This branch is the throwaway landing pad. Only `main` gets the final result after verification.

---

## Phase 2 — Merge sprint branches one at a time

Merge in this order (least coupled first; editor/ui last since they touch shared shell files):

```
git checkout integration/final-merge
git merge --no-ff sprint/netphysics-2
git merge --no-ff sprint/engine-platform-2
git merge --no-ff sprint/world-engine-2
git merge --no-ff sprint/gameplay-combat-2
git merge --no-ff sprint/netphysics-2   # already done; skip
git merge --no-ff sprint/gamemode-logic-2
git merge --no-ff sprint/content-quest-2
git merge --no-ff sprint/audio-core-2
git merge --no-ff sprint/visuals-mesh-2
git merge --no-ff sprint/editor-core-2
git merge --no-ff sprint/interface-ux-2
```

For each branch:

1. `git merge --no-ff <branch>`.
2. If **clean**: run the verification gates (Phase 3), then continue to the next branch.
3. If **conflict**: stop. Open each conflicted file, keep both sides' intent (do not blindly take `ours` or `theirs`), mark resolved with `git add <file>`, then `git merge --continue`.

**Preferred order rationale:** `editor-core-2` and `interface-ux-2` touch `EditorMenu`, HUD, and shared UI shell files that other sprints also edit, so they go last to minimize re-conflicting.

---

## Phase 3 — Verification gates (run after every merge)

```
npm --prefix client run type-check        # must exit 0
npm run validate:architecture             # must pass
npx vitest run --config test/vitest.config.ts test/client/engine/editor/ test/client/engine/ui/GridSpawnLibrary.test.ts  # editor + spawn library green
```

If any gate fails, fix before merging the next branch. Do not stack unverified merges.

---

## Phase 4 — Finalize into `main`

Once all sprint branches are merged and green on `integration/final-merge`:

1. `git checkout main`
2. `git merge --no-ff integration/final-merge`
3. Re-run the Phase 3 gates on `main`.
4. `git status --short` clean, then optionally tag:
   ```
   git tag -a v0.3.2-merge-all -m "All sprint branches reunited"
   ```

---

## What NOT to do

- Do **not** delete worktrees or branches until `main` is green and you have confirmed nothing is missing.
- Do **not** use `--ours`/`--theirs` wholesale during conflicts; it silently drops one agent's changes.
- Do **not** merge `sprint/*-2` branches directly into `main` — always stage through `integration/final-merge` first.
- Do **not** rebase public branches; this is a merge-only reunion.

---

## Rollback

If anything goes wrong mid-way on `integration/final-merge`:
```
git checkout integration/final-merge
git reset --hard <last-good-commit>
```
`main` is untouched until Phase 4, so you can always restart the staging branch from `main`.
