# SUPER UPDATE — Engine Status (2026-10-29)

**Source audit:** docs sweep of the 2026-09-and-earlier documentation corpus (exclusions applied: `_ARCHIVE`, `archive`, `editor`, `AURELIA_*`, root handovers, truth table, playtest, session handoffs, next-era testing).

**Sprint goal:** reconcile doc claims vs. code reality; finish the fix list; produce this consolidated update.

## Fixed this session (2026-10-29)

1. **Global pollution** — `docs/00_START_HERE/CURRENT_OVERVIEW.md` + `docs/01_GUIDES/DEBUG_MENU_F6_GUIDE.md`: `✅ ELIMINATED` → `⚠️ LIMITED`; `__Engine` scoped as lifecycle/debug proxy, not system-access global.
2. **Phase 4 status** — `docs/00_START_HERE/SYSTEM_STATE_SNAPSHOT.md`: `✅ Complete (stubs ready)` → `❌ INCOMPLETE (stub ready, full impl pending)`.
3. **Zero-any** — `docs/01_GUIDES/DEVELOPER_GUIDE.md`: `playerDamaged as any` → real typed `playerHit` event + payload.
4. **Invisible colliders** — `docs/01_GUIDES/DEBUG_MENU_F6_GUIDE.md`: added post-fix correction; fix stands; F6 menu is local-map-debug only.
5. **5000 NPC scaling doc** — `docs/03_SYSTEMS/SCALING_RULES_5000_NPC.md`: real command (`node scripts/stress-test.mjs --test 5knpc`) + honest harness scope; fabricated `✅ PASS` removed.
6. **Dependency map** — `docs/02_ARCHITECTURE/SYSTEM_DEPENDENCY_MAP.md`: layer-level clarification; cycles clarified.
7. **Bundle size** — `docs/00_START_HERE/PROJECT_EVOLUTION_2026.md`: `Total: 1.55 MiB` / `bundleSize: 1.55` → measured `5.8 MB` / `5.8` (source: `docs/01_GUIDES/RUNNING_A_SERVER.md`).
8. **Coverage** — `docs/00_START_HERE/SPRINT_B_COVERAGE.md`: `17–18%` → measured `17.47%` stmts / `18.11%` lines.
9. **Dead links** — `docs/INDEX.md`, `docs/01_GUIDES/QUICK_CHECKLIST.md`: `NETWORK_DIAGNOSTICS_FINDINGS.md` → `archive/2026-05/network_completed/NETWORK_DIAGNOSTICS_FINDINGS.md`.
10. **Scale audit** — `docs/ENGINE_SCALE_AGENT_AUDIT.md`: "grün, per Konstruktion" → honest framing (fixture-literal tests; not coverage).
11. **Editor scorecard** — `EDITOR_HEALTH_SCORECARD.md`: score reframed as audited-state; top-3 repairs pending.
12. **Engine journey** — `docs/ENGINE_JOURNEY.md`: "1800 edits (projected retrospective)" clarified; port list annotated (conceptual vs wired; twins/FinalPort).
13. **Team memo** — `docs/07_REFERENCE/TEAM_MEMO_LAUNCH.md`: team/coverage/probability/confidence reframed as aspirational/phantom.
14. **Editor scene snapshotting (P1-1)** — `ModeManager`: dead `sceneSnapshot: Map` + `state.sceneState` purged; `saveSceneState()`/`restoreSceneState()` renamed to `saveEditorCameraState()`/`restoreEditorCameraState()`; persisted-state contract documented. Editor world/entities persist across Play→Editor; play-mode runtime state ephemeral. Verified: zero hits for `saveSceneState|restoreSceneState|sceneSnapshot|sceneState` in `client`+`test`; `EngineController` (13) + `ModeTransitionManager` (13) tests green. Scorecard row #8 + P1-1 marked resolved.

## False positive (audited, no fix needed)

- **Mode-system contradiction** (`ARCHITECTURE.md` vs `MODE_SYSTEM.md`): **not a contradiction.** `ModeManager.setMode()` throws (forbidden, canon law); `Engine.setEngineMode()` → `EngineController.setRuntimeMode()` is the sanctioned path.

## Remaining open items

1. **Bundle size sweep** — reconcile remaining `1.55` / `721` / `716` KiB references across docs.
2. **Editor scorecard** — all top-3 repairs resolved: P0-1 revived (5→9 editor test files green, Vitest + type-check); P1-1 scene snapshotting made honest (camera-only contract); P1-4/P1-5 console detox complete + modeManager typed.
3. **Scale audit** — verify struck-through rows / §16 fix table; reconcile remaining 🔴 claims with reality.
4. **Team memo** — standups / linter-day-0 / 95% dispositions reframed (partially done this session).

## Current verified status

- **Kernel:** 88/88 green (`SystemContract`, `EngineBootstrapCore.createSystemContext()` SSOT).
- **Authority:** server-owned; no system-access globals (limited `__Engine` debug/lifecycle proxy).
- **Camera / mode:** `EngineController.setRuntimeMode()` owns authority; `ModeManager.setMode()` throws; scene snapshotting honest (camera-only contract, dead code purged).
- **Events:** typed `GameEvents`; zero-`any` guide now uses real events.
- **Netcode:** standing capsule parity; server 60 Hz tick, client sends at 60 Hz.
- **Performance:** instanced chunk batching; measured budgets.

## Next sprint targets

- ~~Revive editor regression suite (P0-1)~~ — DONE 2026-10-29 (9/9 editor test files green, Vitest + type-check).
- ~~Detox editor core (P1-4/P1-5)~~ — DONE 2026-10-29 (console gated; modeManager typed).
- Reconcile remaining unverified metrics via `npm run validate:architecture`, `validate:streaming`, `validate:scale`.
