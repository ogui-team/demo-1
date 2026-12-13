# AGENTS2.md - The Forward Charter

`AGENTS.md` is the constitution: what NOT to do. This file is the offensive
half: how the engine gets 100x better, with a number attached to every claim.
Where the two disagree on safety, `AGENTS.md` wins; on ambition, this file does.

Read `AGENTS.md` first. This charter assumes you know the layer order, the
single sources of truth, and the recurring bug shape.

---

## A1. Ranked lever table

Three tiers, in order: Performance, Architecture, Velocity. Every row names the
exact npm script that measures it. A lever without a script is not a lever; it
is a wish. Run the script, record the number, then move the number.

### Performance (rank first)

| Lever | Measure with | Better looks like |
|---|---|---|
| Frame rate | `npm run scorecard:fps` | higher median FPS, tighter p99 |
| Scale / streaming | `npm run validate:scale` | stable under load, no churn blowup |
| Large-field cost | `npm run perf:large` | lower frame time at field=24 |
| Subsystem cost | `npm run scorecard:subsystems` | no single system dominating |
| Gameplay cost | `npm run scorecard:gameplay` | lower per-frame gameplay ms |
| Showcase baseline | `npm run perf:showcase` | baseline never regresses |

### Architecture (rank second)

| Lever | Measure with | Better looks like |
|---|---|---|
| Layer + doctrine | `npm run validate:architecture` | Total Violations Found: 0 |
| Engine capability | `npm run audit:engine` | no missing capability, no dead slot |
| Authority | `npm run validate:authority` | server-authoritative, no client writes |
| Doctrine strict | `npm run validate:doctrine:strict` | OK, zero warnings |
| Type safety | `npm run type-check` | exit 0, server + client |

### Velocity (rank third)

| Lever | Measure with | Better looks like |
|---|---|---|
| Full gate | `npm run validate:hardening` | every sub-gate green |
| Full suite | `npm test` | all pass, none silently skipped |
| Test types | `npm run validate:test-types` | tests type-check, no `as any` holes |

---

## A2. One number per claim

- No performance claim without a command and its result. "Faster" is not a
  claim; "median FPS 41 -> 58, `npm run scorecard:fps`" is.
- No architecture claim without the single-source-of-truth table. If you assert
  a thing has one owner, name it from `AGENTS.md` section 2 (system context,
  system metadata, inventory, prefab mapping, public surface). A second owner is
  a bug, not a convenience.
- A number with no command is a vibe. A command with no number is a ritual. Both
  halves, every time.

---

## A4. Mandatory work-order header

Every task, in this exact shape (from `AGENTS.md` section 12). A work order
missing any field is not dispatchable.

```
Target: <the one thing this changes>
In-Scope Whitelist: <files this may touch, and only these>
Traps & Guardrails: <the known shape to avoid, cited from AGENTS.md section 3>
Deterministic Acceptance Test: <command + the result that proves it>
```

No header, no work. The lead rejects any work order its own acceptance test
cannot verify.

---

## A5. No silent bug leaves without a guard

A fix is not done when the symptom disappears. A silent bug (the section 3
shape: no error, no warning, correct data, wrong result) leaves only when all
three exist:

1. A doctrine rule in `scripts/validate-agent-doctrine.mjs`, or a stated reason
   it cannot be static (the excluded family in section 4).
2. A reduced reproduction in `test/runtime/AgentDoctrineValidator.test.ts`: the
   failure case AND the legitimate case that must stay clean.
3. A section 3 entry in `AGENTS.md` and `docs/AGENT_DOCTRINE.md`.

The regression test must be mutation-checked: reintroduce the bug, watch it
fail. A test that cannot fail is worse than no test - it buys the reading. This
formalizes `AGENTS.md` section 8.

---

## A6. Worktree hygiene is law

- Short-lived worktrees only: one wave = 1-3 days; merge and delete the same
  day. A worktree older than one wave is a bug.
- Never `git stash` in a multi-agent session. Stash is shared across all
  worktrees; `stash pop` in worktree B can apply worktree A's work. Commit WIP
  to the branch instead.
- Lead-only files (`AGENTS.md`, `AGENTS2.md`, `ClientWorldRuntimeCoordinator*`,
  `phase5-ui.ts`, `UICompositionCoordinator`, `PrefabSystem`,
  `PrefabVisualSource`, `packages/shared-contracts/**`): workers request, leads
  batch during the merge pass.
- Validate per merge: `npm run type-check`, `npm run validate:architecture`,
  `npm run validate:authority`, and the touched tests. The lead owns the merge;
  a worker never merges.
- **Never delete a worktree directory with `Remove-Item -Recurse`.** A
  junction inside it can point at the main tree (`node_modules`, `client`,
  `server`), and PowerShell follows it — the 2026-12-04 cleanup emptied the
  main `node_modules` and deleted 2,164 tracked files. Use
  `git worktree remove --force`; if the directory survives, remove only the
  registration and leave the directory for a human.
- The 2026-10-18 cleanup is the precedent. Playbook:
  `docs/WORKTREE_MULTI_AGENT_WORKFLOW.md`.

---

## A7. Frame-budget ownership

Every frame budget (for example `PerformanceBudgets.cullPassWarnMs`) has a named
owner role. A budget with no owner decays silently. The owner:

- keeps the budget docblock honest about which host produced the number;
- fails the gate when a regression crosses it (a failure, not a warning);
- re-derives every consumer of a shape when that shape changes.

A frame-time measurement is a measurement of a machine: it lives in the render
path, never the update path (`AGENTS.md` section 5, determinism).

---

## A8. Definition of Done

A change is done when a test or a live measurement proves it, and the evidence
is stated: command + result. A clean `npm run type-check` is never done - a
type-check cannot see a duplicate const, a bundler parse error, or a wrong scene
graph. Prefer a regression test over a prose promise. If you fixed a section 3
bug, the test that locks it is part of the fix.