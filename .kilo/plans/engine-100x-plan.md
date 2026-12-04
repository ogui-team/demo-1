# Plan — "Make the engine 100x better" (selectable menu)

Goal: one plan, three artifacts, each with options you can pick by ID.
Ranked for **Performance**, **Architecture**, **Velocity** (all three, in that order).

Reply with IDs only, e.g. `A1 A2 A5 B1 B2 C1 C2`.

---

## A. `AGENTS2.md` — the forward charter (ideas)

`AGENTS.md` is the constitution: what NOT to do. `AGENTS2.md` is the
offensive half: how the engine gets 100x better, with a number attached to
every claim. Pick any subset.

| ID | Idea | Why it earns its place | Rank |
|---|---|---|---|
| A1 | **Ranked lever table** — 3 tiers (Perf / Architecture / Velocity), each row = one lever + the exact script that measures it (`scorecard:fps`, `validate:scale`, `audit:engine`, `validate:architecture`, `type-check`) | Turns "100x" into named, runnable metrics instead of a vibe | Perf 1 |
| A2 | **One number per claim** — no perf claim without command+result; no architecture claim without the single-source-of-truth table | Kills prose promises; the repo already got burned by docblocks that lie | Arch 1 |
| A3 | **Second-owner bounty** — any duplicated mapping (two builders of one thing) is a P0, linked to `duplicate-mapping-ownership` | The most expensive recurring shape in §3 | Arch 2 |
| A4 | **Mandatory work-order header** — every task carries Target / In-Scope Whitelist / Traps / Deterministic Acceptance Test (from §12) | Makes parallel work safe and reviewable | Vel 1 |
| A5 | **No silent bug leaves without a guard** — fix ⇒ doctrine rule + reduced repro + §3 entry (formalize §8) | Stops the same bug being paid for twice | Arch 3 |
| A6 | **Worktree hygiene as law** — short-lived worktrees, never `git stash`, lead-only files, validate-per-merge | The 2026-10-18 cleanup is the precedent | Vel 2 |
| A7 | **Budget ownership** — every frame budget (e.g. `cullPassWarnMs`) has a named owner role; regressions fail the gate | Perf levers decay without an owner | Perf 2 |
| A8 | **Definition of Done** — a test or a live measurement + stated evidence; type-check alone is never done | Already §6, promoted to a gate | Vel 3 |

Recommended minimum: **A1 + A2 + A4**.

---

## B. New agent role — `.kilo/agents/<id>.md`

Existing roles: `architect`, `client-perf-optimizer`, `qc-lead`,
`client-render`, `netcode`, `server-authority`, … The gap is a role that
*drives the 100x program* rather than owning one layer.

| ID | Role file | Mode | Owns | Rank |
|---|---|---|---|---|
| B1 | `engine-100x-lead.md` | primary | `AGENTS2.md`, the ranked backlog, slicing disjoint work orders, the merge/validation gate. Lead-only files. No feature code. | 1 |
| B2 | `silent-failure-hunter.md` | primary | The §3 shape: duplicate mappings, dead flags read by nobody, black-hole classifiers, constructed-but-never-ticked systems. Writes mutation-checked regression tests. | 2 |
| B3 | `perf-steward.md` | primary | Frame budgets + measurement (`scorecard:fps`, `validate:scale`); bisects regressions; owns chunk-size/instancing levers. Complements `client-perf-optimizer` (measurement vs implementation). | 3 |
| B4 | `doctrine-steward.md` | primary | Extends `validate-agent-doctrine.mjs` + `AgentDoctrineValidator.test.ts` for each new silent shape. | 4 |

Recommended pair: **B1 + B2** (lead slices, hunter finds). Add **B3** if the
first 100x slice is a perf lever.

---

## C. Kickoff work order — the first dispatch

One prompt, in the §12 format. Pick the opening move.

| ID | Kickoff | Output | Rank |
|---|---|---|---|
| C1 | **Audit-first** — run the full gate suite + `scorecard:fps` + `validate:scale` + `audit:engine`, produce a ranked backlog. No code. | A baseline + the top 5 levers with numbers | 1 |
| C2 | **First perf slice** — take the top lever from C1 (instancing/chunk size, shadow submission, cull granularity) and ship it with a mutation-checked test | One measured win + guard | 2 |
| C3 | **Architecture sweep** — duplicate-mapping hunt across render/prefab path; collapse to one owner | Fewer second owners | 3 |
| C4 | **Velocity setup** — write `AGENTS2.md` + the new role + worktree rules, then kick off C1 | The program exists | 4 |

Recommended sequence: **C1 → C2**, with **C4** first if you want the charter
written before any code moves.

---

## Recommended bundle (if you want one answer)

`A1 A2 A4` + `B1 B2` + `C4 C1 C2`

Effect: a charter with runnable metrics, a lead + a hunter, and an
audit-then-ship first slice — perf first, architecture enforced, velocity
protected by the work-order header.