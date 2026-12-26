# SpeculativeDirector v1 — Portfolio-based Horizon Selection with Post-hoc Logos Falsification

**Author**: Kilo Code Plan Agent
**Created**: 2026-12-26
**Location**: `C:\Projekte\demo\.kilo\plans\1798281444668-portfolio-director-v1.md`

---

## 1. Overview

The curious-agent harness runs inside the engine with `?agent=curious`. Its Director seam (`Director.nextHorizon`) currently issues one `IntentHorizon` per API call. On free-tier gateways (no reliable `logprobs`, model rotation, request caps), this wastes the budget: each horizon costs a full request, and there is no internal comparison or adaptive width.

**v1 Goal**: One API call → 3 competing candidates + optional predictions; after execution, score predictions vs actual engine state via `deltaSatisfied`; log surprises; reuse candidates without new API calls while the portfolio is active; re-request only when portfolio exhausted or surprise detected.

**Concrete achievements:**
- 1 `complete()` call returns `{candidates: [3]}` — 3 `IntentHorizon`s.
- Each candidate optionally carries `predict: {positionDelta?, inventoryDelta?}` (StateDelta).
- Runner (outside Director) logs a "surprise" when `|predicted - actual| > ε` (ε = 0.5 m position / 1 inventory).
- Portfolio cached (size 3); each `nextHorizon` call returns the next candidate without new API call.
- Re-request triggered when portfolio exhausted **or** surprise ε exceeded.
- Graceful fallback when model returns old-format single-text or fewer than 3 candidates.
- Provider fallback simplified: single provider; on 429 → runner stabilizes (same as before); multi-provider deferred v2.
- No headless engine clone / shadow simulation (the harness has no step-API; scoring is purely post-hoc, honest per doctrine).

---

## 2. Design Decisions Resolved

### 2.1 v1 Scope (Honest Boundaries)

| Decision | Rationale |
|---|---|
| **No headless engine clone** | The harness reads `WorldSnapshot` through a read-only facade; there is no `stepHorizon` API. A kinematic predictor would be guesswork and doctrine-violating ("fields that lie"). Post-hoc scoring against real engine state is the only honest path. |
| **No `logprobs` / `n=k`** | Free gateways do not reliably return `logprobs` or support `n > 1`. Real currency is API requests, not tokens. One call → 3 candidates is the budget-efficient unit. |
| **Optional `predict` fields** | Some models/endpoints omit structured logprobs. Making `predict` optional means the same prompt works universally; missing predictions are simply ignored (surprise logged as "no prediction"). |
| **Fixed ε threshold** | Surprise detection needs a concrete bound. ε = 0.5 m in positionDelta / 1 in inventoryDelta reflects typical player movement granularity and avoids flagging motor-noise fluctuations. |
| **Simplified provider chain** | v1 default: single provider config (current `model`/`base` URL params). On 429/timeout the LlmDirector catches → runner.stabilizeHorizon() (same behavior as before). Multi-provider config deferred to v2. |
| **Coconut Tree math deferred** | The `coconutPenalty` / `marginalCoverageGain` functions are pure and testable, but wiring them into the runner would add runtime dependency for a feature not used in v1. Deferred to v2 with its own smoke tests and optional inclusion. |

### 2.2 Architecture Overview

| Component | Change |
|---|---|
| **New file**: `src/speculative.ts` | Implements `SpeculativeDirector : Director`. Caches a portfolio of K candidates from one API call; returns next candidate on each `nextHorizon` call; post-hoc scores predictions; re-requests portfolio on surprise or exhaustion. |
| **Modified**: `config.ts` | Add `'speculative'` to `DirectorMode`; `directorFromConfig` builds `SpeculativeDirector` with provider list (optional) and portfolio size. |
| **Modified**: `index.ts` | `?agent=curious&director=speculative` wiring — same model/base/key resolution as `llm`, plus optional `providers` localStorage JSON. |
| **New pure module** (v2 roadmap): `src/coconutMath.ts` | Three pure functions: `coconutPenalty(bMax)`, `marginalCoverageGain(probs, b)`, `adaptiveAdditionalBranches(candidates, bMax)`. Not wired in v1; included as future reference. |
| **Artifact extension**: `artifacts.ts` | Add `window.__curiousSurprises[]` (capped ring, mirrors to localStorage); `writeSurprise(surprise)` method on `BrowserArtifactSink`; ignite.mjs reads and includes surprises in the report JSON. |
| **Graceful `parsePortfolio` fallback** | Model returns plain single JSON text → treat as 1-candidate portfolio, `predict = undefined`; `hasPredictions = false`. Next portfolio call may include predictions if model responds differently. |

### 2.3 SpeculativeDirector Core Algorithm

The `SpeculativeDirector` maintains a cached portfolio of candidates from one API call. On each `nextHorizon(snapshot, memory)` call:

1. **Portfolio active?** If `portfolio !== null` and candidates remain → pop next candidate, return its `horizon`.
2. **Portfolio exhausted?** If `portfolio === null` or all candidates popped → `requestNewPortfolio(snapshot, memory)` (1 API call).
3. **Post-hoc surprise scoring** (after the executor has burned the previous horizon): the `snapshot` received by `nextHorizon` reflects the world **after** the prior horizon executed. Compare the *previous* candidate's `predict` vs the new snapshot's ProbeState via `deltaSatisfied`; if `!deltaSatisfied` or `> ε` positional variance, call `logSurprise` and **invalidate the portfolio** (set `portfolio = null`) so the next call re-requests.
4. **Phase-driven candidate selection** (before returning):
   - **Cartography**: always pick candidate #0 (first candidate — simplest mapping sweep).
   - **Boundary-stress**: if candidates have `predict.positionDelta`, compute variance across candidates; pick the candidate whose delta is **furthest from the mean** (maximum disagreement among the group — the one that, if wrong, yields the most information). If no `predict` or variance = 0, fall back to candidate #0.
   - **Testament**: always pick candidate #0 (stabilize: stand ground while census writes).

Portfolio format (parsed by `parsePortfolio`):

```json
{
  "candidates": [
    {
      "id": "string",
      "strategy": "consolidate|push_edge|falsify",
      "horizon": { objective, hypothesis?, durationMs, subroutines },
      "predict": {
        "positionDelta?: { x: number; y: number; z: number }",
        "inventoryDelta?: number"
      }
    }
    // 3 entries
  ]
}
```

`parsePortfolio` is a pure function that:
- Strictly parses the model's JSON output.
- If the model returns a single non-object text → wraps as 1-candidate portfolio with `predict = undefined`; sets `hasPredictions = false`.
- If the model returns fewer than 3 candidates → pads with dummy candidates (strategy = 'consolidate', predict = undefined).
- Returns `{candidates: Candidate[], hasPredictions: boolean}`.

---

## 3. Surprise Logging Mechanism

When a candidate's `predict` is present and the horizon executes:

1. The runner (after executor status = 'completed') reads the telemetry ring (10 Hz) and computes the actual `positionDelta` from the player's position at horizon start vs end.
2. If the candidate had `predict.positionDelta`:
   - Compute residual = `|actual.positionDelta - predicted.positionDelta|` (Euclidean norm).
   - If residual > ε (ε = 0.5 m): push a `SurpriseRecord` to `window.__curiousSurprises[]` (capped at 100 entries) and mirror to localStorage key `curious-agent:surprises`.
   - The `SurpriseRecord` format: `{epoch, candidateId, predictedPositionDelta, actualPositionDelta, residualM, horizonId}`.
3. If the candidate had **no** `predict`:
   - Log a "no-prediction" entry with residual = null; just record that the model didn't supply a prediction for this horizon.
4. The `BrowserArtifactSink.writeSurprise(surprise)` method handles the in-memory + localStorage persistence; `ignite.mjs` reads `window.__curiousSurprises` and embeds them in the report JSON under `"surprises"`.

The node smoke tests (`smoke.ts`) will include checks for:
- `parsePortfolio` deduping and fallback.
- Phase-driven candidate selection correctness (cartography → #0; boundary-stress → max-disagreement; testament → #0).
- Prediction error threshold ε and surprise logging (mocked).
- Fallback chain: first provider 429 → runner stabilizes (same as current behavior, no silent catch).

---

## 4. Provider Fallback (Free-Tier Reality)

**v1 default**: No provider chain. Single `model`/`base` URL params + `apiKey` in `localStorage` (or env-injected). If the model returns 429 or times out (LlmDirector catches), the runner falls back to `stabilizeHorizon()` — exactly the same behavior as the current `LlmDirector` error path. No new config keys.

**v2 roadmap** (out of scope): Add `providers` JSON list to localStorage under key `curious-agent:llm:providers` = `[{baseUrl, model, apiKey}, ...]`. The `SpeculativeDirector` would attempt each provider in order on 429/timeout, falling through to the next. This is deferred because it requires key-management UX and is a separate reliability concern from the core portfolio logic.

---

## 5. Out of Scope / Future Roadmap

| Item | Reason |
|---|---|
| **Coconut Tree pure math** (`coconutMath.ts`) | Pure functions for future v2 adaptive branching; not wired in v1 to avoid doctrine "dead code / fields that lie" warnings. |
| **Multi-provider fallback chain** | v1 default omits it; v2 deferred for key-management and reliability UX. |
| **Recursive Reflector / codex-patch loop** | Manual outer loop: the coder reads `surprises.jsonl` + `codex.json`, proposes 1–3 falsifiable rules, runs `verify.mjs` ratchet. Not automated in v1. |
| **Real headless engine clone / shadow simulation** | The harness has no step-API; building one is a large engine-side subsystem (out of Ethos: agent may not touch the engine except facade + DOM input). Post-hoc scoring is the honest v1 path. |
| **`logprobs` / `n=k` over `/chat/completions`** | Free gateways do not reliably support these; v1 avoids them entirely. |
| **Variance-based boundary-stress selection** (details) | Implemented as described; further geometric formalism (Jensen-Shannon) deferred to v2. |

---

## 4. Validation / Smoke Tests (to be added by implementation agent)

The following checks should appear in `src/smoke.ts` (or a companion test file) after the plan is implemented:

1. **parsePortfolio deduping**: passing malformed JSON → graceful fallback to 1 candidate; passing valid 3-candidate JSON → correct Candidate[].
2. **Phase-driven selection**:
   - Cartography: always returns candidate #0.
   - Boundary-stress: with 3 candidates each having `predict.positionDelta = {x: i, y: 0, z: 0}` (i = 1,2,3) → returns the candidate with largest distance from mean (i=3).
   - Testament: always returns candidate #0.
3. **Prediction error threshold**: given a candidate with `predict.positionDelta = {x: 0.8, y: 0, z: 0}` and actual delta `{x: 1.3, y: 0, z: 0}` → residual = 0.5 → not a surprise (ε = 0.5). With residual = 0.6 → surprise logged.
4. **No-prediction handling**: candidate without `predict` → "no-prediction" entry logged; no surprise check.
5. **Provider fallback**: mock 429 on LlmDirector → runner stabilizes (same as verify.mjs baseline).

**Note**: The actual smoke.ts edits require source modification, which is delegated to the implementation agent after plan_exit. The plan documents *what* the checks validate; the agent will add them.

---

## 5. Tasks for Implementation Agent (post-plan_exit)

Since I (the plan agent) cannot modify source files, the following tasks are described for the next agent to execute:

| # | Task | Description |
|---|---|---|
| 1 | **Add `src/speculative.ts`** | Implement `SpeculativeDirector` class: portfolio cache, `nextHorizon` logic, phase-driven selection, `requestNewPortfolio` (1 API call via `LlmClient`), `logSurprise` invocation, graceful fallback when portfolio exhausted or surprise ε exceeded. |
| 2 | **Modify `config.ts`** | Add `'speculative'` to `DirectorMode` union; extend `directorFromConfig` to build `SpeculativeDirector` with optional `providers` list from config (deferred default: omit). |
| 3 | **Modify `index.ts`** | Wire `?agent=curious&director=speculative` — read director config same as `llm` path; inject `providers` localStorage JSON if present; pass to `bootstrap()`. |
| 4 | **Extend `artifacts.ts`** | Add `window.__curiousSurprises[]` capped ring (max 100); `writeSurprise(surprise)` method on `BrowserArtifactSink`; mirror to localStorage; update `ignite.mjs` to read and include `surprises` in the report JSON. |
| 5 | **Extend `smoke.ts`** (source edit) | Add 5 checks as described in Section 5: parsePortfolio deduping, phase-driven selection, prediction error threshold, no-prediction handling, provider fallback smoke. |
| 6 | **Update `tsconfig.build.json`** | Add `src/speculative.ts` to the `include` list so `verify.mjs` compile step includes the new file. |
| 7 | **Update `verify.mjs`** (if needed) | Ensure the compile+smoke gate passes with the new file; the smoke checks in #5 are asserted here. |

**Note**: Tasks #5–#7 involve source-file edits. Per the system prompt, the implementation-capable agent should execute these after plan_exit. The plan file itself remains read-only for this agent.

---

## 6. Ignite.mjs Changes (read path)

The `ignite.mjs` script should, after the agent finishes, read `window.__curiousSurprises` (if present) and include them in the report JSON under a `"surprises"` key, alongside the existing `"testaments"`. Minimal change:

```js
const surprises = await page.evaluate(() => window.__curiousSurprises ?? []);
report.surprises = surprises;
```

This enables the fleet runner / post-mortem to see which hypotheses were falsified during the run.

---

## 7. Philosophical Note

This plan embraces the **free-tier reality** identified in the user's critique: the currency is API requests, not tokens. By shifting from "one horizon per request" to "one request → 3 candidates + post-hoc falsification", we gain 3× decision diversity per request while keeping the seam unchanged, the doctrine gates green, and the harness reliably functional on any OpenAI-compatible free model. The design is deliberately **honest** — no hidden engine clone, no unverifiable `logprobs`, no overclaiming. The recursive self-improvement loop (Reflector → codex patches) is a manual/semiautomated outer cycle (v2+) that builds on the `surprises.jsonl` artifact accumulated by v1.

---

## 8. Plan File

Saved at: `C:\Projekte\demo\.kilo\plans\1798281444668-portfolio-director-v1.md`

**Next step**: Call `plan_exit` with this path to submit for user review. The client follow-up will ask whether to implement the saved plan or keep refining.