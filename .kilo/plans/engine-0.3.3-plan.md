# Engine v0.3.3 Plan

## Goal

Stabilize the v0.3.2 baseline and ship v0.3.3 as a hardening + integration minor release.

## Milestones

### M1 — Land in-flight work
- Merge character-creation fixes (CharacterEditorCore.ts type errors).
- Merge cyclical-import cleanup.
- Resolve coordinator ratchet drift (createGameLaunchCoordinator.ts, GameLaunchCoordinator.ts).

### M2 — Close remaining gaps
- Wire ConfigManager/IFeatures/ILogger through GameEngineSdk (done: interfaces; remaining: consumers).
- Drift Bomb in-game auto-team toggle widget (localStorage-backed, done: persisted preference).
- Persisted runtime snapshot dump (done: module; remaining: call sites).
- DriftBomb_DebugMap authored package (done: scaffold; remaining: layout).
- Full validator logic for the 8 new scripts (currently smoke checks).

### M3 — Versioning hygiene
- Add single ENGINE_VERSION constant; replace 8 hardcoded copies.
- Bump SDK release version in scripts/build-sdk-release.mjs to 0.3.3.
- Update news feed build label to v0.3.3.

### M4 — CI and baseline
- Add .github/workflows/ (type-check, validate:architecture, validate:authority, doctrine).
- Add missing npm scripts already scaffolded (test:integration, test:stress, etc.).
- Run full suite green; tag v0.3.3.

### M5 — Editor and multiplayer polish
- Editor UX pass (camera, gizmos, selection outline).
- Multiplayer join/leave/reconnect loop validation.
- Content pipeline: map/loot table authoring docs.

## Acceptance

- npm run type-check: 0 errors
- npm run validate:architecture: green
- npm run validate:authority: green
- npm run validate:doctrine: green
- Full vitest suite green
- Git tag v0.3.3 on main
