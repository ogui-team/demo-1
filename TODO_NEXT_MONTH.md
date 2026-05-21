# TODO - Next Month

Last updated: May 20, 2026

This is the active execution list for June 2026. It is intentionally narrow and prioritized to reduce risk while moving the repo toward release readiness.

## Current Focus
- Stabilize Drift Bomb gameplay and team flow.
- Lock down pointer-capture and input-context regressions.
- Validate newly added editor/docking UI work.
- Clean runtime debug leakage.
- Refresh docs and keep the active roadmap as the source of truth.

## Recent progress
- Gated PlayController debug logging behind a debug flag.
- Added a PlayController pointer-lock fallback regression test.

## 1. Documentation and release hygiene (start here)
- Keep `docs/NEXT_MONTH_ROADMAP_2026-06.md` as the active plan.
- Archive `docs/00_START_HERE/CURRENT_OVERVIEW.md` as a historical snapshot.
- Ensure `docs/INDEX.md` links to the active roadmap.
- Document the current repo state clearly for the next sprint.
- Do not change runtime behavior in this step.

## 2. Drift Bomb stabilization
- Verify pointer lock after team selection and round start.
- Confirm the bomb appears correctly in the HUD/toolbar for attacker rounds.
- Ensure bomb inventory cleanup happens on plant/round-end.
- Validate editor marker spawn points for attacker/defender spawn setup.
- Keep initial changes limited to:
  - `client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts`
  - `client/src/2-systems/gameplay/modes/DriftBombMode.ts`
  - `client/src/2-systems/gameplay/game/GameLaunchCoordinator.ts`
  - `client/src/4-runtime/runtime/bootstrap/gameModeContextSetup.ts`

## 3. Input context and pointer-capture hardening
- Add regression coverage for:
  - menu → play
  - editor → play
  - ESC open/close
  - pointer lock retry timing when `PLAY_ACTIVE` becomes true
- Clarify and document ownership of `menu`, `editor`, and `game` contexts.
- Keep targeted edits in:
  - `client/src/0-foundation/foundation/PlayController.ts`
  - `client/src/1-kernel/core/InputContextManager.ts`
  - `client/src/1-kernel/core/InputRouter.ts`
  - `client/src/4-runtime/ui/MainMenu.ts`

## 4. Editor/docking UI validation
- Confirm new panels and the grid spawn library mount and dispose correctly.
- Validate drag-and-drop prefab spawn behavior.
- Add a smoke test or a minimal integration check for new editor UI surfaces.
- Keep initial work in:
  - `client/src/4-runtime/ui/docking/*`
  - `client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts`

## 5. Runtime debug cleanup
- Remove or gate high-frequency `console`/`debug` statements in hot paths.
- Consolidate window-global debug state in a structured settings/diagnostics service.
- Keep this as cleanup only; do not alter gameplay logic.
- High-value cleanup targets:
  - `client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts`
  - `client/src/1-kernel/core/EngineController.ts`
  - `client/src/1-kernel/core/SystemHealthCorridor.ts`
  - `client/src/1-kernel/kernel/SystemRegistry.ts`
  - `client/src/4-runtime/ui/SettingsPanel.ts`

## 6. Test coverage and regression expansion
- Add coverage for bootstrap/runtime orchestration, HUD, and Drift Bomb mechanics.
- Add a regression on the input/context handoff.
- Keep tests focused on observable behavior, not internal refactors.
- Use the existing test framework and avoid adding new heavy infrastructure.

## 7. Multiplayer authority hardening
- Re-verify spawn ownership and actualization against delayed snapshots.
- Add explicit regression coverage for bootstrap and rebind flows.
- Audit launch → spawn → input activation boundaries.
- Keep this work scoped to:
  - `client/src/3-network/network/NetworkMovementPrediction.ts`
  - `client/src/3-network/network/NetworkSyncSystemBindings.ts`
  - `client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts`
  - `client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator.ts`

## 8. Worktree consolidation
- Group active changes into coherent change sets.
- Remove cache/generated noise before final packaging.
- Re-run client type-check and a focused test if any new change is committed.

## Execution sequence
1. Finish the docs/release hygiene pass.
2. Stabilize Drift Bomb with the smallest possible update patch.
3. Harden input/context regressions next.
4. Validate editor UI flow.
5. Clean debug leakage and broaden regression coverage.
6. Reserve multiplayer and package preparation for the final pass.

## Working constraints
- Avoid broad refactors in integral runtime systems until the current active changes are stabilized.
- Keep the first week focused on low-risk edits and validation.
- Treat new tests as the safety net for all follow-up work.

## 9. Discovered repository TODO audit
- `client/src/0-foundation/runtime/SystemRegistry.ts`: TODO to create `@engine/0-foundation/public-api` and export foundation types.
- `client/src/1-kernel/core/kernel/PhaseResolveGate2.ts`: TODO to use registry dense-index lookup instead of playerHandle loops.
- `client/src/4-runtime/diagnostics/debug/RuntimeDiagnosticsCoordinator.ts`: TODO to move performance budget constants into core performance budget types.
- `client/src/4-runtime/runtime/EngineIntegrityScript.ts`: TODO for duck-typing interface checks.
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts`: TODO flag for temporary TITAN benchmark overlay disabling.
- `client/src/2-systems/gameplay/game/LocalPlayerAuthorityCoordinator.ts`: DEBUG mesh binding warnings that may be rich in future cleanup.
- `client/src/3-network/network/NetworkSyncReconciliation.ts`: velocity debug logs still present in reconciliation flow.
- `client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts`: active debug-only runtime snapshots and backend switch logs should be gated behind debug session mode.
- `client/src/4-runtime/ui/MainMenu.ts`: console trace logging on show/hide and camera motion should be cleaned before release.
- `client/src/4-runtime/ui/TransitionGuardSystem.ts`: pointer lock escape handling debug traces remain in flow.
- `client/src/4-runtime/ui/ServerBrowser.ts`: UI context restore and form wiring should be validated for hidden field state management.
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts`: runtime boot logs and saved-map fallback paths were updated and require careful cleanup.

> Note: These items are now part of the active backlog and will be addressed as low-risk fixes or documented follow-up work in the current stabilization pass.
