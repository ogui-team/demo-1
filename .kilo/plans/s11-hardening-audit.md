# S11 — Hardening Gate Audit (read-only)

Session S11, 2026-12-04. No source file modified. This report is the only file created.

## Why this audit exists

`validate:hardening` chains its sub-gates with `&&`, so the first RED gate
short-circuits the rest and hides every later failure. This audit runs each
sub-gate **individually** (no short-circuit) to get the full picture, then runs
the chain once to record where it stops.

## Per-gate results (each run standalone)

| # | Gate | Command | Result | Duration |
|---|------|---------|--------|----------|
| 1 | validate:architecture | `npm run validate:architecture` | PASS (exit 0) | 5199 ms |
| 2 | validate:authority | `npm run validate:authority` | PASS (exit 0) | 1454 ms |
| 3 | validate:deletions | `npm run validate:deletions` | PASS (exit 0) | 1053 ms |
| 4 | validate:test-types | `npm run validate:test-types` | **FAIL (exit 1)** | 39474 ms |
| 5 | validate:replay | `npm run validate:replay` | PASS (exit 0) | 3532 ms |
| 6 | validate:streaming | `npm run validate:streaming` | PASS (exit 0) | 3529 ms |
| 7 | validate:scale | `npm run validate:scale` | PASS (exit 0) | 3498 ms |
| 8 | validate:tooling | `npm run validate:tooling` | PASS (exit 0) | 3593 ms |
| 9 | validate:release | `npm run validate:release` | PASS (exit 0) | 3804 ms |
| 10 | validate:drift-bomb | `npm run validate:drift-bomb` | PASS (exit 0) | 3737 ms |
| 11 | validate:jit | `npm run validate:jit` | PASS (exit 0) | 34265 ms |

Note: `validate:architecture` is itself an `&&` chain of 6 sub-scripts
(layer-boundaries, domain-leakage, template-literals, agent-doctrine,
zero-allocation, console-usage). All 6 passed standalone and in-chain — the
previously-masked `validate-console-usage` failure is now clean
(`[validate-console-usage] OK — 161 grandfathered files, 0 stale entries`).

## Full chain run

`npm run validate:hardening` → **exit 1, 18023 ms**.

Chain-stop point: **gate 4, `validate:test-types`**. Gates 1–3 (architecture,
authority, deletions) passed, then `validate:test-types` failed and the `&&`
chain stopped. Gates 5–11 (replay, streaming, scale, tooling, release,
drift-bomb, jit) never ran in the chain — but all pass individually, so the
chain's first failure is the only real failure.

## RED gates (ranked)

### 1. validate:test-types — FAIL (pre-existing)

- First concrete error line:
  `experiments/webgpu-bench/src/bench.ts(9,10): error TS2305: Module '"./metrics"' has no exported member 'requireBenchEnvironment'.`
- Summary: `1041 type error(s) in the test tree; the ratchet allows 577.`
  (464 over the baseline of 577).
- Provenance: **pre-existing.** The ratchet baseline
  (`scripts/test-typecheck-baseline.json`, `maxErrors: 577`, measured
  2026-10-21, last lowered in commit `a2fdfd43`) has not kept pace with test
  debt added by later waves. The cited files are old, committed sources
  (`experiments/webgpu-bench/src/bench.ts` last touched by `961f9e4e`;
  `test/client/BankLedger.test.ts` by `8bf672ef`), not anything from this
  read-only session. The tree is also dirty with other agents' in-flight work
  (untracked `test/client/gameplay/CullingSystem.editorPlacement.test.ts`),
  which may contribute to the count. Not caused by S11.
- Suggested action (not performed — read-only): triage the 1041 errors, fix or
  lower the ratchet via `node scripts/validate-test-typecheck.mjs --update`
  once the tree is genuinely clean.

No other gate is RED.