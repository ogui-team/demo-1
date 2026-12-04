# Engine 100x Backlog — Baseline Audit (Session S2)

Read-only baseline. Date: 2026-12-04. Each command run once, sequentially, with
exit code and wall-clock duration captured verbatim. Nothing was fixed.

## (a) Command results

| # | Command | Result | Duration |
|---|---------|--------|----------|
| 1 | `npm run type-check` | PASS (exit 0) — server + client `tsc --noEmit` clean | 30,379 ms |
| 2 | `npm run validate:architecture` | FAIL (exit 1) — `validate-zero-allocation.mjs` reports 1 allocation in update at `client/src/2-systems/gameplay/systems/world/DoorRuntimeSystem.ts:217`; doctrine sub-step also emits 1 warning (in-place-vector-mutation, same file:376) | 5,095 ms |
| 3 | `npm run validate:doctrine:strict` | FAIL (exit 1) — 0 errors, 1 warning `in-place-vector-mutation` at `DoorRuntimeSystem.ts:376` (`box.applyMatrix4()` mutates a const vector) | 3,282 ms |
| 4 | `npm run validate:authority` | PASS (exit 0) — no forbidden writes or authority read drift | 1,643 ms |
| 5 | `npm run scorecard:fps` | ERROR (exit 1) — needs a running server; `page.goto` → `net::ERR_CONNECTION_REFUSED at http://localhost:3000/?debug=hub-api`. Harness crashed at `scripts/fps-scorecard.mjs:433`. No FPS samples collected. | 11,835 ms |
| 6 | `npm run validate:scale` | PASS (exit 0) — `ScaleValidation.test.ts`, 12/12 tests, target frame 16.67 ms (60 fps), 734 ms test time | 8,694 ms |
| 7 | `npm run audit:engine` | PASS (exit 0) — 6 JSON reports found, `ENGINE_CAPABILITY_LATEST.json` regenerated | 1,857 ms |

Notes:
- #5 is an environment dependency, not a code defect: the FPS harness drives a
  real headed Chromium against `localhost:3000` and there was no dev server up.
- #2 and #3 are the same root file (`DoorRuntimeSystem.ts`); one fix clears both
  red gates.
- #6's 16.67 ms budget is a synthetic unit-test fixture, not a live frame
  measurement — see lever 1.

## (b) Ranked backlog — top 5 levers

Ranked by leverage on the 100x goal (measured performance, architectural
headroom, and inner-loop velocity). Each row names the measured number that
justifies the rank and the script that verifies a fix.

### 1. Performance — the FPS baseline does not exist yet
- **Measured:** `scorecard:fps` collected **0** frames (harness crashed after
  11.8 s with `ERR_CONNECTION_REFUSED`). The only frame budget in the tree
  (`validate:scale`, 16.67 ms) is a synthetic fixture, not a real render.
- **Why #1:** every performance lever below is unrankable until there is a real
  frame-time number. You cannot 100x what you cannot measure.
- **Verify fix:** start the dev server, then `npm run scorecard:fps`
  (expects `f2 menu FPS`, `f8 gameplay FPS`, `f9 frame-time stability`,
  `f10 dropped-frame ratio`, `f12 long-frame count` to grade green).

### 2. Velocity — the architecture gate is RED and blocks `npm test`
- **Measured:** `validate:architecture` exit 1 — 1 zero-allocation violation at
  `DoorRuntimeSystem.ts:217` (5.1 s). `npm test` runs `validate:hardening`,
  which chains `validate:architecture`, so the whole test gate is blocked by one
  allocation in an update path.
- **Why #2:** a single failing gate stops the entire regression suite from
  running; unblocking it restores the full safety net for all other work.
- **Verify fix:** `npm run validate:architecture` (and
  `npm run validate:zero-allocation`) exit 0.

### 3. Architecture — domain-leakage ratchet has zero headroom
- **Measured:** ratchet at its ceiling — **1313 tokens across 127 files**, top
  offender `AureliaFrontierWorldBuilder.ts` at **155** tokens, then
  `AureliaFrontierRuntimeDirector.ts` (95), `GameLaunchCoordinator.ts` (58).
  Sealed layers (0-foundation, 1-kernel) are clean at 0.
- **Why #3:** any new feature that touches a higher layer breaches the ceiling
  and turns the gate red; the 4-runtime coordinators are the concentration.
- **Verify fix:** `npm run validate:leakage` (ratchet respected, ceiling not
  exceeded) and `npm run validate:layers` (0 boundary violations).

### 4. Velocity — type-check is the inner-loop pole at 30.4 s
- **Measured:** `type-check` **30,379 ms** — 2.6x the next-longest command
  (#5 at 11.8 s) and ~18x the architecture gate. It is the single longest pole
  in the edit→verify loop.
- **Why #4:** on a 100x velocity target the feedback loop is dominated by this
  one command; incremental/`tsc --build` or project references cut the dominant
  wait.
- **Verify fix:** `npm run type-check` wall-clock (target: materially below
  30 s; track via `Measure-Command`).

### 5. Architecture/Velocity — doctrine strict RED on the same file
- **Measured:** `validate:doctrine:strict` exit 1 — 1 warning
  `in-place-vector-mutation` at `DoorRuntimeSystem.ts:376`
  (`box.applyMatrix4()` mutates a `const` vector), 3.3 s.
- **Why #5:** same file as lever 2, so one corrective edit to
  `DoorRuntimeSystem.ts` clears both the zero-allocation gate and the strict
  doctrine gate — best effort-to-unblock ratio in the backlog.
- **Verify fix:** `npm run validate:doctrine:strict` exit 0 (and the doctrine
  self-test `test/runtime/AgentDoctrineValidator.test.ts` stays green).