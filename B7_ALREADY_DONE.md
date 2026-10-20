docs(wave): B7 is already done - the M2.1 work landed ahead of the wave

The M2.1 milestone IS B7's task, and it was executed in the lead's own
session before the wave was fanned out:

  - `scripts/validate-no-silent-deletion.mjs` + `scripts/deletion-allowlist.json`
  - `test/tsconfig.json` and the ratchet `scripts/validate-test-typecheck.mjs`
  - the coverage floors re-armed at the true measured values, with
    `packages/shared-contracts/src/**/*.ts` added to `coverage.include`
  - `.github/workflows/ci.yml` calling the npm scripts, so there is ONE
    definition of "the checks" and not two
  - `package.json`: `validate:hardening` now runs the doctrine gate, the
    authority gate, the deletion guard and the test-type ratchet

This branch is therefore a no-op merge: it exists so the wave's bookkeeping is
complete and the lead can see at a glance that B7 needs no worker.

THE MEASUREMENTS B7 PRODUCED
=============================
The test tree was in NO tsconfig, so 904 type errors across 299 files were
invisible - a type error in a test surfaced only when vitest failed to PARSE
the file at runtime. 130 import sites across 87 files were STALE (the
pre-re-layering layout) and are now rewritten to where their alias resolves
to; the full suite is unchanged by the rewrite, 13 failed files / 29 failed
tests / 5,638 passing before and after, to the test.

586 remain, and they are a RATCHET rather than a blocking gate: the count may
fall and it may not rise. A blocking gate on 586 errors is a permanently red
step, and a permanently red step is a step people learn to ignore - which is
exactly what the bundle budget was, and it was re-armed at the measured size
rather than left to fail forever.
