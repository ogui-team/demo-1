/**
 * Combat-feel layer — integration checklist.
 *
 * WHAT THIS IS
 * ------------
 * Several modules in this directory were complete and unit-tested with no
 * caller at all, because wiring each one meant editing a file that could not be
 * read end to end before the deadline. This file records, for each, the exact
 * call site that was read and verified, what to add, and what breaks if it is
 * wrong.
 *
 * RESINTEGRATED 2026-10-10 — poise (`attachPoise`), hitstop (`attachHitstop`
 * plus its missing `isFrozen` reader), the crit flag that fed `classify`, and
 * the loot landing cue are wired now. The guards that keep them wired are
 * `test/client/gameplay/PoiseWiring.guard.test.ts` and
 * `test/client/gameplay/DeadWiring.guard.test.ts`; where a chain could still
 * be severed silently, the reason it must not be is written below next to it.
 *
 * Nothing here is speculative except where marked. The line numbers were read
 * directly; re-check them before applying, since the file has been edited
 * concurrently more than once during this session.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * 1. WALL SLIDE  (`WallSlide.ts`) — ✅ WIRED, 2026-10-02
 *
 * Wired into `PhysicsSystem`. This section is kept because it explains WHY the
 * patch exists and what to check; the code is already in place.
 *
 * Where it went:
 *   - `PhysicsSystem` gained `enableWallSlide` (default true), a
 *     `slideCandidates` map, a reused `slideScratch`, and `applyWallSlide(dt)`.
 *   - `_resolve` calls `recordSlideCandidate` after the existing impulse.
 *   - `update()` calls `applyWallSlide(dt)` as step 3b, after `_detectAndResolve`
 *     and BEFORE the output position map is built, so the slide is part of the
 *     position the caller receives.
 *   - `getDiagnostics` now reports `wallSlideEnabled` and `pendingWallSlides`.
 *
 * Only the DEEPEST contact per body is kept, never a sum: a body wedged into a
 * corner would otherwise be displaced once per plane and ejected sideways.
 *
 * ⚠ INERT WHEN RAPIER IS AUTHORITATIVE — by construction, not by accident.
 * `rapierIsAuthoritative` (PhysicsSystem.ts:403) is
 * `backendMode === 'rapier' && rapierKernel?.isReady()`, and `isReady()` only
 * becomes true after an ASYNC import of `@dimforge/rapier3d-compat`. If that
 * import has not completed or failed, `_detectAndResolve` receives
 * `resolveSolidCollisions = true`, `_resolve` runs, and the legacy path is live.
 * If Rapier IS ready, `_resolve` is never called and `slideCandidates` is never
 * written — so this patch cannot change the Rapier path.
 *
 * ⚠ CHECK `getDiagnostics().backendMode` AND `wallSlideEnabled` before
 * diagnosing a sticky wall again. Note that `RapierPhysicsKernel`'s own header
 * (lines 46-52) calls itself "non-authoritative in milestone 1 — legacy
 * PhysicsSystem remains the active simulation path", which CONTRADICTS the
 * comment in `resolvePhysicsBackendMode` claiming Rapier is the default for
 * current behaviour. Two comments in the same file disagree about which solver
 * runs. The flag exists so a "walls feel sticky" report can be answered with a
 * measurement instead of a guess.
 *
 *
 * 2. INPUT BUFFERING  (`InputBuffer.ts`) — ✅ WIRED, 2026-10-02
 *
 * Wired into `WeaponSystem`, NOT into `InputRouter`. That distinction matters:
 * `InputRouter.isInputBlocked` (InputRouter.ts:634-644) is a 300 ms UI/CONTEXT
 * gate armed by `armInputGate`, and buffering it would replay clicks the player
 * made while a menu or a mode transition was open. The symptom was found there;
 * the fix belongs to the weapon's own recovery.
 *
 * Where it went:
 *   - `fire()`: a press refused by `weaponState.fireCooldown > 0` is pushed to a
 *     per-player buffer instead of being dropped (the reloading branch is
 *     separate and deliberately still drops).
 *   - `update()`: `drainFireBuffer` runs after the per-weapon pass and BEFORE
 *     `tickHeldTrigger`, so a cooldown that expires this frame fires the buffered
 *     press immediately rather than a frame late.
 *   - `resetPlayerState` clears the buffer — a press belongs to the life it was
 *     made in, and firing it on respawn is shooting at something nobody aimed at.
 *   - `fireBufferingEnabled` turns the whole thing off.
 *
 * The buffered shot deliberately does NOT re-latch `triggerConsumed`: the press
 * already happened, and latching again would block the next real click until the
 * player released and pressed again.
 *
 * ⚠ It fires on the CURRENT fire context, not the one from the press — so the
 * shot lands where the player is aiming now. That is the right call for a
 * forgiving game and the wrong one if you want the press to be a promise about a
 * specific target.
 *
 * ⚠ Multiplayer: the shot is sent when it EXECUTES, not when it was pressed, so a
 * buffered shot adds up to ~166 ms of client latency. Server-authoritative, so
 * this is legal — but it is a deliberate trade, not a free win.
 *
 *
 * 3. SUB-FRAME INPUT  (`SubFrameInput.ts`) — PARTIALLY WIRED, 2026-10-02
 *
 * `InputManager` now binds `pointermove` (passive) instead of `mousemove`, which
 * is what makes `getCoalescedEvents()` reachable on the event that arrives at the
 * router. That alone is the functional half.
 *
 * ⚠ NOT CONSUMED YET. `PlayController` still reads `movementX` off the event, so
 * look behaviour today is identical to `mousemove`. To finish it, the look path
 * must accumulate the deltas of every coalesced sample rather than reading one —
 * which is a genuine improvement for fast flicks, but it is the same input path
 * that a smoothing change broke earlier today. Read `PlayController.handlePointerMove`
 * and `getMovementInput` before touching it.
 *
 * Extract per event with:
 *
 *     const sample = subFrameInput.collect(event);
 *     // sample.timestampMs — sub-millisecond, same origin as performance.now()
 *
 * Keep `mousemove` in mind as a fallback path: `getCoalescedEvents` is absent in
 * older Safari and `collect` handles that by falling back to the event itself.
 *
 * ⚠ The rolling-back rule from §3 stands: NO SPRING on the emitted yaw/pitch.
 * That was tried and reverted — the camera lagged the input payload, multiplayer
 * prediction diverged, and reconciliation yanked the player backwards. A spring
 * may smooth anything that only affects the CAMERA, never anything that feeds
 * the input payload. That rule is now written into
 * `PlayController.getMovementInput`.
 *
 *
 * 4. DITHER OCCLUSION  (`DitherOcclusion.ts`) — ⚙ HOOK INSTALLED, DRIVER MISSING
 *
 * Greenfield, not a fix: there is no occlusion fade to replace. Bayer exists in
 * `PS1ShaderSystem.ts:72-103` but as a POST-pass for colour banding, not as an
 * alpha path.
 *
 * `EntityRenderer` now has:
 *   - `enableDitherOcclusion` (default FALSE)
 *   - `EntityRenderer.applyDitherOcclusionHook(material)` — installs the
 *     `onBeforeCompile` injection and the `uOcclusionVisibility` uniform
 *   - `setOcclusionVisibility(entityId, visibility)` — writes that uniform
 *
 * It is applied only in the branch that creates a PER-ENTITY material, because a
 * shared `GltfModelCache` material would fade every mob of that kind at once.
 *
 * With the flag off, nothing changes: no uniform, no discard branch, no
 * recompile. That is deliberate — this is a rendering change with no screenshot
 * to compare against, and it must be possible to land it inert.
 *
 * The injected GLSL evaluates the SAME recursive-doubling Bayer composition that
 * `DitherOcclusion.ts` computes in TypeScript, so the shader and the tested
 * `ditherCoverage` / `ditherKeepsFragment` cannot drift apart. A test pins that
 * the chunk's formula matches the module's.
 *
 * ⚠ WHAT IS STILL MISSING is the decision about WHICH entities occlude. That
 * needs a per-frame raycast from camera to player, a policy for what counts as an
 * occluder (a wall? a rock? a tree trunk? the top of a container?), and a cost
 * budget for N rays. That is a design call, not a hook, so it is not made here.
 * Until it is, `setOcclusionVisibility` has no caller and the flag should stay
 * off.
 *
 *
* ── ALREADY WIRED, for reference ────────────────────────────────────────────
*   Wall slide     `PhysicsSystem.enableWallSlide` / `applyWallSlide`
*   Wall splat     `PhysicsSystem.onWallSplat` — threshold 18 m/s, REPORT only,
*                            it applies no damage and no stun of its own
*   Fire buffering `WeaponSystem.fireBufferingEnabled` / `drainFireBuffer`
*   Sub-frame      `InputManager` binds `pointermove`; see §3 for what is left
*   Frame data     `ActionStateStorage`, kernel-registered, currently unqueried
*   Trauma shake   `phase3-gameplay.ts` → `healthSystem.setImpactSink`
*   Hit flash      same sink, via `hitFlashPort`
*   FOV impulse    `FeelCoordinator`, on kill/finisher
*   Hit dither     `EntityRenderer.enableDitherOcclusion`, installed but off
*   Audio ducking  `systemRegistration.ts` → `setAudioProvider` (retries, so the
*                            construction order of Phase 3 and the audio system
*                            does not matter)
*   Hitstop        `FeelCoordinator.attachHitstop` — WIRED on both the live
*                  boot path and the phase-3 hot-reload branch, and now READ:
*                  `DummyEnemyVisualSync.sync` holds a mob’s frame advance for
*                  as long as `hitstops.isFrozen(denseIndex)` is true. The
*                  storage had been requested and decayed by every heavy hit
*                  with no production caller for `isFrozen` at all — a freeze
*                  nobody consults is a counter, not a hitstop. Locked by
*                  `test/client/gameplay/DeadWiring.guard.test.ts`.
*
* ── WALL SPLAT — what it is and is not ───────────────────────────────────────
*   `PhysicsSystem.tryWallSplat` fires on a DYNAMIC body hitting STATIC geometry
*   above `wallSplatSpeedThreshold` (18 m/s). It reports through
*   `onWallSplat({ entityId, impactSpeed, mass, damage, stunSeconds, normal })`
*   and applies only a REFLECTION — a small restitution on the blocked axis plus
*   tangential friction, never zeroing the velocity.
*
*   It is a REPORT, deliberately. Physics does not own health, damage or stun, and
*   a solver that silently decides what running into a rock costs cannot be
*   retuned without editing the solver. The threshold is high on purpose: a sprint
*   is around 7 m/s, so every form of player locomotion is far below it, and the
*   gap is the whole safety margin.
*
*   Two mobs colliding is explicitly NOT a wall — `a.isStatic === b.isStatic`
*   returns null — because splatting a crowd would stun-lock it.
*
*   ⚠ NOBODY LISTENS YET. `damage` and `stunSeconds` are computed and reported and
*   then dropped. Wiring damage means calling `HealthSystem.applyDamage`, and the
*   decision of WHO takes the damage — the player included — is a gameplay call,
*   not a physics one.
*
*   ⚠ The 18 m/s threshold is a guess with a safety margin, not a tuned value. It
*   has never been observed in play. `getDiagnostics().wallSplatThreshold` reports
*   it.
*
*   ⚠ `COLLISION_MATRIX` (PhysicsSystem.ts:30) has no `environment`↔`environment`
*   pair, so a test with two bodies on that layer passes every assertion without a
*   single collision being tested. The tests in `test/physics/WallSplat.test.ts`
*   use `enemy`/`player` against `environment` for exactly this reason.
*
* ── STILL UNWIRED ────────────────────────────────────────────────────────────
 *   4  dither occlusion     hook installed and INERT (`enableDitherOcclusion`
 *                            defaults off); the occluder policy is missing
 *   3b sub-frame look       see §3
 *   2b buffer CAN_CANCEL    see §6 — the buffer drains on cooldown, not on an
 *                            animation flag. `ActionStateStorage.canCancelNow()`
 *                            now exists and is the answer; nothing asks it yet
 *
 * ── CRIT — WAS structurally unreachable, now reachable through abilities ──
 *
 * Verified 2026-10-03 as unreachable, re-verified as REACHED on 2026-10-10.
 * What was actually wrong is narrower than this section originally claimed:
 * there WAS something to wire up to, it was simply not being passed.
 *
 * `AbilitySystem._applyCrit` has always rolled `CritChance` through the
 * `engineRandom` determinism shim and applied `CritDamage` to the number it
 * hands `health.applyDamage`. The damage was multiplied on every ability hit;
 * the BOOLEAN that said so was computed and discarded, because the function
 * returned a bare `number` and no caller can recover a fact from a product
 * (below a positive chance both branches return the identical `base`).
 *
 * It now returns `{ damage, isCrit }`, all four damage sites forward the flag
 * into `applyDamage`, `HealthImpactSink` carries it as a fifth parameter, and
 * `phase3-gameplay.ts` passes it to `classify` instead of a literal `false`.
 * No new randomness and no new multiplier was introduced — this is a report of
 * a draw that already happened, so neither balance nor authority moved.
 *
 * WHAT THAT UNBLOCKS — all four were permanently dead before:
 *   - `bulletTime` / `triggerBulletTime()` — gated on `isCrit && isKill`, so a
 *     crit that ends the mob now fires the slow motion.
 *   - `spawnHitSplat()` — gated on `isCrit`, so a non-killing crit leaves a mark.
 *   - hitstop 5 ticks (`ticksForImpactKind(Crit)`) — now reachable.
 *   - poise cost 34 (`POISE_COST_PER_KIND[2]`) — now reachable, so the
 *     "100 poise ... folds to a crit" sentence in FeelCoordinator describes
 *     behaviour rather than aspiration.
 *
 * WHAT IS STILL NOT WIRED, and why it is deliberately left open: WEAPONS.
 * `WeaponDefinition` (packages/shared-contracts/src/gameplay/weapons.ts:36-77)
 * has no `critChance` and no `critMultiplier` across all 30 presets — damage is
 * flat `definition.damage * pellets` — and `WeaponSystem.HitEvent` has no
 * `isCrit` either, so a bullet reaching this sink is never a crit while an
 * ability sometimes is. That asymmetry already existed in the DAMAGE and now
 * shows in the feel to match it.
 *
 * Closing the weapon half is still a gameplay and netcode decision: it means
 * deciding the base chance, the multiplier, and whether the SERVER rolls it.
 * `getAuthoritativeWeaponRule()` is what the server range/damage-tests against
 * and it carries a flat `damage`; a client-side roll that changes the NUMBER
 * would desync every authoritative hit in multiplayer. Rolling it on the client
 * for FEEL ONLY is safe — presentation no other peer sees — but a crit that does
 * not actually crit is worse than no crit at all, so the decision stands.
 *
* ── NOT STARTED ─────────────────────────────────────────────────────────────
*   5  weapon trails   `WeaponTrail` is complete and tested, but needs a weapon
*                      animation to supply tip/base positions. There is no
*                      animation state machine in the melee path, which is §6.
*   3b entity flash    done — see HitFlash.ts
 *   15 frame data      DONE 2026-10-03 — `1-kernel/core/kernel/ActionStateStorage.ts`
 *                      with `FrameFlag`, wired into `SimulationKernel` (field,
 *                      swapDense, setActiveCount) and ~45 tests. It has NO effect
 *                      on the game yet, because nothing queries it. It is the
 *                      prerequisite for §2b: `canCancelNow(denseIndex)` is the
 *                      CAN_CANCEL question the input buffer wants to ask, and it
 *                      is now answerable the moment the melee path starts
 *                      writing frame data.
 *
 * ── CONCURRENTLY EDITED — DO NOT TOUCH BLINDLY ──────────────────────────────
 *   `2-systems/render/cinematic/FlythroughCameraSystem.ts` changed under me twice
 *   during this session and gained 229 lines. A `SWARM_STEPS` declaration was
 *   added here and is still in use at `buildExtras`. An unrelated `field.heightAt`
 *   compile error appeared and was fixed by someone else mid-session. Verify
 *   before editing.
 *
* ── TOOLING CAVEAT ───────────────────────────────────────────────────────────
*   `Bash`, `Grep` and `Glob` were ALL non-functional for this session (`Grep` and
*   `Glob` fail with "ripgrep extraction failed with code 5" on every call;
*   `Bash` is denied by policy), so nothing written here was compiled or run
*   until the owner executed it. Every line number in this document was read
*   directly, but the absence of a keyword sweep means "not mentioned here"
*   means "not observed", not "not present".
*
* ── TEST COUNTS AT LAST KNOWN STATE ───────────────────────────────────────────
*   FeelLayer.test.ts              — coordinator, shake, FOV, flash, trails
*   FeelLayerMath.test.ts          — wall slide, buffer, sub-frame, dither
*   ActionStateStorage.test.ts     — frame data
*   WallSplat.test.ts              — wall splat
*   All four import through `@engine/*` aliases or relative paths under
*   `test/`, never `../../client/src`, which does not resolve under the vitest
 *   alias map.
 */