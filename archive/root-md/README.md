# archive/root-md — the historical repository-root markdown

`ENGINE_OVERVIEW.md` has pointed here since before the current documentation
tree existed:

> "This is the single root-level project overview. Detailed docs live in
> `docs/`, historical root markdown files live in `archive/root-md/`."

and, specifically:

> "Validation checklist snapshot: `archive/root-md/2026-05-11/V0_3_1_VALIDATION_CHECKLIST.md`"

**Both pointers were dangling** — the directory had been lost with the
merge-all revert, and the recovery restored it from the sprint branches
(where it sat inside a top-level `d/` directory, byte-identical across every
branch that had it).

## What is here

41 documents, filed by the date they were written. `2026-05-11/` is the
complete set of markdown that sat at the repository root on that date: the
audit and hardening reports, the milestone logs, the drift-bomb and
bootstrap-architecture notes, the SDK delivery documents, and the validation
checklists.

## How to read them

They are **history**. The engine has been re-layered twice since — the
`1-kernel` / `2-systems` / `3-network` / `4-runtime` split and the
`packages/shared-contracts` extraction — so file paths, line numbers and API
names in these documents are stale.

The current documentation is `docs/`. Where the two disagree, `docs/` is
right. This set is kept for the same reason as
[`docs/archive/2026-05/`](../docs/archive/2026-05): it records what was
tried, and it holds the evidence behind decisions that are still live in the
code.

The `V0_3_1_VALIDATION_CHECKLIST.md` that `ENGINE_OVERVIEW.md` links to is
the snapshot of what had been validated at v0.3.1 — useful precisely
BECAUSE it is a snapshot, and today's state has moved on.
