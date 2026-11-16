# Wave 1 Work Orders (Lead-Ready, Multi-Agent Safe)

**Date:** 2026-11-12  
**Status:** Proposed (execution requires path-whitelist verification and owner assignment at run time)  
**Prereq:** re-run `git status --short -- <whitelist>` before each slice; abort if any path is dirty/untracked-by-others.

## WO-1 — Domain leakage reconciliation (Lead-only)

- **Target:** restore `validate:domain-leakage` to green without weakening provenance.
- **In-scope whitelist (lead-owned):** `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts`, `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts`, and **only if justified by measurement/provenance** `scripts/domain-leakage-baseline.json` + related docs/comments.
- **Out-of-scope:** unrelated refactors; any non-lead edits to these files.
- **Known traps:** current ratchet is red due to +2 tokens in in-flight files; do not `--force-up` to silence without documenting true cause/provenance (AGENTS/Doctrine ratchet guidance).
- **Acceptance:** `node scripts/validate-domain-leakage.mjs` exits 0; evidence recorded (before/after counts and rationale).
- **Notes:** coordinate with owners of in-flight coordinator changes.

## WO-2 — `FrustumCullingMath` test-structure triage

- **Target:** eliminate vitest suite-level "No test found in suite" failures while preserving intended coverage.
- **In-scope whitelist (candidate):** `test/kernel/spatial/FrustumCullingMath.test.ts` (and only directly related clean fixtures/helpers if required).
- **Precondition:** confirm file is not owned/in-flight at execution time.
- **Known traps:** current run showed 39 tests passed but 2 empty suites (`cullAABBs`, `cullSpheres`) reported as failed suites; fix must not invent behavior—either implement intended tests or remove empty placeholders per owner intent.
- **Acceptance:** `npx vitest run --config test/vitest.config.ts test/kernel/spatial/FrustumCullingMath.test.ts` passes with no empty-suite failures; report test counts.
- **Owner:** kernel/spatial test owner.

## WO-3 — Handoff addendum propagation (docs-only)

- **Target:** make corrected 2026-11-07 module/test locations discoverable and reduce future mis-assumptions.
- **In-scope whitelist:** new docs only (e.g. update/index links in clean docs if ownership allows), or a short note in `docs/INDEX.md` **only if clean**.
- **Out-of-scope:** rewriting historical handoff content except via addendum/reference.
- **Known traps:** do not touch `docs/INDEX.md` or historical docs if modified by others.
- **Acceptance:** addendum linked from an appropriate clean index/location; paths/gaps match `docs/HANDOFF_2026-11-07_ADDENDUM_2026-11-12.md`.
- **Status hint:** addendum already created; this WO is for discoverability/linking when safe.

## WO-4 — Server test-gap discovery (read-only audit → owned implementation)

- **Target:** determine status of missing handoff-claimed tests: `test/server/net/ServerNetcodeRelay.test.ts`, `test/server/db/SQLiteAccountDatabase.test.ts`.
- **Phase A (safe now):** search for equivalent/renamed tests and existing coverage; document findings in `docs/`.
- **Phase B (conditional):** implement missing tests only when corresponding server source files and test paths are clean and owner-approved.
- **Known traps:** `server/src/**` currently has in-flight modifications; avoid coupling to unstable APIs.
- **Acceptance (A):** audit doc with evidence (paths searched, matches/none). (B): targeted vitest pass for new/updated tests + stated command.
- **Owner:** server/network/persistence owners.

## WO-5 — Coordinated baseline gate capture

- **Target:** produce a trusted, dated gate snapshot for integration decisions.
- **In-scope whitelist:** command execution + new doc artifact under `docs/` (e.g. `ENGINE_GATE_RUN_<date>.md`); no source edits.
- **Commands (coordinated window):** `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority` (and optionally targeted suites for touched areas).
- **Known traps:** running during heavy in-flight churn yields noisy/confounded failures; record exact HEAD, dirty state, and timestamps.
- **Acceptance:** doc includes commands, exit codes, key output summaries, and environment/tree state.
- **Owner:** lead/QC.

## WO-6 — Clean-module invariant tests (disjoint, opportunistic)

- **Target:** add/extend regression tests for stable invariants in **unmodified** modules to lock behavior without refactors.
- **Candidate areas (verify clean first):** kernel/foundation/shared pure utilities with existing test patterns (avoid dirty gameplay/render/editor/runtime/server hotspots).
- **In-scope whitelist:** specific clean source+test paths chosen per slice; prefer adding new test files when existing tests are in-flight.
- **Known traps:** no edits to dirty files; no behavior changes bundled with "tests"; keep tests deterministic (no wall-clock flakiness, per doctrine).
- **Acceptance:** targeted `npx vitest run --config test/vitest.config.ts <tests>` passes; gates unaffected.
- **Owner:** assigned per slice/domain.

## Execution protocol (all work orders)

1. Declare owner, whitelist, and acceptance before starting.
2. Confirm `git status --short -- <paths>` is clean.
3. Keep slices disjoint; no shared coordinator/contract edits unless lead-batched.
4. Record evidence (command + result) in docs/handoff.
5. If blocked by in-flight files, escalate to lead; do not "work around" by editing owned files.