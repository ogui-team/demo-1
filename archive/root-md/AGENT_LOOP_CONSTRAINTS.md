# Fixer/Verifier Loop — Constraints & Directives

Status: ACTIVE (approved by user, 2026-09-10)
Scope: Singleplayer freeplay gameplay restoration via the gameplay scorecard.

## Mission

Restore playable singleplayer gameplay (input ingestion → movement → camera look)
by fixing the architectural decoupling defect localized by the zero-baseline
scorecard run. Target: `npm run scorecard:gameplay` passes 12/12 stages.

## Zero-Baseline Summary (tmp/gameplay-scorecard-baseline.json)

- s0–s7, s11 PASS (boot, WebGL, kernel, runtime bootstrap, tick, scene, spawn,
  PLAY_ACTIVE, gamemode).
- s8 FAIL (first break): `Engine.getInputRouter()` and `Engine.getPlayController()`
  both return null. s9 (movement), s10 (camera look) FAIL as cascades.
- Root cause (verified by code inspection): the bootloader uses
  `Engine.initCore()` → `bootstrapCoreEngine()` which binds
  `playController: null, inputRouter: null, inputManager: null` into the engine
  context (client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts:338,353-354).
  The extended runtime (`bootstrapClientRuntime.ts`) never constructs or rebinds
  an input stack. The full `bootstrapEngine()` path that builds
  PlayController/InputRouter/InputManager (EngineBootstrapper.ts:559,646-689)
  is never called on this boot route. Result: no window key listeners exist at
  all; WASD cannot reach the engine regardless of focus state.
- Non-gating traces (structural causes to fix, not noise):
  1. `CameraStateAdapter.ts:4` — `const getStateManager = () => null;` hardcoded
     stub → adapter self-disables every boot with a console.error.
  2. State split-brain: `EngineController` game mode = `freeplay` while
     `StateManager` `game.mode` = `none`.
  3. HUD split-brain: controller HUD mode `play`/`shown` vs state `ui.hud.mode` = `hidden`.

## Constraints (binding for both agents)

1. **Fix cause, not symptom.** s8 must be fixed at the input-stack construction /
   binding architecture (minimal-bootstrap path must construct + bind
   PlayController/InputRouter/InputManager, or the extended bootstrap must).
   s9/s10 measurements structurally reject camera-only or teleport patches:
   s9 measures `Entity.getPosition()` deltas; s10 measures PlayController
   lookRotation.
2. **No test-targeted hacks.** No scorecard-specific branches, no stubbing in the
   harness path, no loosening thresholds to pass, no lazy instantiation inside
   getters to fake registration (`getPlayController()` creating on demand is a
   contract violation — creation belongs to bootstrap/state transitions).
3. **State mirrors must converge.** `game.mode` must equal the controller's mode;
   `ui.hud.mode` must mirror actual HUD mode. Reconciliation must occur through
   standard state transition events, not imperative side-channel writes.
4. **No regressions below s7.** s0–s7 must maintain 100% pass rate; verifier
   compares stage-by-stage, not just totals.
5. **Unit test discipline (amended).** Outdated unit tests do not gate runtime
   verification during exploration, BUT no work may land with broken unit tests.
   If a fix invalidates obsolete unit test assumptions, audit each failure:
   deprecated-contract tests must be updated to the correct state model in the
   same change; genuine regressions must be fixed. Disabling, skipping, or
   ignoring failing unit tests is strictly prohibited.
6. **Lifecycle teardown symmetry (mandatory).** Any resource, router context, or
   DOM event listener allocated to bind PlayController must be deterministically
   released when transitioning out of PLAY_ACTIVE (mode exit, session reset,
   runtime teardown). No dangling window/document listeners; no reload memory
   growth. The existing `validate:memory-gate` script must still pass.
7. **Logical focus decoupling (mandatory).** Input pipeline must differentiate
   physical canvas focus from runtime input activation: `playControllerEnabled`
   must depend on engine lifecycle state, not physical browser focus events.
   Fixes that hard-require native DOM focus/PointerLock (with no programmatic
   path) make CI/headless unstable and are rejected. The scorecard probes via
   drag-look (pointer-lock fallback), so the engine path must ingest input
   without depending on pointer lock acquisition.

## Operational Hazards & Rules (binding amendments, 2026-09-10)

**Hazard A — Webpack rebuild race.** The Verifier MUST NOT fire the scorecard
immediately upon the Fixer's "edits complete" signal. Required sequence:
1. Poll `http://localhost:3000/` until it returns HTTP 200 (webpack-dev-middleware
   blocks requests until the bundle is finished — a 200 means the compile is done).
2. Require ≥60s of quiet after the Fixer's LAST reported file write before scoring.
3. Never score mid-compile; if a compile is in flight, wait for it to finish and
   re-poll. Record the compile-settle wait time in the verdict.

**Hazard B — Write-lock / collision discipline.** The Verifier is strictly
read-only on engine source files. Its only permitted writes: scorecard JSON
artifacts under `tmp/`, its structured audit logs, and (with documented
rationale in its report) the harness `scripts/gameplay-scorecard.mjs`. The
Fixer must never touch the harness or the Verifier's `tmp/gameplay-scorecard-run-*.json`
artifacts for the current verification cycle.

**Hazard C — Architectural placement of the input stack.** `EngineBootstrapCore.ts`
is the mode-agnostic core runtime. The Fixer must NOT instantiate concrete
gameplay controllers (PlayController) directly inside EngineBootstrapCore.
Correct topology:
- Core bootstrap (EngineBootstrapCore/bootstrapCoreEngine) may establish the
  mode-agnostic input substrate and contracts (InputManager construction is
  acceptable at core level; its window listeners must be teardown-registered
  per Constraint 6).
- Contextual routing (InputRouter) and the concrete controller (PlayController,
  for freeplay) must be instantiated and bound during the gameplay/mode
  bootstrap phase (bootstrapClientRuntime / phase wiring) or the PLAY_ACTIVE
  transition — mirroring the pattern of the full path (EngineBootstrapper.ts:
  controller at 559, router/manager at 646-689).
- Rationale: tightly coupling core bootstrap to freeplay controllers
  immediately regresses headless simulation, dedicated replay verification,
  and alternate game modes.

## Fixer Directives (execute in this order)

### Phase 1 — Controller Lifecycle & Input-Stack Binding (resolves s8)

1. Trace ownership: identify where PlayController/InputRouter/InputManager are
   constructed on the FULL path (EngineBootstrapper.ts) and confirm the
   minimal path (bootstrapCoreEngine) ships nulls into bindEngineContext.
2. Bind the input stack on the actual boot route: either extend
   bootstrapCoreEngine/extended bootstrap to construct and register the input
   stack (preferred if the full path is too heavy for the minimal kernel), or
   route the bootloader through the full bootstrapEngine path. Registration
   must happen via `bindEngineContext`-equivalent state transition, NOT lazy
   getters (Constraint 2).
3. Wire mode transitions: `enablePlayRuntimeLifecycle` /
   `disablePlayRuntimeLifecycle` must run on mode changes so the controller
   enables exactly when the engine enters play mode.
4. Verify: `Engine.getPlayController()`, `Engine.getInputRouter()` non-null
   after runtime bootstrap; InputRouter `getDiagnostics().context` reflects the
   active context ('game' during gameplay) and `hasPlayController: true`;
   `playControllerEnabled: true` in the engine's own launch logs.

### Phase 2 — State Mirror & Adapter Restoration (resolves traces 1–3)

1. Trace where EngineController sets mode to freeplay; ensure the transition
   dispatches through StateManager so `game.mode` converges (via standard
   transition events, Constraint 3).
2. Synchronize `ui.hud.mode` through the active state store to mirror the
   controller's HUD mode.
3. Fix CameraStateAdapter.ts:4: replace `const getStateManager = () => null;`
   with proper dependency injection or runtime service lookup — unidirectional
   only (no circular imports between state containers and camera subsystems).
   Boot must complete with zero CameraStateAdapter console errors.

### Phase 3 — Verification & Test Alignment

1. Run `npm run scorecard:gameplay` (dev server must be running on port 3000 —
   it is already running as a background process; do NOT start a second one).
   Target: 12/12 PASS.
2. Reconcile unit tests per Constraint 5. Full suite:
   `npm run validate:hardening && npx vitest run --config test/vitest.config.ts`.
   Type-check: `npm run type-check`.
3. Teardown determinism: confirm `validate:memory-gate` still passes (or document
   why it cannot run locally and provide equivalent evidence).

## Verifier Sign-off Gates (ALL must hold)

1. Scorecard run: 12/12 stages PASS (s0–s11), with:
   - s8: `playControllerExists: true`, `inputRouterExists: true`,
     `routerContext: 'game'`, `routerHasPlayController: true`, `pressedKeyCount > 0`.
     PlayController `enabled` must transition false → true (diagnostics.status
     'active'); input context must transition null/'editor' → active game
     context. `canvasFocused` must be evaluated independently of OS window
     foreground focus (Constraint 7) — a false `canvasFocused` with otherwise
     passing input stages must be flagged, not silently ignored.
   - s9: non-zero `Entity.getPosition()` delta from spawn (2,1,0) on entity_4_0
     under W hold along the test trajectory (> 0.0 strictly, target > 0.15).
   - s10: non-zero lookRotation delta under held-button drag-look.
2. State hygiene (trace reconciliation of the 3 original traces): zero
   CameraStateAdapter error traces (the `() => null` stub at
   CameraStateAdapter.ts:4 eliminated; clean initialization logged);
   `StateManager.game.mode` reads "freeplay" matching EngineController;
   `ui.hud.mode` reflects controller state ("play"/"shown" — no "hidden"
   while gameplay HUD is active).
3. Teardown determinism: no dangling input listeners after mode exit/runtime
   teardown; memory gate passes.
4. Non-regression: s0–s7 unchanged at 100%; stage-by-stage comparison against
   `tmp/gameplay-scorecard-baseline.json`, not just counts.
5. Unit tests: none disabled/skipped/ignored; obsolete-contract tests updated
   in the same change; genuine regressions fixed.
6. Architectural-boundary audit (Hazard C): confirm in the diff that
   EngineBootstrapCore.ts does NOT instantiate PlayController/ConcreteControllers;
   routing+controller construction happens in the gameplay/mode bootstrap phase
   or PLAY_ACTIVE transition. A localized patch inside core bootstrap = reject
   and re-direct the Fixer.

## Operational Notes

- **Local-mode loop (both agents share the main workspace C:\Projekte\demo):** the repo
  carries a large uncommitted refactor on `main`; git worktrees would only see committed
  HEAD and miss it, so the loop runs in-place. The Fixer edits code directly; the
  Verifier must never edit engine code (scorecard runs, type-check, diff audit, and
  harness ownership only). There is no merge step — webpack hot-reloads the Fixer's
  edits; the Verifier waits for the recompile (~60-90s) before each scorecard run.
- The workspace has extensive uncommitted changes — do NOT create branches, commit,
  stash, or reset anything unless the user explicitly asks. Work on the current tree.
- Dev server: `npm --prefix client run dev` is ALREADY RUNNING as background
  process (port 3000). Do not duplicate. Webpack rebuild on file save takes
  ~10–70s; wait for `compiled successfully` before re-running the scorecard.
- Scorecard is headed by default (real GPU). Headless SwiftShader throttles to
  ~0.5 fps and starves frame-driven systems — do not judge gameplay from
  `--headless` runs.
- Baseline report for comparison: `tmp/gameplay-scorecard-baseline.json`.
- Harness: `scripts/gameplay-scorecard.mjs` (read-only instrumentation;
  modifying the harness to pass is a Constraint 2 violation — the Verifier owns
  harness changes and must justify them).
