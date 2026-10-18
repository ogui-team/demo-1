# Multi-Agent Worktree Workflow — Solo Dev Playbook

Operational playbook for running many parallel agents on this repo without the
b1–b10 pain. Companion to `AGENTS.md` §7/§9 and `docs/AGENT_DOCTRINE.md` §10.

## 1. Team Structure (20 agents)

Two teams of 10, each with a split of **8 workers + 2 leads**:

| Role | Count/team | Responsibility |
|---|---|---|
| **Worker** | 8 | Owns 1 subsystem/task. Writes code + tests in its own worktree. |
| **Lead / QC** | 2 | No feature code. Reviews worker diffs, runs the validation gate, merges worker branches into the team integration branch, resolves conflicts, writes the team handover note. |

Leads are the only ones who touch the shared coordinator files
(`ClientWorldRuntimeCoordinator*`, `phase5-ui.ts`, `PrefabSystem`, etc.) and the
only ones who merge. Workers never merge and never edit a file owned by another
worker's task.

**Why 2 leads per team:** one lead can be merging/reviewing while the other
keeps workers unblocked (answers questions, rebases stale branches). With 1 lead,
the team stalls the moment a merge conflict appears.

**Cross-team:** the two team leads sync once per "wave" (see §4). There is no
shared worktree across teams — ever.

## 2. Branch & Worktree Lifecycle

```
main  ──►  team-A/integration  ──►  feature/A-<task>  (worktree)
       └──►  team-B/integration  ──►  feature/B-<task>  (worktree)
```

- `main` is the only long-lived branch. It only moves via a lead merging a
  team integration branch.
- Each team has its own short-lived integration branch (`team-A/integration`,
  `team-B/integration`) that lives for one wave (days, not weeks).
- Workers branch `feature/<team>-<slug>` off the team integration branch and get
  their own worktree under `.kilo/worktrees/`.
- **Create:** `git worktree add .kilo/worktrees/<slug> -b feature/<team>-<slug> team-X/integration`
- **Delete (same day as merge):** `git worktree remove <path> && git branch -d feature/<team>-<slug>`
- **Prune weekly:** `git worktree prune` + `git branch --merged main` cleanup.

Rule: a worktree that exists longer than one wave is a bug. If a task cannot
finish in a wave, the lead commits WIP to the branch and the worktree is
recreated next wave.

## 3. The Stash Rule (the #1 cause of lost work)

**Stash is shared across all worktrees** (it lives in the common `.git`). A
`git stash pop` in worktree B can apply worktree A's stash. This cost us a
whole session's worth of edits.

- **Never `git stash` in a multi-agent session.** Commit WIP instead:
  `git commit -am "wip: <task> partial"` on the feature branch.
- If you must stash, name it and scope it: `git stash push -m "A-foo: bar" -- <paths>`,
  and only `git stash pop` from the *same* worktree that created it, after
  verifying `git stash list` shows the right entry.
- Before any `git pull`/`merge`/`rebase`, check `git status` and `git stash list`
  in *every* worktree, not just the current one.

## 4. Wave Cadence (how to double to 20 agents without chaos)

A **wave** = one coherent slice of work (e.g. "Aurelia frontier combat pass").
One wave lasts 1–3 days.

1. **Plan (lead, 30 min):** write a one-page task list with **file ownership**.
   Every shared coordinator file is assigned to exactly one worker or to the
   lead. Two workers editing the same file in parallel = merge conflict = lost
   time.
2. **Fan out (8 workers):** each creates its worktree, works, commits, opens a
   PR-style branch. Workers run `npm run type-check` locally before handing off.
3. **QC (2 leads):** review diffs, run `npm run validate:architecture` +
   `npm run validate:doctrine`, merge worker branches into team integration one
   at a time, resolving conflicts. Write a short team handover note.
4. **Cross-team sync (leads, 15 min):** the two team leads merge both
   integration branches into a single `integration/wave-N`, run the full suite,
   then fast-forward `main`.
5. **Teardown:** delete all worktrees/branches, prune, post a board note with
   the wave summary.

Never run two waves in parallel on the same `main`. Wave N+1 starts only after
wave N is on `main`.

## 5. File-Ownership Rules

Shared files (touch only by leads, or by the single worker assigned):

- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator*.ts`
- `client/src/4-runtime/runtime/bootstrap/phase5-ui.ts` / `UICompositionCoordinator.ts`
- `client/src/2-systems/assets/PrefabSystem.ts`, `PrefabVisualSource.ts`
- `packages/shared-contracts/src/**` (any change here affects both teams → lead only)
- `AGENTS.md`, `docs/AGENT_DOCTRINE.md`, `scripts/validate-agent-doctrine.mjs`

If a worker needs a change in a shared file, it files a one-line request to its
lead; the lead batches these and applies them in the merge pass. This is the
single biggest lesson from b1–b10.

## 6. Validation Gate (per merge, no exceptions)

Before a branch lands on `main`:

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npx vitest run --config test/vitest.config.ts <touched tests>
```

A clean type-check is not proof — see AGENTS.md §6. The doctrine gate
(`validate:doctrine`) catches the silent-regression shapes; keep it green.

## 7. Recovery Cheat-Sheet

| Oops | Fix |
|---|---|
| Worktree dir deleted but git still lists it | `git worktree prune` |
| Branch "not fully merged" but you know it is | `git branch -D <name>` (only after confirming merge) |
| Stash applied to wrong worktree | `git checkout -- .` in the polluted worktree, then re-apply the stash in the right one (verify with `git stash show`) |
| Lost uncommitted edits | Check `git stash list` (all worktrees share it), `git reflog`, editor local history. Commit WIP next time. |
| Worktree shows 1000+ deleted files | You ran a command from the wrong cwd or removed a worktree that contained the files. `git restore .` in `main`'s worktree restores tracked files (loses uncommitted edits — hence §3). |

## 8. Agent Manager Hygiene

- Stop sessions the moment their work is merged; don't leave 10 idle sessions.
- Agent Manager's persisted state (`.kilo/agent-manager.json`) is not the API —
  use the `agent_manager` tool, never hand-edit it.
- When in doubt about whether a branch landed, verify with
  `git merge-base --is-ancestor <branch> main` before deleting anything.

## 9. Multi-Session Per Worktree ("one branch, many sessions")

Agent Manager supports multiple sessions in a single worktree via `mode: "local"`
with a `worktreeID`. So one feature branch can host several sessions at once —
e.g. one implementing, one testing, one reviewing. This is the "super cool dev
team" setup: several agents per branch, all sharing one codebase, no merge
conflicts between them because they are the same worktree.

Cost: a worktree is one checkout; sessions in it share the working tree, so
coordinate edits (one writer at a time per file) or use separate files.

## 10. All-Hands Playtest (agents talking to each other)

There is no true broadcast primitive, but you can approximate a "whole team in a
room":

1. **Prompt everyone in parallel.** Issue `agent_manager` action=prompt once per
   session, all in a single batched message, with the same playtest instruction.
   For 20 agents that is 20 calls — doable in one turn.
2. **Shared memory via the board.** Agents coordinate through `board_post` /
   `board_read` (INFO/RESULT/ASK). That is the "agents talking to each other"
   channel; sessions are otherwise isolated.
3. **Synthesize.** The 2 lead sessions per team read the board and write one
   playtest report into `docs/`.

Use cases: "everyone playtest the new frontier combat and report what feels
wrong", "all agents check whether the spawn fix actually holds on elevated
terrain", etc. The board posts become the playtest log.

### Caveats

- Prompting does not wait for completion; agents run concurrently. Give them a
  clear "post your findings to the board when done" instruction.
- A session that is busy or retrying queues the prompt; it is not rejected.
- Keep playtest instructions short and specific; vague prompts produce vague
  board posts.

## 11. Personalized to This Engine & This Dev

Distilled from `.kilo/plans/*`, the `HANDOVER_*.md` files, and the b1–b10
history. This is how *you* actually work — the playbook above is the generic
version; this section is yours.

### Your rhythm

- **Playtest-driven.** Tasks come from a playtest review document
  (`docs/*PLAYTEST*`, `EDITOR_HEALTH_SCORECARD.md`), not from a backlog. A wave
  starts when a playtest reveals a batch of issues; it ends when the playtest
  passes. Frame every wave as "fix playtest review M1..M8", not "implement
  feature X".
- **Milestone-gated, not sprint-gated.** M1 (P0 crashes) must pass its
  integration gate before M2 starts. Never start M2 while M1 is red. This is
  why the 10 branches are per-domain but the milestones are sequential across
  all of them.
- **Free-credit aware.** You run on free credits. Do not spin all 10 agents at
  once; parallelize only within a milestone on disjoint files, otherwise
  sequential. The 2-lead structure exists partly to keep credit burn low (leads
  review, they don't generate).
- **Integration gate is sacred.** `npm run type-check && npm run validate:architecture
  && npm run validate:doctrine` + relevant vitest. A branch cannot start N+1
  until N's gate is green. The doctrine gate is what caught the silent
  regressions in §3; keep it green, don't `// doctrine-allow` without a reason.
- **Plans live in `.kilo/plans/`** with a status line (`Proposed` → `Finalized`
  → `COMPLETE`) and a `<system-reminder>` save note. Open with `open_plan`,
  exit with `plan_exit`. Handovers live as `HANDOVER_*.md` at repo root.
- **German/English mix is fine.** Code, commits, docs in English; UI strings and
  playtest notes often German. Don't "fix" the language.

### Your style of delegation

- **You are the tech lead, not a coder during a wave.** You write the plan, fan
  out, review, merge. The moment you start editing feature code mid-wave, the
  plan drifts. If a fix is < 5 lines, do it in the lead's merge pass, not by
  spawning an agent.
- **Domain-per-branch, 1:1 with playtest domains.** b1=NetPhysics, b2=WorldEngine,
  … b10=EnginePlatform. Never two domains in one branch; never split a domain
  across branches. This is what made the b1–b10 merge possible at all.
- **File ownership is the contract.** Before fanning out, write the ownership
  table. Shared coordinators (`ClientWorldRuntimeCoordinator*`, `phase5-ui.ts`,
  `PrefabSystem`/`PrefabVisualSource`, `packages/shared-contracts/**`) are
  lead-only. Workers file a one-line request; leads batch. This is the single
  biggest lesson from the b1–b10 conflicts.
- **Existing worktrees are sacred.** `a1–a6` (and `demo-playtest`) carry
  uncommitted WIP. Never clean or touch them without asking. Create fresh
  branches instead.
- **Prefer "check-then-delete" over deletion.** The cleanup plan pattern
  (`pruefen-dann-loeschen`) — verify unreferenced, then delete, with a sweep
  system — is your style. Don't delete optimistically.

### Your agents

- **2 teams × (8 workers + 2 leads) = 20 agents.** Leads = "organizer + QC".
  Two leads per team so one merges while the other unblocks workers. You (the
  human) are the final approver and the one who says "go playtest".
- **Multi-session per branch is your "dev team in a room".** One worktree can
  host several sessions (`mode: "local"` + `worktreeID`) — e.g. implement +
  test + review on the same branch. That's the super-cool-dev-team setup you
  want: several agents per branch, sharing one codebase.
- **All-hands playtest.** Batch-prompt all sessions in one message with the same
  instruction; they coordinate via the board (`board_post`/`board_read`) and
  post findings; leads synthesize into a `docs/` report. The board *is* the
  playtest log. Use this for "everyone check whether the spawn fix holds on
  elevated terrain" style prompts.
- **Agent Manager is the UI; the tool is the API.** Never hand-edit
  `.kilo/agent-manager.json`. Stop sessions the moment their work merges.
- **When a session stops replying**, check `agent_manager` list first (activity
  field), then the board, then the worktree's git status. Don't assume dead —
  often it's just queued behind a busy turn.

### Your engine's non-negotiables (don't let agents violate these)

- Layer order `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`,
  enforced by `validate:architecture`.
- Server owns authoritative state; client reads snapshots and sends intents.
- `MeshLambertMaterial` + `flatShading` for structural geometry (enemies are
  the deliberate `MeshPhongMaterial` exception for hit-flash).
- No model files — every model is a built `THREE.Group`.
- Floating origin: level geometry is in render space, entities in world space;
  only `THREE.Object3D` transforms are affected by the shift.
- Public API first: plugin-facing behaviour goes through `PublicSystemRegistry` /
  `PublicEventBus`.

### Your hidden-notes convention

- `.kilo/plans/*.md` — your plan store (status + system-reminder save note).
- `.kilo/agents/*.md` — your agent role definitions (e.g. frontend-specialist).
- `HANDOVER_*.md` at repo root — session handovers (newest wins).
- `docs/AGENT_DOCTRINE.md` — the long-form doctrine; `AGENTS.md` is the
  contract. New lessons go in both.
- `scripts/agent-doctrine-allow.json` — standing doctrine suppressions with
  reasons.

### What "done" means to you

A change is done when a test or a live measurement proves it, with the evidence
stated (command + result). Prefer a regression test over a prose promise. A
clean type-check alone is not done — see AGENTS.md §6. If you fixed a §3-shaped
bug, the test that locks it is part of the fix.

## 12. Your Archetypes (the "double plot" — implicit patterns from handovers, commits, doctrine)

Distilled from `HANDOVER_*.md`, `.kilo/plans/*`, git history, and the doctrine's
own named bugs. These are the shapes you already recognise by gut; naming them
is what makes them catchable by an agent that isn't you.

### The truth-telling archetypes (how you know something is wrong)

- **The later pass that undoes the builder.** Correct data, wrong scene graph.
  Three.js vector API is half in-place (`cross()` mutates). If data is right and
  the result is wrong, stop debugging the data; find the later pass.
- **The empty trace is the tell, not "0 Mobs".** `trace: []`, `correctionDistance ≈
  landmark distance`, `mobs<10m: 0` with `nearestMob: 1.8` — the symptom is a
  *number*, and the number names the cause. Read the number first.
- **The fix that was actually the bug.** `clampArmorFraction` was green and wrong.
  A passing test on a field that answers the wrong question is worse than no
  test. "Green" is not evidence; "green on the right question" is.
- **The environment masquerading as a code bug.** Dead server on 8080, stale
  `get_errors` cache, HMR wiping measurements, `document.hidden` tabs. Before
  blaming code, check: is the server alive? is the tab visible? did HMR fire?
- **The graceful catch that swallows the truth.** A try/catch in prod code
  makes test failures invisible. "0 calls, no error" ⇒ check for a swallowed
  catch. Always read stderr, not just the summary.
- **The false alarm.** You keep a written list of things that *look* broken but
  aren't (`HANDOVER §4`): `packages/shared-contracts/dist/` is current, `Engine.init`
  exists, `clampArmorFraction` was the bug. Grep and tooling lie; verify before
  "fixing".
- **The grep that lies.** "Ravager" not found ⇒ not evidence the module is
  missing. `[^][]` is not the class you meant. A scanning probe that matches
  nothing reports success — assert it visited a plausible file count.

### The construction archetypes (how you build)

- **The fix is the test, not the prose.** A change is done when a test or a live
  measurement proves it, evidence stated (command + result). Clean type-check
  alone is not done.
- **The integration gate is sacred.** M1 green before M2 starts. Never start N+1
  while N is red. The gate is the ritual; skipping it is how regressions ship.
- **The honest open list.** "Ehrliche Liste" of what's not done, named, not
  hidden. `forceFull = false` left deliberately off, with the reason written.
- **The non-negotiable env rules up front.** "ZUERST LESEN — nicht verhandelbar."
  Hard rules before anything else. Leads write these; workers obey them.
- **The named trap (Falle).** Canvas-rendered menus ignore synthetic clicks.
  Blocked positions return `{x:0,z:0}`. Name the trap where it lives so the next
  agent reads it.
- **The name collision.** `forceFull` means two different things in two files.
  When two names collide, rename or annotate; never assume one meaning.
- **The deliberate disabling.** `forceFull = false` left off on purpose, with the
  reason. A disabled flag without a reason is a field that lies.

### The multi-agent archetypes (how you run the team)

- **The second writer of the same file.** The multi-agent version of the
  duplicate-mapping bug. File ownership is the contract; leads batch shared-file
  changes.
- **The stash that belongs to someone else.** Stash is shared across worktrees
  (common `.git`). `git stash pop` in B applies A's stash. Commit WIP instead.
- **The worktree that outlived its wave.** A worktree older than one wave is a
  bug. Merge + delete the same day.
- **The sacred existing worktree.** `a1–a6`, `demo-playtest` carry uncommitted
  WIP. Never touch without asking; create fresh branches instead.
- **The check-then-delete.** `pruefen-dann-loeschen`: verify unreferenced, then
  delete, with a sweep system. Never delete optimistically.
- **The agent that stopped replying.** Check `agent_manager` list (activity),
  then the board, then the worktree's git status. Often queued, not dead.

### The engine's own archetypes (from the doctrine, §3)

- **Builder right, later pass wrong.** Composite colours, frozen outline, drifting
  gizmo, scale-from-non-unit-quaternion.
- **The black-hole classifier.** Catch-all default filing everything as
  `whitebox`. Unknown input must stay observable.
- **The field that lies.** Docblock asserts a guarantee the code never provides
  (`rotationBase`). Worse than no field.
- **The test that can't fail.** Removed capability, test still passing a dead
  argument. Assert the capability is *gone*.
- **The correct answer to a question nobody asked.** Complete system, no call
  site. Walk the chain to its leaf.
- **Constructed ≠ wired ≠ ticked.** Three separate pieces of evidence.
- **The optimistic local removal is not a fact.** `onChange` fires for a drop
  that didn't happen.
- **The two independently wrong numbers that agree catch neither.** `radius == height/2`
  by coincidence.
- **The sphere the renderer tested.** Instancing's coarser culling; a sphere test
  that always passes is useless.
- **The texture the material owned.** Disposal runs one level deeper than the
  object graph.
- **The half-height that was the radius.** Two reads of one definition.
- **The answer one world-build late.** Async placeholder branch owes synchronous
  callers the answer.
- **Two builders of one mapping.** Two owners of one mapping; either can be right;
  the player sees a version difference.

### Your vocabulary (from commits & handovers)

`fix:` · `chore(release):` · `Merge branch` · `wip: preserve uncommitted … before
merge-all` · `feat:` · `docs:` · `refactor:` · "gate" · "ratchet" · "honest list"
· "Falle" · "VERIFIZIERT" · "GRÜN" · "ZUERST LESEN" · "nicht verhandelbar" ·
"ehrliche Liste" · "pruefen-dann-loeschen" · "trace: []" · "difference is 1".

When an agent's commit message doesn't sound like this, it's probably not yours.

---
*Written after the 2026-10-18 cleanup of the b1–b10 sprint worktrees.*