# Plan: Cheetahmen → full 2D beat-em-up (game 52)

**Goal:** Rework `client/src/2-systems/minigames/cheetahmen/` from a top-down 3D arena fighter into a side-scrolling 2D beat-em-up reflecting the real Cheetahmen/NES game (three brothers: Aries clubs, Hercules fists, Apollo crossbow; left/right + jump; enemies stream from both screen edges; health bars; score).

## Key constraint resolved — camera staging (read before implementing)

`MinigameStage` (layer 4, `4-runtime/ui/MinigameStage.ts`) owns the camera during a minigame session. Launch order (`MainMenu._launchMinigame`):
1. `harness.switchTo(id)` → `game.setup(ctx)` runs while camera is in the menu/default pose.
2. `stage.mount(group)` → `saveBorrowedState()` saves the camera pose (as left by setup), then `frameCamera()` re-poses to a fixed 3/4 perspective (`CAMERA_PITCH_DEG=22`).

Teardown order (`_teardownMinigame`):
1. `stage.unmount()` restores the saved camera pose/fov/layers.
2. `harness.dispose()` → `game.teardown()`.

**Consequence:** Cheetahmen (layer 2) cannot import `MinigameStage` (layer violation), and re-posing the camera in `setup()` is overridden by `stage.mount()`. The correct approach:
- Capture `ctx.camera`'s initial pose in `setup()` (for headless/test restore safety).
- Re-pose `ctx.camera` to a fixed 2D side-view pose **every `tick()`** (guarded by `if (ctx.camera)`). `MinigameStage` does not move the camera after mount, so the pose persists through the render; `stage.unmount()` restores the menu pose on exit. `teardown()` restores the captured initial pose (no-op via MinigameStage, correct headless).

Side-view geometry: camera at `(CAM_DISTANCE, CAM_HEIGHT, activeBrother.z)` looking at `(0, CAM_HEIGHT, activeBrother.z)`, up `(0,1,0)`. With camera looking along -X, screen horizontal = Z and screen up = Y → perfect side-scrolling plane. Gameplay lives on the X=0 depth plane: horizontal movement = Z, jump = Y. Camera Z tracks the active brother so they stay centered.

## Context

- Source: `CheetahmenGame.ts`, `CheetahmenBuilder.ts`, `CheetahmenCombat.ts` (`client/src/2-systems/minigames/cheetahmen/`).
- Tests: `test/client/minigames/CheetahmenGame.test.ts`; `EngineFeatureCoverage.test.ts` pins `findGameFile('cheetahmen')` → `CheetahmenGame.ts` (file stays, no change needed).
- Catalogue: `ALL_ACTION_52_GAMES.ts` — id `cheetahmen`, label "The Cheetahmen", feature `iframe-invulnerability`, flagship quadrant.
- `MinigameHarness.tick(dt)` calls `active.tick(ctx, dt, this.inputState)` (MinigameHarness.ts:187). Current `tick(ctx, dt)` ignores `input` and registers its own `keydown`/`keyup` window listeners in `setup` — the doctrine "constructed is not wired" trap. Fix: signature `tick(ctx, dt, input)`, read `input.keys`, remove custom listeners.
- `minigameHelpers.ts` (layer 2) exports `HealthBar` (Sprite + SpriteMaterial, no texture map → no texture leak; `dispose(scene)` removes sprites + disposes materials). Reuse it for brother/enemy health bars. Layer-2 compliant, same layer as Cheetahmen.
- Doctrine rules: no catch-all `else` on type branches; layer order `0-foundation < 1-kernel < 2-systems < ...`; dispose every GPU resource owner (`material.dispose()` does not dispose its `map`); read camera via `ctx.camera` (never `Engine.getEngineCamera()`); save/replace/restore scene globals.

## Design decisions (resolved)

1. **View: 2D side-scrolling.** All content on depth plane X=0 (or constant). Camera side-view as above, re-posed each tick, following active brother's Z. Brothers/enemies at X≈0, Y ground, Z horizontal.
2. **Input: harness `input.keys`.** Bindings: horizontal = `ArrowLeft`/`ArrowRight`/`a`/`d` (Z axis); jump = `Space`/`w`/`ArrowUp` (Y axis, grounded-gated, no double-jump); attack = `z`/`ctrl` + `pointerDown`; brother switch = `1`/`2`/`3`. Read via harness's multi-spelling set. Only the active brother moves/attacks; inactive brothers idle.
3. **Combat:** `facing` = `±Z`. Melee hitbox forward of facing (reuse `meleeHitbox`). Apollo crossbow fires a projectile horizontally along facing Z. Enemy touch damage retained. Invulnerability frames via existing `InvulnerabilityFrames`.
4. **Enemies:** wave spawn from screen edges (`z = ±edge`) at ground Y, walk along Z toward player. Dog minion + boss. Tuned spawn interval.
5. **Jump/gravity:** vertical velocity + gravity, ground at Y≈0.6, jump impulse, grounded gate.
6. **Health bars:** reuse `HealthBar` from `minigameHelpers.ts` per brother and per enemy; call `dispose(scene)` in teardown.
7. **Score:** kills award points; `getScore()` returns total; emit `score_gained` on kill.
8. **Types unchanged:** `BrotherType`, `WeaponType`, `EnemyType`, `Combatant`, `Hitbox` stay. No new type fields (avoids catch-all classifier risk).
9. **Disposal:** register all mesh geometries/materials via `ctx.registerTeardown`; `HealthBar.dispose` handles its own materials; dispose textures explicitly where used.

## Files to change (in scope)

- `client/src/2-systems/minigames/cheetahmen/CheetahmenGame.ts` — camera capture (setup) + 2D re-pose each tick + restore (teardown); harness-input `tick(ctx, dt, input)`; remove custom key listeners; 2D move/jump/gravity; facing ±Z; edge wave spawn; health bars; score; `getScore()`.
- `client/src/2-systems/minigames/cheetahmen/CheetahmenBuilder.ts` — flatten `buildArena` to a 2D stage (ground line at Y=0, side walls at Z edges, backdrop); keep brother/enemy/projectile builders (positions now X/Y/Z per side-view).
- `client/src/2-systems/minigames/cheetahmen/CheetahmenCombat.ts` — no change expected (hitbox math direction-agnostic); verify `meleeHitbox` uses facing.
- `test/client/minigames/CheetahmenGame.test.ts` — rewrite lifecycle tests: side-view camera pose applied each tick, move left/right on Z, jump on Y, attack hitbox, enemy wave spawn from edges, health-bar dispose, camera restore on teardown, `getScore()`.
- `test/client/minigames/EngineFeatureCoverage.test.ts` — no change.

## Out of scope

- New engine features, public API changes, network/multiplayer, other quadrants, menu art, persistence/high-score beyond `getScore()`.
- `client/src/assets/` (layer-null); all procedural per doctrine.

## Validation

- `npm run type-check` (server + client)
- `npm run validate:architecture` (includes doctrine gate)
- `npm run validate:doctrine` / `:strict`
- `npx vitest run --config test/vitest.config.ts test/client/minigames/CheetahmenGame.test.ts test/client/minigames/EngineFeatureCoverage.test.ts`
- Live: launch Cheetahmen from main menu; confirm side view, L/R movement, jump, attack connects, enemies stream from edges, health bars present, camera restored on exit (switch away and back).
