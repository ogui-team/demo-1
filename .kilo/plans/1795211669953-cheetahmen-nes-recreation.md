# Plan — `cheetahmen-nes`: NES-faithful Cheetahmen recreation in this engine

**Plan file:** `.kilo/plans/1795211669953-cheetahmen-nes-recreation.md`
**Status:** implementation exists (12 modules), **not wired, not tested, not launchable**; audit complete
**Owner after approval:** implementation-capable agent (this agent is plan-mode/read-only)

---

## 0. Confirmed decisions

| Decision | Choice |
|---|---|
| Game | Original NES Cheetahmen (Action 52), 6 stages, 2 per character |
| Presentation | NES-faithful 2D pixel art in three.js: one instanced `SpriteBatch2D`, procedural `DataTexture` atlas, nearest filtering, limited palette, fixed side camera |
| Catalogue | Add `cheetahmen_nes` as a **new flagship entry** → 53 games; keep the existing `cheetahmen` homage |
| Assets | Original pixel art and original chiptune; **no ROM sprites, no transcribed melody** |
| Authentic rules | 4 lives, 4 HP (3 free hits, 4th kills), boss contact = 99, Level 9 secret, Level 10 glitch room, Aries infinite jump, ladder boost, one looping BGM with SFX ducking |
| True 256×240 framebuffer | Not available through the minigame harness (no renderer handle); pixel-art approximation |
| Out of scope | Cheetahmen II, Genesis version, 2-player, emulated hardware |

---

## 1. Current state (verified 2026-11-20)

All 12 modules exist under `client/src/games/minigames/cheetahmen-nes/`:

| File | State |
|---|---|
| `CheetahmenNesGame.ts` | Orchestrator: phase machine, fixed 60 Hz step, input, camera, HUD/audio/render composition, debug surface |
| `CheetahmenNesTypes.ts` | Types, constants, frame ids, character/enemy/boss frame tables |
| `CheetahmenNesStages.ts` | 6 stages + Level 9 + Level 10, palettes, spawns, secrets |
| `CheetahmenNesBuilder.ts` | Procedural pixel-art atlas (all frames, `DataTexture`, nearest) |
| `CheetahmenNesRenderer.ts` | One `SpriteBatch2D`, layer order, UV flip handling, shake |
| `CheetahmenNesPlayer.ts` | Movement, ladders, pits, conveyors, infinite jump, ladder boost |
| `CheetahmenNesCombat.ts` | Hitboxes, damage, i-frames, projectiles, `BOSS_STATS`, `ENEMY_STATS` |
| `CheetahmenNesAI.ts` | Enemy behaviours + Hyena/Rhino/Scavenger patterns |
| `CheetahmenNesHUD.ts` | Headless-safe DOM HUD, boss bar, overlays, scanlines |
| `CheetahmenNesAudio.ts` | One chiptune + 8 SFX, ducking |
| `CheetahmenNesRng.ts` | Seeded xorshift32 + `stageSeed` |
| `CheetahmenNesPalette.ts` | NES master palette + per-stage palettes |

**Not present:**

- No `cheetahmen_nes` entry in `ALL_ACTION_52_GAMES.ts` (still only `CHEETAHMEN` at `:27-39`).
- No `nes-sprite-batch-renderer` spec in `ENGINE_FEATURES.ts`.
- No `CheetahmenNes*.test.ts` files.
- No 52→53 updates in `Action52Catalogue.test.ts`, `EngineFeatureCoverage.test.ts`, `MainMenu.minigames.test.ts`, or `MainMenu.ts`.
- The game is **never constructed by the menu**, so none of it is exercised.

The modules are internally consistent on the main APIs (renderer/HUD/audio/AI signatures match the game's calls), with the exceptions below.

---

## 2. Blockers (must fix before the game can ship)

### B1 — Not launchable: wire the catalogue and feature

`client/src/games/minigames/ALL_ACTION_52_GAMES.ts`:

```ts
import { CheetahmenNesGame } from './cheetahmen-nes/CheetahmenNesGame';

const CHEETAHMEN_NES: MinigameCatalogueEntry = {
  id: minigameId('cheetahmen_nes'),
  label: 'The Cheetahmen (NES)',
  feature: engineFeatureId('nes-sprite-batch-renderer'),
  create: () => new CheetahmenNesGame(),
};

// flagship group:
{ key: 'flagship', title: 'Flagship', games: [CHEETAHMEN, CHEETAHMEN_NES] },
```

`client/src/games/minigames/ENGINE_FEATURES.ts`:

```ts
spec(
  'nes-sprite-batch-renderer',
  '@engine/2-systems/render/2d/SpriteBatch2D',
  1,
  'The whole NES scene is one instanced sprite batch with a nearest-filtered pixel atlas.',
);
```

`CheetahmenNesRenderer.ts` already imports `SpriteBatch2D` directly, so the wiring test will count it.

Update every catalogue-count assertion/label from 52 to 53 (or derive from `ALL_ACTION_52_GAMES.length`):

- `test/client/minigames/Action52Catalogue.test.ts:22-26,61` — 52 → 53.
- `test/client/minigames/EngineFeatureCoverage.test.ts:69,169,186,208,324` — `EXPECTED_WIRED` 52 → 53; list length 52 → 53; `wave1` 18 → 19; `wave1 + wave2` 52 → 53.
- `test/client/engine/ui/MainMenu.minigames.test.ts:100-107,159` — card count 52 → 53.
- `client/src/4-runtime/ui/MainMenu.ts:1706-1707` — `` `BROWSE ALL ${ALL_ACTION_52_GAMES.length} GAMES` `` and the same for the description.
- `ALL_ACTION_52_GAMES.ts:2,10,42,54` — docblock/count text; keep the export name (brand), update the comment to “52 originals + 1 NES recreation = 53”.
- `test/client/minigames/qa/AllGamesQA.test.ts` and `test/client/engine/ui/MinigameStage.test.ts` — comments that say 52; assertions should not depend on the count.

### B2 — SFX are baked but never registered, so every effect is silent

`CheetahmenNesAudio.ts:194-196` bakes each buffer into its own `this.buffers` map, but `playSfx` (`:266`) calls `this.engine.play(id, …)`. `AudioEngine.play` resolves `this.buffers.get(soundKey)` (`AudioEngine.ts:687-690`) and logs `Sound "…" not loaded` when absent.

**Fix:** after `this.buffers.set(id, buffer)`, call `this.engine.registerBuffer(id, buffer)`. Add a test that plays each id and asserts no warning / a non-null handle (with the existing `audioContextStub`).

### B3 — Level 9 entrances from stages 1 and 3 never trigger

`CheetahmenNesPlayer.ts:304-321` only looks for `kind === 'pit'` secrets. The stage data has:

- `CheetahmenNesStages.ts:134` — `{ kind: 'waterfall', x: 46, width: 3 }` (stage 1)
- `CheetahmenNesStages.ts:218` — `{ kind: 'hideout', x: 70, width: 3 }` (stage 3)

Neither is ever read, so only stage 5's pit can reach Level 9.

**Fix:** in `stepPlayer`, before the pit branch, check non-pit secrets by X overlap (and optionally require the player to be grounded / within the trigger's Y band). Emit `events.secret` for the first match. Keep pit secrets in the existing fall branch.

### B4 — Stage 3's hideout is invisible

`CheetahmenNesStages.ts:218` defines the hideout at x=70, but the `decor` list (`:227`) has no door/waterfall/TV there. The player cannot see the entrance.

**Fix:** add a `door`/`tv`/`waterfall` decor at x=70 (or add a `hideout` frame and draw it). The trigger and the visual must be the same x.

### B5 — Boss stages can be skipped by running to the goal

`CheetahmenNesGame.stepPlayerAndWorld` runs `if (this.player.x >= this.stage.goalX) { setPhase('stageClear') }` even during `boss` phase. Stages 2 (trigger 104, goal 118), 4 (114/128), 6 (124/138) and Level 10 (12/32) can all be cleared without killing the boss.

**Fix:** gate the goal check on `!this.stage.boss` (or on a `bossDefeated` flag). The boss must die before the stage clears. This also makes Level 10 a real dead end.

### B6 — Leaving Level 9 returns to the wrong stage

`CheetahmenNesGame.leaveSecretRoom` reloads the **origin** stage at `exitX`. The NES returns to the **next** stage:

- Stage 1 → start of stage 2.
- Stage 3 → start of stage 4.
- Stage 5 → Level 10.

**Fix:** if `origin.stage.stageIndex === 0`, set `mainStageIndex = 1` and load stage 2; if `2`, set `3` and load stage 4; if `4`, load Level 10. Only fall back to reloading the origin for an unexpected index.

### B7 — Level 10 is a sequence-break ending

`CheetahmenNesGame.completeStage` for `kind === 'glitch'` sets `ending` and calls `emitComplete()`. Entering Level 10 from stage 5 therefore skips stage 6 and “wins”.

**Fix:** Level 10 must not emit completion. Options: reload Level 10 after the Scavenger dies (loop), or return to stage 5. Keep the ending exclusive to completing stage 6. If an accessibility escape is wanted, gate it behind `assist` mode and label it.

### B8 — The Level 9 1-Up is invisible

`CheetahmenNesGame.collectOneUp` checks the point `NES_LEVEL_9.goalX - 6` (x=15), but nothing draws `icon_1up`; the player collects an invisible item. The position is also hardcoded to `goalX - 6` rather than stage data.

**Fix:** add a `pickup` field to `NesStageDef` (or a `LEVEL_9_ONE_UP_X` constant used by both the collector and the renderer) and draw `icon_1up` in a `drawPickups` pass. The 1-Up must be visible, and the collision point must be the same value the renderer uses.

### B9 — Retro stage label is off by one

`CheetahmenNesGame.stageLabelFor`:

```ts
if (mode !== 'retro' || stage.stageIndex < 0) return stage.label;
return stage.label.replace(/^STAGE \d+/, `STAGE ${stage.stageIndex + 2}`);
```

For `stageIndex === 0` this returns `STAGE 2`, but the NES bug double-increments **after** the first clear: stage 1 stays 1, stage 2 shows 3, etc.

**Fix:** `if (mode !== 'retro' || stage.stageIndex <= 0) return stage.label;`.

### B10 — Repeated `setup()` corrupts the saved camera (QA path)

`CheetahmenNesGame.setup` calls `releaseOwned()` but not `restoreCamera()` before saving `savedPosition`/`savedQuaternion`/`savedFov`. The QA scorer calls `setup()` repeatedly on one instance; the second setup saves the **game** camera as the menu pose, and teardown restores the wrong camera.

**Fix:** call `this.restoreCamera()` at the start of `setup()` (before saving), or guard the save with a `cameraSaved` boolean.

---

## 3. Additional code-review findings

| # | Finding | Location | Fix |
|---|---|---|---|
| C1 | Duplicate boss HP mapping: `bossHealthFor` re-states `BOSS_STATS` | `CheetahmenNesGame.ts` bottom | Import `BOSS_STATS` and read `BOSS_STATS[type].health` |
| C2 | Duplicate enemy HP: `enemyHealthFor` always returns 3 | same | Use `ENEMY_STATS[type].health` / `ENEMY_MAX_HEALTH` |
| C3 | `spawnDueEnemies` hand-builds enemies instead of `createEnemy` | `CheetahmenNesGame.ts` `spawnDueEnemies` | Use `createEnemy(id, type, x, y, z)` |
| C4 | `beginBossFight` hand-builds the boss instead of `createBoss` | `CheetahmenNesGame.ts` `beginBossFight` | Use `createBoss(type, x, y)` then set `homeY` |
| C5 | Spark lifetime decays in render, not in the fixed step | `CheetahmenNesGame.ts` `drawSparks` | Move `spark.life -= SIMULATION_STEP` and filtering into `step` |
| C6 | `simTime` is never reset between runs | `CheetahmenNesGame.ts` `startRun`/`resetToTitle` | Reset `simTime` (and hazard phase) on a new run |
| C7 | Camera FOV is left at the stage default (~52), so the NES view is zoomed out | `CheetahmenNesGame.ts` `setup`/`updateCamera` | Set `camera.fov = 30` (or a named constant) in `setup`; `restoreCamera` already restores it |
| C8 | `debugTeleport` can set `y = -Infinity` over a pit | `CheetahmenNesGame.ts` `debugTeleport` | Guard `Number.isFinite(support)`; clamp to `groundY` |
| C9 | `playerMoving` ignores belt-stage Z movement | `CheetahmenNesGame.ts` `stepPlayerAndWorld` | Include `intent.up`/`intent.down` when `stage.mode === 'belt'` |
| C10 | No pause, though the walkthrough says Start pauses | `CheetahmenNesGame.ts` `stepPlaying` | Add a `paused` flag/phase, or remove the pause claim |
| C11 | No “STAGE CLEAR” overlay; the phase just shows the hint | `CheetahmenNesGame.ts` `overlayForPhase` | Return a clear card with score for `stageClear` |
| C12 | Opening copy is inaccurate for the NES (Dr. Morbid is Genesis/comic) | `CheetahmenNesGame.ts` `OPENING_CARDS` | Rewrite to the Action Gamemaster / TV intro |
| C13 | `revivePlayer`, `CHARACTER_FRAMES`, `PLAYER_HEIGHT`/`PLAYER_DRAW_HEIGHT` are unused | `CheetahmenNesGame.ts` imports/exports | Remove or use; `noUnusedLocals` is off, so not a blocker |
| C14 | `SpriteBatch2D.updateSprites` allocates a `THREE.Color` per sprite per frame | `client/src/2-systems/render/2d/SpriteBatch2D.ts:116` | Engine module; optional scratch-colour optimisation |
| C15 | `stepEnemies`/`stepProjectiles`/`drawSparks` allocate new arrays every step | `CheetahmenNesGame.ts` | Optional in-place compaction if profiling shows GC pressure |
| C16 | Atlas row widths are untested; one bad override throws at `setup` | `CheetahmenNesBuilder.ts` `validateFrame` | Add an atlas test that builds every frame and asserts rects |
| C17 | `accentColor` is never drawn | `CheetahmenNesGame.ts` `drawBackdrop` | Use it for the door/1-Up/flag, or remove it from the stage type |

---

## 4. Ordered implementation tasks

### Task 1 — Make it launchable (B1)

- Add the `CHEETAHMEN_NES` entry and `nes-sprite-batch-renderer` spec.
- Update all 52→53 tests/labels.
- **Acceptance:** `Action52Catalogue.test.ts`, `EngineFeatureCoverage.test.ts`, `MainMenu.minigames.test.ts` pass at 53; the menu shows “The Cheetahmen (NES)” and launches it.

### Task 2 — Fix the silent audio (B2)

- Register every baked SFX buffer with `AudioEngine.registerBuffer`.
- Add an audio test with the existing stub.
- **Acceptance:** each `NesSfxId` produces a handle; no “not loaded” warning; teardown releases the voice.

### Task 3 — Fix secrets and progression (B3, B4, B6, B7, B8)

- Add non-pit secret detection in `stepPlayer`.
- Add the stage 3 hideout visual.
- Return from Level 9 to the next stage (1→2, 3→4, 5→Level 10).
- Make Level 10 a dead end (no `minigame_complete`).
- Add the visible 1-Up and a single source for its x.
- **Acceptance:** unit tests for each entrance; a scripted run that enters Level 9 from stage 1, collects the 1-Up, and returns to stage 2; Level 10 does not emit completion.

### Task 4 — Fix boss/goal gating (B5)

- Do not clear a stage while its boss is alive.
- Ensure stages 2/4/6 and Level 10 require the boss kill.
- **Acceptance:** a test that teleports the player to `goalX` during a boss fight and asserts the phase stays `boss`; killing the boss transitions to `stageClear`.

### Task 5 — Fix labels, camera, and lifecycle (B9, B10, C6, C7, C8, C9, C11, C12)

- Correct `stageLabelFor`.
- Restore the camera before saving on repeated `setup`.
- Reset `simTime` per run.
- Set/restore a narrower FOV.
- Guard `debugTeleport`.
- Include belt Z movement in `playerMoving`.
- Add the stage-clear overlay and rewrite the opening copy.
- **Acceptance:** unit tests for label modes, repeated setup camera, `simTime` reset, and the overlay.

### Task 6 — Remove duplicate mappings (C1–C4)

- Use `BOSS_STATS`, `ENEMY_STATS`, `createEnemy`, `createBoss`.
- **Acceptance:** a grep test or code review; the game no longer restates HP/construction.

### Task 7 — Tests (C16, plus the full matrix)

Add:

- `CheetahmenNesAtlas.test.ts` — build the atlas; every `NesFrameId` has a rect; nearest filters; no throw.
- `CheetahmenNesPlayer.test.ts` — walk, jump, ladder, conveyor, pit fall, infinite jump, ladder boost, waterfall/hideout/pit secrets.
- `CheetahmenNesCombat.test.ts` — melee/projectile hitboxes, shield block, damage, i-frames, boss contact lethal, 3-hit health, 4 lives.
- `CheetahmenNesAI.test.ts` — each enemy and boss pattern; seeded determinism.
- `CheetahmenNesGame.test.ts` — setup/tick/teardown, title→stage 1, stage transitions, boss spawn, Level 9, Level 10, game over, ending, debug helpers, empty scene.
- `CheetahmenNes.playthrough.test.ts` — scripted full run to the ending, using `debugSkipToStage`/`debugKillBoss` only where combat would be non-deterministic; assert the ending and no scene leak.
- Mutation-check each rule: reintroduce the bug and confirm the test fails.

### Task 8 — Validation and manual playtest

Commands:

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npm run validate:doctrine
npx vitest run --config test/vitest.config.ts test/client/minigames/CheetahmenNes*.test.ts
npx vitest run --config test/vitest.config.ts test/client/minigames/Action52Catalogue.test.ts
npx vitest run --config test/vitest.config.ts test/client/minigames/EngineFeatureCoverage.test.ts
npx vitest run --config test/vitest.config.ts test/client/engine/ui/MainMenu.minigames.test.ts
```

Manual: `npm run dev:client` → MINIGAMES → BROWSE ALL 53 GAMES → **The Cheetahmen (NES)**. Verify title, opening, stage 1 belt-scroll, stage 2 side-scroll, character change at stages 3/5, all three bosses, Level 9, Level 10, game over, ending, Esc teardown, and no scene leak after 10 swaps.

---

## 5. NES feature spec (condensed)

| Area | Required |
|---|---|
| Characters | Aries (clubs, 1–2), Hercules (fists, 3–4), Apollo (crossbow, 5–6); fixed per pair, intro cards |
| Stages | 1 grassland (belt-scroll, TVs, waterfalls, bats/shield), 2 ice palace (pits, spikes, Satán, Hyena), 3 robot city (ooze/robot, hideout), 4 sewer (conveyors, slashers, White Rhino), 5 brick factory (brickers, pit), 6 cave (no enemies, ladders, purple blocks, Scavenger) |
| Bosses | Hyena (jump, 5 hits), White Rhino (charge, 8 hits, health bar), Scavenger (swoop, 18 hits) |
| Rules | 4 lives; 4 HP (3 free hits, 4th kills); boss contact = 99; 1-Up from Level 9; no checkpoints |
| Secrets | Level 9 via stage 1 second waterfall, stage 3 hideout, stage 5 pit; Level 10 from stage 5 |
| Glitches | Aries infinite jump (jump + attack in air), ladder boost; `assist` disables them |
| Presentation | Title, opening (Action Gamemaster), character intros, HUD (lives/health/character/stage/score/boss), game over, ending; one looping chiptune; SFX duck the music; NES palette, scanlines |

The existing implementation covers all of these structurally; the blockers above are the gaps.

---

## 6. Walkthrough

### 6.1 Existing in-repo homage (`cheetahmen`, for comparison)

Launch: MINIGAMES → BROWSE ALL 52 (soon 53) GAMES → **The Cheetahmen** (Flagship).

Controls: `1/2/3` select Aries/Hercules/Apollo; `A/D` or arrows move; `W/S` climb; `Space` jump; `J` attack; `K` special; `O` controls; `Esc` exit.

Stage 1 “The Street”: 5 sections; section 1 spawns behind the start (`x≈-45` vs start `x=-10`), so walk left first; clear each section; door at `x=+55`. Enemies: grunts, brutes, flyers, thugs, ninjas; 100 points each. If the active brother dies, the next living one is selected; all dead → death screen → any key ends. Later stages: platformers (2, 8, 10, 13, 14, 17), boss stages (3, 6, 9, 12, 15, 18, 20) are currently empty because `spawnBoss` has no call site, and end-boss 21. Known bugs: flat-painted capsule characters, sunken spawn positions, wrong HUD key labels, player health bar never updates, pointer triggers both attacks, attack grants i-frames, `Date.now()`/`setTimeout` nondeterminism, no select-screen camera.

### 6.2 NES recreation (the script the new game must support)

1. **Title** — PRESS ENTER. Opening: the Action Gamemaster is pulled into the TV and meets the Cheetahmen.
2. **Stage 1 — Grassland (Aries, belt-scroll).** Move on X/Z; bats and shield enemies; TVs; two waterfalls. The **second waterfall** (x=46) is the Level 9 entrance: collect the 1-Up and return to the start of stage 2. Reach the door at x=104.
3. **Stage 2 — Ice Palace (Aries, side).** Start on the platform, drop in; jump pits; avoid descending spikes; Satán enemies; boss **Hyena** (jump, contact kill, ~5 hits). Goal x=118.
4. **Stage 3 — Robot City (Hercules, side).** Ooze/robot enemies; the **hideout** at x=70 leads to Level 9 and skips to stage 4; otherwise reach x=112.
5. **Stage 4 — Sewer (Hercules, side).** Conveyors and ladders; Slashers; boss **White Rhino** (fast charges, contact kill, health bar, ~8 hits). Goal x=128.
6. **Stage 5 — Brick Factory (Apollo, side).** Crossbow; pursuing brickers; the **pit** at x=66 leads to Level 9, whose exit drops into **Level 10** (glitch dead end). Reach x=118.
7. **Stage 6 — Cave (Apollo, side).** No regular enemies; ladders and purple blocks; the trick ladder at x=100; boss **Scavenger** (swoop, 18 crossbow hits). Goal x=138 → ending → credits → title.
8. **Death/game over.** 4 lives; boss contact is instant death; regular enemies take 3 free hits; death restarts the current stage; 0 lives → GAME OVER.
9. **Practice/assist (optional after first completion).** Stage select; 6 HP; no one-hit boss kills; glitches off; correct stage numbering.

---

## 7. Validation and definition of done

- [ ] 53rd catalogue entry launches from the menu and tears down cleanly.
- [ ] All six stages playable with the correct character and boss.
- [ ] 4 lives, 3-hit health, one-hit boss kills, Level 9 secret, Level 10 dead end.
- [ ] Infinite jump and ladder boost work (retro/authentic); assist disables them.
- [ ] Original pixel art + original chiptune; no ROM assets.
- [ ] SFX audible and ducking; teardown releases audio.
- [ ] Every 52→53 test updated and green.
- [ ] `type-check`, `validate:architecture`, `validate:authority`, `validate:doctrine` clean.
- [ ] Scripted playthrough reaches the ending and leaves an empty scene.

---

## 8. Risks and out of scope

| Risk | Mitigation |
|---|---|
| True NES framebuffer unavailable | Pixel-art atlas + narrow-FOV fixed camera + limited palette; document the approximation |
| 53rd entry breaks “52” branding | Update every count assertion; derive labels from `ALL_ACTION_52_GAMES.length`; keep the export name |
| Stage 1 belt-scroll vs side stages | Two camera/movement modes selected by `stage.mode` |
| Audio copyright | Original chiptune in the style; no transcription |
| Atlas row-width error | Atlas test builds every frame at startup |
| Level 10 sequence break | Gate completion to stage 6; Level 10 loops |
| Existing `cheetahmen` homage | Leave untouched; separate catalogue entry |

**Out of scope:** Cheetahmen II, Genesis Cheetahmen, 2-player, emulated 256×240 framebuffer, ROM assets.

---

## Appendix — file map

- New game: `client/src/games/minigames/cheetahmen-nes/`
- Catalogue: `client/src/games/minigames/ALL_ACTION_52_GAMES.ts`
- Features: `client/src/games/minigames/ENGINE_FEATURES.ts`
- Sprite batcher: `client/src/2-systems/render/2d/SpriteBatch2D.ts`
- Audio engine: `client/src/2-systems/gameplay/systems/audio/AudioEngine.ts`
- Tests to add: `test/client/minigames/CheetahmenNes*.test.ts`
- Tests to update: `Action52Catalogue.test.ts`, `EngineFeatureCoverage.test.ts`, `MainMenu.minigames.test.ts`