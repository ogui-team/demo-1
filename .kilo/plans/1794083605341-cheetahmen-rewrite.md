# Cheetahmen Rewrite Plan — Stage 1 Double Dragon Rework

**Plan file:** `.kilo\plans\1794083605341-cheetahmen-rewrite.md`
**Source of truth:** This file. Replaces the prior 3D/planer design with a 2D Double Dragon-style stage 1.
**Repo conventions:** Follow `AGENTS.md` (layer order, doctrine, no catch-all else, dispose textures, `ctx.camera` only, `Minigame.tick(ctx, dt, input)` signature).

---

## Problems to Fix (in priority order)

| # | Issue | Root Cause |
|---|-------|-----------|
| 1 | Can't hit enemies in stage 1 | Enemies spawn at Z offsets behind/side of player; melee hitbox only extends forward in facing direction; player can move on Z (depth) axis so enemies end up out of reach |
| 2 | Stage feels 3D, not 2D Double Dragon | W/S moves on Z axis (depth); camera at angled 3/4 pose; Double Dragon is strictly left-to-right on X axis with side-view camera |
| 3 | Nightmare monster spawns | End boss / Chimera and boss logic runs in stage 1; user wants no boss in stage 1 |
| 4 | Character switch causes lag | `selectCharacter()` calls `spawnEnemiesForSection(ctx)` on every switch → new enemy wave spawns on top of existing ones → enemy accumulation |

---

## Design Decisions

### Stage 1 = pure 2D beat-em-up (Double Dragon style)
- **Movement:** A/D or Left/Right on **X axis only**. Remove W/S (depth) movement entirely.
- **Jump:** Space on Y axis only.
- **Camera:** Side-view, fixed Z behind the stage, looking along X axis at the player. Camera X tracks the player, Y and Z fixed.
- **Enemies:** Spawn along X axis in front of the player. Move toward player on X axis only.
- **Attack:** J/Mouse1 melee swing in facing direction; hitbox extends forward along X.
- **Goal:** Door at end of stage (right side, +X). Reach it after clearing all enemies in all sections.
- **No boss** in stage 1 (beat-em-up only, sections + door).

### Character switch fix (lag)
- Remove `spawnEnemiesForSection(ctx)` call from `selectCharacter()`. Enemies spawn **once** at stage start in `setup()`, never again on switch.
- Switching characters only changes `activeIndex` and `selectedCharacter`; no new enemies, no lag.

### Enemy removal (nightmare monster)
- Stage 1 (`stage_1`): type `beat-em-up`, sections only, no `bossTime`/`bossPatterns`, no boss spawn.
- Boss stages (stage_15+) keep their boss logic; stage 1 is unaffected.

### Controls (unchanged from prior plan)
| Key | Action |
|-----|--------|
| A/D or Left/Right | Walk on X axis |
| Space | Jump on Y axis |
| J or Mouse1 | Normal melee attack |
| K or Mouse2 | Special attack |
| 1/2/3 | Choose cheetahman (start + after death, alive only) |
| O | Toggle controls hint |

---

## File Changes

### `CheetahmenGame.ts`
- `updateActiveCharacter`: Remove W/S (Z axis) movement. Keep only A/D on X axis. Remove Z clamping, keep X clamping.
- `selectCharacter`: **Remove** `this.spawnEnemiesForSection(ctx)` call. Only set `activeIndex`, `selectedCharacter`, `stageState = 'playing'`.
- `setup`: Call `spawnEnemiesForSection(ctx)` once after building characters (initial spawn).
- `updateCamera`: Side-view side-scrolling camera — fixed Z behind stage, fixed Y, X tracks player. `lookAt` along X axis at player position.
- `updateEnemies`: Enemies move on X axis only toward player. Enemy melee hitbox checks against player hitbox on X axis.
- `checkStageClear`: Beat-em-up clear = all sections cleared + player reaches goal (door at +X end).

### `CheetahmenStage.ts` (stage_1 only)
- `stage_1`: Keep `type: 'beat-em-up'`, `sections` with spawns along X axis (convert Z offsets to X offsets), `goal` at +X end. No `bossTime`/`bossPatterns`. No `waves` (legacy time-based spawns not needed).

### `CheetahmenBuilder.ts`
- `buildArena`: 2D stage floor — ground plane extends on X axis, walls at left/right ends (+X door, -X start). No depth walls needed.
- Enemy spawn positions use X axis instead of Z.

---

## Validation Plan

- `npm run type-check` — no cheetahmen type errors
- `npx vitest run test/client/minigames/CheetahmenGame.test.ts` — lifecycle tests pass (update test expectations: movement on X, camera side-view, enemy spawn on X)
- `npx vitest run test/client/minigames/EngineFeatureCoverage.test.ts` — catalogue pins cheetahmen → CheetahmenGame.ts (11/11)
- `node scripts/validate-agent-doctrine.mjs` — 0 errors
- `node scripts/validate-layer-boundaries.mjs` — 0 violations
- Manual playtest: Stage 1 — hit enemies with J, reach door at end, switch characters without lag, no boss spawns

---

## Open Questions

None blocking. Plan is implementation-ready.
