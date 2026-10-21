# Wave 1 — Team A handover

**Team A shipped the client half of the wave: the simulation clock, the
render budgets, the asset residency, the error boundary, the localisation, the
accessibility, the observability, and — last, because it waits on the clock —
the animation system.**

Read `docs/WAVE_1_MERGE_PASS.md` for the per-merge gate receipts and the
REQUEST ledger. This note is the shape of what changed and what the next
session has to know.

---

## 1. What each worker landed

| Worker | Landed | The defect it closed |
|---|---|---|
| **A1** — fixed-step backbone | `GameLoop.ts` now runs an accumulator; `TickManager` and `TripleBuffer` (which already implemented a correct fixed step + alpha) are WIRED rather than reimplemented; the timestep reaches `RapierPhysicsKernel.step()` and `world.timestep`; Rapier collision groups come from `COLLISION_MATRIX` via a new `CollisionGroups.ts`; the `(physicsSystem as any).wakeUp(entityId)` call through an `any` cast is gone. **The hand-rolled capsule solver stays the single gameplay authority** — it has server parity; Rapier does not. | The simulation was frame-rate dependent: `GameLoop.ts:132-136` clamped dt to 0.1 s with no accumulator, and the two correct implementations sat unused. |
| **A2** — animation system | The last worker of the wave, started only after A1's clock was green. `AnimationComponent` + a per-entity `THREE.AnimationMixer` + cross-fade + a state machine + clip events driving the existing footstep audio; the loader KEEPS `gltf.animations`; the procedural path stays the default for entities with no authored clip; feature-flagged until proven. | There was no animation system at all — the rigs were static, and `GltfModelCache.ts:501` discarded `gltf.animations` on load. |
| **A3** — error boundary | `ErrorBoundary.ts` + `ErrorPanel.ts` + the `bootloader.ts` wiring: catch → **pause the sim** → save state → a player-facing panel with *Retry* / *Return to menu* → **re-throw** so the global handler still fires. The client treats **any non-2xx** from `/api/diagnostics/crash` as a failure. | A client crash was a console line and nothing else. |
| **A4** — localisation | A `StringTable` + `t(key, params)` + a `Locale` type in `0-foundation/foundation/i18n.ts`; the first slice is main menu + settings + HUD, **not** "all strings"; `lang`/`dir` on the document root with `dir="rtl"` support; a lint rule scoped to the extracted panels. | Every string was a literal in the markup, in six places. |
| **A5** — accessibility | `prefers-reduced-motion` now reaches the CAMERA, not just the CSS: the FeelLayer's trauma-shake and the FOV impulse are gated and keep a non-motion colour cue; a colourblind palette on the existing silhouette system; UI scale on the HUD's existing whole-HUD scale; captions for `NPCConversationUI`. Plus the "Adaptive resolution" row A7 asked for. | The reduced-motion setting was CSS-only, and the shake and the FOV impulse never consulted it. |
| **A6** — resource residency | `ResourceManager` is WIRED into the tick (it was constructed at `EngineBootstrapCore.ts:304` with **zero call sites**); `AssetCache` is real (IndexedDB, content-addressed on `contentHash`); a load budget of ~6 concurrent fetches with a per-request timeout, bounded retry and an `AbortController`; ONE failure policy for both loaders; asset bytes reported to the loading screen; a **GPU byte** budget; the per-entity `CanvasTexture` leak closed. | The resource manager was built and never called; the cache was a literal `?v=1` that never invalidated anything; 200 cycled entities leaked 200 × 128² textures. |
| **A7** — adaptive quality | Four render budgets (draw calls, triangles, shadow casters, materials) armed at a measured census of the real frontier world, and a dev build now **FAILS** on them; a bounded adaptive-resolution loop with a deadband, a median window and a settle window; the tier got a reader; `QualityTierController.applyAdaptive()` was **DELETED** rather than wired. | `PerformanceBudgets.ts` was one number, and a fully built `applyAdaptive()` had no call site. |
| **A8** — observability | The analytics consent gate is live: the 271-line `AnalyticsService` that was permanently disabled (`_enabled = false`) now actually ships, **behind the consent**, or it is deleted; a `RuntimeMetricsReporter`; A7's render-budget failure wired into the diagnostics surface (debug panel + hub check). | A fully built telemetry subsystem switched off, indistinguishable from a working feature. |

---

## 2. The three things the next session must know

### 2.1 The simulation clock is A1's, and it is a SIMULATION clock

`TickManager.getSimulationTime()` (`client/src/1-kernel/core/kernel/TickManager.ts:178`)
is the clock. `calculateRenderAlpha()` (`:150`) is the interpolation alpha —
the accumulator's, **not** `estimateWallClockAlpha()` (`:161`), which is a
wall-clock estimate kept for diagnostics and cannot see dropped time.

There is a `wallClock` field in that module. **It is not the simulation
clock.** A clip or an interpolation driven by wall-clock time diverges from
the simulation the moment a frame is dropped, and two clients on the same
tick show different frames.

### 2.2 A7's budget numbers are a CENSUS, not a live frame

The render budgets are armed at a CI-runnable scene census of the real world
(the real `CullingSystem`, three vantages), not at a running frame — there is
no GPU in the build environment. The per-frame numbers the pipeline measures
sit UNDER the census figures, so the budget is an upper bound on submitted
cost. The docblock says so, and the arithmetic is written out rather than
asserted.

The draw-call figure is `3,150 = 1,423 measured + 1,408 (the documented
64-mob pack) + 319 (entity/VFX)`, which is **11 % over the composed cost**
(static world AND mob pack) and +121 % over the static world alone. Two runs
of the same build disagreed by two draw calls (1,421 / 1,423 over ~9,670
objects), so the world build is not bit-identical and the budget is armed at
the WORST run.

### 2.3 Three workers merged each other's branch TREES

A5 (`44cb4401`) and A8 (`178c91de`) each merged A7's branch into their own
so they could compile against the render-budget API. That is against the
wave's rule — *"never merge a branch tree"*, because a tree merge takes the
other branch's newer work with it.

It converged anyway: the lead merged A7's **tip** after both, so the newest
of each wins, and the final tree contains A7's fifth commit (the
`applyAdaptive` deletion and the corrected docblock). **But it cost three
merge passes instead of one**, and a tree merge is still a tree merge. The
next wave should read `docs/WAVE_1_MERGE_PASS.md` §1 before deciding to
merge a tree again.

---

## 3. What is still open on the client

- **A2's animation is feature-flagged.** It is off by default until it has
  been proven in a real frame. Turning it on is a decision, not a default.
- **A7's budgets are a dev-build gate.** In production the budget is
  RECORDED, not enforced. A8 wired the failure into the diagnostics surface
  so the record is visible.
- **A4's first slice is menu + settings + HUD.** Everything else in the
  client still has literal strings. A string table with entries nothing
  renders is a table that lies — so the slice is deliberately narrow.
- **A5's rows are dimmed and disabled when the thing they control is
  absent** (no render pipeline behind a unit test, for instance). A control
  that visibly changes nothing is worse than no control.

---

## 4. The rules this wave added to the client

Three new traps, folded into `AGENTS.md` §3, `docs/AGENT_DOCTRINE.md` §1
("The frame the loop read") and `.kilo/agents/client-render.md`:

1. **A frame-time measurement is a measurement of a MACHINE.** It belongs in
   the render path, never in the update path, and it must never be compared
   against a constant without saying which host produced it.
2. **`renderer.info` is owned by every reader of it.** Borrow it, restore what
   you changed, and never reset the counters.
3. **A feedback loop needs three parts** — a deadband, a median window and a
   settle window — **and each must be proven by a test that fails when the
   part is removed.** Plus: an auto-downgrade of a player-facing setting is
   the silent shape.
