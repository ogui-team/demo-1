# Engine Improvement Plan (Progressive, Multi-Agent Safe)

**Date:** 2026-11-12  
**Author:** Iceman Free (OpenCode)  
**Scope:** Client/server/shared engine (`video-game-engine` v0.3.2), planned for execution alongside other Kilo/OpenCode agents.

---

## 1. Executive Summary

This plan defines a **progressive, low-conflict improvement program** for the engine that can be executed while multiple agents are active in the same repository/worktrees.

**Observed baseline (2026-11-12):**
- `git` working tree is heavily in-flight: ~70 modified tracked files across gameplay, render, editor, runtime bootstrap/coordinators, UI, minigames, server core, shared-contracts, and tests. **No implementation in this session may touch those files without explicit ownership handoff.**
- Doctrine gate is currently green: `node scripts/validate-agent-doctrine.mjs` → `OK`.
- Latest handoff reviewed: `docs/SESSION_HANDOFF_2026-11-07_kilo_engine_stabilization.md` (claims substantial Phase 1–4 kernel/server work; verify presence/coverage before building on it).
- Repo policy constraints are binding: layer order, single sources of truth, authority boundaries, disposal, determinism, doctrine/architecture validation gates, and AGENTS.md §9 multi-agent coordination rules.

**Strategy:** deliver improvements in **small, disjoint, verifiable slices**. Prefer additive work (new tests/docs/tools in clean paths), isolated bugfixes in unmodified files, and lead-batched changes for shared coordinator contracts. Avoid speculative refactors in hot/in-flight surfaces.

---

## 2. Guardrails (Non-Negotiable)

1. **Do not edit in-flight files.** Treat all currently modified/untracked files owned by others as read-only unless ownership is explicitly transferred.
2. **Shared/lead-only surfaces remain lead-owned** (per AGENTS.md/WORKTREE workflow): `ClientWorldRuntimeCoordinator*`, `bootstrapClientRuntime.ts`, `phase5-ui.ts` / `UICompositionCoordinator`, `createRuntimeUiCompositionCoordinator.ts`, `bootstrapEditorStack.ts`, `PrefabSystem` / `PrefabVisualSource`, `packages/shared-contracts/**`, `AGENTS.md`, doctrine/validator scripts, and other cross-cutting coordinators.
3. **One mapping, one owner.** Do not introduce duplicate prefab→renderData, system inventory, context creation, or plugin-surface ownership.
4. **Authority & determinism preserved.** Server authoritative state; no client-auth writes; no wall-clock/unseeded randomness in simulation paths.
5. **Every runtime-owned resource disposes.** New listeners/subscriptions/DOM roots/nodes must be torn down.
6. **Proof before claim.** Each slice states command + result. Clean type-check alone is insufficient for behavioral changes.
7. **Validation gate per merge/slice:** `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`, and touched tests (plus `validate:doctrine` already included in architecture).

---

## 3. Current Risk & Conflict Map

| Area | Status now | Conflict risk | Guidance |
|---|---|---|---|
| Runtime bootstrap/coordinators (`4-runtime/runtime/bootstrap*`, coordinators) | Many modified | **Very high** | Lead-only batching; workers request one-line changes |
| Gameplay/editor interaction systems (`2-systems/gameplay`, `4-runtime/editor/tools`) | Many modified | **Very high** | Avoid unless assigned; prefer tests/docs against stable APIs |
| Render/prefab/minigame/UI surfaces | Many modified | **High** | Do not refactor in-flight; target clean leaf modules only |
| Server core/session (`server/src/index.ts`, `GameSession`, actor/runtime) | Modified | **High** | Coordinate before edits; prefer isolated server tests/scripts in clean files |
| Shared contracts (`packages/shared-contracts/src/world/dungeon-portals.ts`) | Modified | **High** | Lead-owned; schema/protocol changes require cross-team sync |
| Docs/tests/scripts (new files) | Mostly clean | **Low** | Best lane for parallel progress now |
| Unmodified kernel/foundation modules | Clean candidates | **Low–Medium** | Safe for focused fixes/tests if API-stable and disjoint |

**Working rule:** if `git status --short -- <path>` is non-empty, do not edit `<path>`.

---

## 4. Improvement Tracks (Phased)

### Track A — Baseline Health & Confidence (P0, immediate)
**Goal:** make the current state measurable and safe to evolve.

| ID | Item | Type | Likely conflict | Acceptance |
|---|---|---|---|---|
| A1 | Capture a reproducible baseline snapshot (type-check, architecture/authority/doctrine, targeted smoke tests) on a clean environment/build state | Process/docs | Low | Documented command log/results in a dated note |
| A2 | Inventory in-flight ownership by path cluster and publish a "do-not-touch" map for the active wave | Process/docs | Low | `docs/` note listing dirty clusters + owners/TBD |
| A3 | Add/refresh narrow regression tests only in **unmodified** test files for recently fixed silent-bug shapes (where missing) | Tests | Low | Targeted vitest files pass; no edits to dirty tests |
| A4 | Verify handoff-claimed modules exist and are wired as stated (2026-11-07) before depending on them | Audit/docs | Low | Gap list with file evidence |

### Track B — Correctness & Determinism Hardening (P0/P1)
**Goal:** reduce silent divergence and fragile lifecycle behavior.

| ID | Item | Risk | Notes |
|---|---|---|---|
| B1 | Frozen global clock hazard triage (doctrine standing hazard): identify all consumers of `Engine.time.now()`/`Date.now()` in simulation-adjacent paths vs presentation-only paths | Med | Plan-only first; implementation requires coordinated migration (not a drive-by) |
| B2 | Disposal/lifecycle audit in clean modules: ensure new listeners/timers/DOM roots register teardown | Med | Focus on recently added, unmodified systems |
| B3 | Authority boundary spot-checks on clean server/client paths (intent vs authoritative mutation) | Med | Use `validate:authority` + targeted tests |
| B4 | Replay/determinism-sensitive paths: ensure seeded RNG/time sources are used where required | Med | Prefer tests proving invariants |

### Track C — Performance & Frame Stability (P1)
**Goal:** improve frame budget without changing semantics.

| ID | Item | Conflict | Notes |
|---|---|---|---|
| C1 | Run/record existing perf scorecards on a stable build (`perf:*`, `scorecard:*`, `validate:streaming/scale/jit`) and establish a baseline | Low process, env-dependent | Do not "optimize" blind |
| C2 | Target hot paths only in clean, measurable areas (allocation reduction, culling/render-path hygiene) with before/after evidence | Med | Follow zero-allocation/doctrine rules |
| C3 | Adaptive quality/render budget tuning only when backed by measurements and not touching dirty render/runtime files | Med–High | Coordinate with render owners |

### Track D — Editor/Runtime UX & Tooling Robustness (P1/P2)
**Goal:** reduce editor/play friction and improve diagnosability.

| ID | Item | Notes |
|---|---|---|
| D1 | Improve diagnostics surfacing (clear warnings for miswiring, spawn/mode issues) in clean modules only | Must not add noisy logs in hot loops |
| D2 | Strengthen serialization/undo/scene-graph invariants with tests in clean test areas | Avoid dirty editor/runtime files |
| D3 | Input/context correctness audits (`editor | game | ui`) in unmodified handlers | Use `InputContextManager`/`InputRouter` patterns |

### Track E — Networking, Multiplayer & Server Reliability (P1/P2)
**Goal:** robust session behavior under real conditions.

| ID | Item | Notes |
|---|---|---|
| E1 | Protocol/handshake compatibility checks and drift/latency observability improvements (clean surfaces) | Preserve protocol compatibility |
| E2 | Reconnect/session lifecycle hardening with deterministic, testable behavior | Server/client changes need ownership if files dirty |
| E3 | Expand targeted integration tests for multiplayer flows where fixtures are stable and files unmodified | Coordinate with in-flight server work |

### Track F — Documentation, Developer Workflow & Multi-Agent Hygiene (P0/P1)
**Goal:** reduce coordination failures and onboarding/debug cost.

| ID | Item | Conflict | Notes |
|---|---|---|---|
| F1 | Keep a living improvement/backlog doc with status, owners, and evidence links | Low | This document is the seed |
| F2 | Wave handoff discipline: short per-slice notes (scope, files, gates, results) under `docs/` | Low | Supports parallel agents |
| F3 | Clarify "safe lanes" for contributors/agents during dirty-tree periods (docs/tests/new modules) | Low | Reduces accidental collisions |

---

## 5. Progressive Execution Waves (Recommended)

### Wave 0 — Observe & Stabilize (no risky code moves)
- **Scope:** A1–A4, F1–F3
- **Ownership:** any agent, docs-only / audit-only
- **Exit criteria:** baseline recorded; in-flight map published; dependency gaps identified
- **Do not:** touch dirty runtime/gameplay/server/shared-contract files

### Wave 1 — Isolated Correctness Wins (disjoint slices)
- **Scope:** selected B2/B3/B4 items in **clean files only**, plus A3 tests
- **Ownership:** per-slice worker on disjoint files; lead reviews/merges
- **Exit criteria:** each slice has tests + validation evidence; no shared coordinator edits

### Wave 2 — Measured Performance & UX
- **Scope:** C1 baseline, then targeted C2/D1–D3 in clean modules
- **Ownership:** perf/tooling-focused slices with explicit file ownership
- **Exit criteria:** before/after metrics or deterministic evidence; no regressions in gates

### Wave 3 — Coordinated Cross-Cutting Changes (lead-batched)
- **Scope:** B1 clock migration planning/execution, shared-contract/protocol work, bootstrap/coordinator refactors
- **Ownership:** **Lead-only** integration for shared surfaces; workers prepare disjoint patches/requests
- **Exit criteria:** coordinated merge, full validation/hardening gates as applicable, updated docs/handoffs

---

## 6. Slice Template (Use for Every Task)

For each improvement slice, define before coding:

- **Target:** one unambiguous outcome
- **In-scope whitelist:** explicit file paths allowed to change
- **Out-of-scope:** dirty/shared files and adjacent systems
- **Known traps:** doctrine/authority/determinism/disposal concerns
- **Acceptance test(s):** exact commands and expected result
- **Evidence:** command output summary/result recorded in PR note or `docs/` handoff
- **Rollback:** how to revert safely (small commits per slice)

---

## 7. Suggested First Safe Slices (Can Start Now)

These are examples chosen for **low conflict** under the current dirty tree; confirm each path is clean before editing:

1. **Docs slice (implemented):** add this plan document to establish shared direction and wave structure.  
   - Acceptance: file exists under `docs/`, no dirty files modified.
2. **Audit slice:** produce `docs/ENGINE_BASELINE_SNAPSHOT_2026-11-12.md` with results of `validate:doctrine`, and (when feasible) `type-check`/`validate:architecture`/`validate:authority` runs and notes about environment constraints.  
   - Acceptance: commands + outcomes recorded.
3. **Test slice (clean-only):** add or extend a focused test in an unmodified test file covering a stable invariant in an unmodified module.  
   - Acceptance: targeted `vitest` run passes; no in-flight source/test files touched.
4. **Handoff verification slice:** compare `SESSION_HANDOFF_2026-11-07` claims against on-disk modules/tests and record gaps.  
   - Acceptance: evidence-backed checklist in `docs/`.

> If a candidate fix requires touching any currently modified file, **stop and escalate to the lead** for ownership/batching.

---

## 8. Metrics of Progress

- **Health:** doctrine/architecture/authority gates green on integrated state
- **Stability:** reduction in known silent-failure classes (guarded by tests/rules where honest)
- **Determinism/authority:** no regressions in replay/streaming/scale/hardening suites relevant to touched areas
- **Performance:** scorecard deltas with methodology recorded (not anecdotal)
- **Coordination:** fewer merge conflicts/rework incidents; clear slice ownership and handoffs

---

## 9. Immediate Next Actions (Recommended)

1. **Leads:** publish ownership for the current dirty-file clusters and freeze shared coordinator edits to batched merges.
2. **Workers:** pick Wave 0/1 tasks from §7 with strict path whitelists; avoid all dirty paths.
3. **All agents:** attach evidence (commands/results) to each slice and update this plan's status as items complete.
4. **Before any cross-cutting refactor:** create a dedicated wave plan and get lead sign-off.

---

*This plan is intentionally progressive: optimize for verified, merge-safe increments over broad concurrent rewrites while other agents are active.*
