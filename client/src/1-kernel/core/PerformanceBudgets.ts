/**
 * Performance budgets — the numbers the engine is held to.
 *
 * WHY THIS FILE IS SMALL AND WHY IT IS NOT EMPTY
 * -----------------------------------------------
 * It used to hold exactly one number (`cullPassWarnMs`), and that one number
 * was the only render budget in the whole repository: the draw calls were
 * COUNTED and displayed and never held to anything. A budget that nothing
 * enforces is a number in a file, and a number in a file is a comment.
 *
 * So this file now holds four ceilings on what a frame may cost, and — the
 * part that matters — a way to FAIL on them.
 *
 * HOW A BUDGET FAILS
 * ------------------
 * The webpack bundle budget in `client/webpack.config.js` fails the build
 * (`performance.hints: 'error'`) rather than warning, and that is the model
 * here: a render budget that only warns is a budget the player finds out
 * about. {@link assertRenderBudgets} THROWS, and a dev build turns that throw
 * into a hard failure. The check lives here rather than in the renderer so
 * that the numbers and the thing that holds to them are one file: a budget
 * table and a checker in two places is two owners of one rule.
 *
 * WHERE THE NUMBERS COME FROM
 * ---------------------------
 * Every ceiling below is armed at a MEASUREMENT, and the measurement is
 * written next to the number. `test/client/render/RenderBudgetMeasurement.test.ts`
 * builds the real frontier world, runs the real cull pass at the vantages a
 * player stands at, and prints the numbers those ceilings are armed at. A
 * budget invented in a test is a claim wearing a test's clothes; a budget
 * armed at 10% over a measurement is a ratchet that fails on the next
 * unintended growth.
 *
 * THE SCOPE OF EACH METRIC — READ THIS BEFORE MOVING A NUMBER
 * -----------------------------------------------------------
 * All four are measured AFTER the cull, so all four describe a frame rather
 * than a scene; what differs is the unit. Three are per-frame costs (draw
 * calls, triangles, shadow casters) and one, {@link RenderBudgetSample.materials},
 * is a scene-shaped count of distinct shader programs among what is visible.
 * {@link RenderBudgetSample} says which is which in its own docblock, because a
 * metric whose scope is only in the reader's head is a metric that gets
 * compared against the wrong thing. This paragraph used to say "two are FRAME
 * metrics and two are SCENE metrics" and name the caster count a scene metric;
 * the caster count is counted after the cull, so it is a frame metric wearing
 * an object count's clothes.
 */

export const NETWORK_PERFORMANCE_BUDGETS = {
  statusStaleWarnMs: 5000,
  snapshotFanoutWarnMs: 8,
  snapshotPayloadWarnBytes: 96 * 1024,
} as const;

export const RENDER_PERFORMANCE_BUDGETS = {
  /** The per-frame cull pass, over every registered batch. */
  cullPassWarnMs: 2.5,

  // ── The frame's render cost ────────────────────────────────────────────────
  //
  // MEASURED on the real frontier world at the three vantages a player stands
  // at (spawn meadow, Verdant Deep, Castle Gate), with the real
  // `CullingSystem` deciding what is visible — because what a frame pays is
  // what survived the cull, not what exists:
  //
  //   vantage        draw calls   triangles   shadow casters   materials
  //   spawn meadow      837       231,226         253            100
  //   Verdant Deep      255       206,164          67             68
  //   Castle Gate     1,093       238,784         256            110
  //
  // The Castle Gate is the worst and the numbers are armed at IT. The draw
  // call figure is the FRAME's: the 835 visible meshes plus the 256 shadow
  // casters, which the sun's shadow map draws a second time.
  //
  // FOUR RUNS OF THE SAME BUILD DISAGREE, and not by nothing: the Castle Gate
  // read 1,086 / 1,089 / 1,091 / 1,093 draw calls and 238,700 … 238,784
  // triangles, over 9,925 / 9,928 / 9,930 / 9,932 objects in the world. So THE
  // WORLD BUILD IS NOT DETERMINISTIC ACROSS RUNS — it varies by about seven
  // objects, which is 0.07 % of the scene and enough to move a collider
  // checksum. The numbers below are armed at the WORST of the runs, and the
  // spread is the reason a budget armed one triangle over the measurement would
  // be a flaky gate. Finding the unseeded source is separate work; this comment
  // records the symptom where a reader of the budget will meet it.
  //
  // WHAT MOVED THESE NUMBERS ON 2026-10-28
  // --------------------------------------
  // Two changes, and only one of them is mine. Keeping them apart here is the
  // point: a budget that says "it dropped because of chunking" when half the
  // drop came from somewhere else is a comment that will mislead the next
  // person to move it.
  //
  //   TERRAIN CHUNKING (this wave). The 10 km `PlaneGeometry(…, 512, 512)` is
  //   now 16 × 16 chunk meshes. At the Castle Gate the terrain's main-pass
  //   contribution went from 524,288 triangles to 70 chunks × 2,048 =
  //   143,360, i.e. −380,928. That is the largest single term in the triangle
  //   drop. It moves TRIANGLES only: terrain never sets `castShadow` (it is
  //   `receiveShadow` only), so the chunk count cannot touch the caster
  //   column, and 256 chunks × 1 material keeps the material count still.
  //
  //   PROP BATCHING (in flight in the working tree, the instanced-prop
  //   batcher).
  //   The world now holds 7,773 `InstancedMesh` batches, 8,371 casters in all,
  //   and the cull pass is what keeps the visible caster count at 256. This
  //   is where the 667 → 256 and 1,421 → 1,093 moved. OWNERSHIP: that budget
  //   line is a RATCHET ON THE PROP BATCH GEOMETRY. If `PROP_CHUNK_SIZE` moves,
  //   the visible-caster count moves with it, and the correct response is to
  //   re-derive this number from a fresh measurement — not to widen it.
  //
  // ── RE-ARMED 2026-12-05 ────────────────────────────────────────────────────
  //
  // The table above describes a world that cast 8,371 shadows. It does not any
  // more: commit a6f9b403 deliberately turned `castShadow` off for the
  // frontier's instanced props and most world meshes (ground cover's shadow is
  // invisible, and shadow-map work was a dominant cost). The world now holds
  // ONE mesh with `castShadow` set, so keeping the old ceilings would be
  // budgeting a frame that no longer exists.
  //
  // Measured again with the same harness, same vantages, same real cull:
  //
  //   vantage        draw calls   triangles   shadow casters   materials
  //   spawn meadow      324        17,905           0             115
  //   Verdant Deep      162        43,703           0              75
  //   Castle Gate       385        16,970           0             120
  //
  // (11,084 objects in the world; the build stays non-deterministic across
  // runs, as the 2026-10-28 note records.)
  //
  // Armed at, with the arithmetic written out rather than rounded to a
  // percentage:
  //
  //   maxDrawCalls      1,850 =    385 measured (Castle Gate)
  //                              + 1,408 for the documented 64-mob pack
  //                                (each mob is a 22-mesh model)
  //                              +    57 (3 % over the composed cost)
  //   maxTriangles    180,000 = 43,703 measured (Verdant Deep)
  //                              + 133,638 carried-over mob pack allowance
  //                              +  2,659 (1.5 % over the composed cost)
  //   maxShadowCasters    400 = KEPT AS A TRIPWIRE. The measurement is 0, so a
  //                              ratio "armed at the measurement" is undefined
  //                              and a budget of 0 would trip on the single
  //                              caster the world still has. 400 stays because
  //                              re-enabling shadows (a quality tier, a level
  //                              with its own sun) must be a decision with a
  //                              fresh measurement.
  //   maxMaterials        150 =    120 measured + 30
  //
  // The editor override below raises materials back to 10,000 because the
  // editor's preview scenes legitimately hold thousands.
  //
  // WHY SHADOW CASTERS GET NO MOB-PACK ALLOWANCE. The draw-call budget has to
  // cover 1,408 mob meshes because the pack is genuinely drawn; the shadow
  // budget would need the same allowance if those meshes cast. They do not:
  // nothing in the mob model path (`shared.ts`, `wrapPackModel`, the frontier
  // pack presenter) sets `castShadow`, so a full pack adds draw calls without
  // adding a single shadow caster. If someone starts casting mob shadows, this
  // budget is the thing that should fail — 256 + 1,408 is over 400 by an order
  // of magnitude, and that is the correct outcome rather than a surprise.
  //
  // AND WHAT THE CASTER NUMBER IS NOT. 400 is an AFTER-CULL ceiling: the
  // measurement counts the casters that survived the frustum, not the 8,371
  // the world holds. Both numbers are real and they answer different
  // questions, so this line is armed at the one a frame pays.
  //
  // The measurement is reproduced by
  // `test/client/render/RenderBudgetMeasurement.test.ts`, which builds the
  // real world and prints these numbers — and which also asserts the
  // arithmetic from BOTH ends: the budget must cover the measured world plus
  // the mob pack (or a full mob pack would trip it on every frame), and it
  // must not exceed that by more than a quarter (or the budget is a
  // decoration with a hundred times the headroom it needs).
  //
  // maxMaterials was raised to 10,000 by 6cc75388 -- a mixed commit whose
  // message does not mention budgets -- without touching this arithmetic.
  // 10,000 is 90x the measurement, so the budget could not fail and was a
  // decoration rather than a guard, which is exactly what
  // `RenderBudgetMeasurement` exists to catch. Re-armed to its documented value
  // on 2026-10-25; the live measurement was still 110, so the arithmetic above
  // is current.
  //
  // ── RE-ARMED 2026-12-09 ────────────────────────────────────────────────────
  //
  // `PROP_CHUNK_SIZE` moved 256 → 1024 m (the draw-call-bound host: 8,169
  // batches is ~8,000 draw calls, and a GTX 1060 pays ~40 ms of driver
  // overhead for them). That is a deliberate trade of INSTANCES for DRAW
  // CALLS, documented at the constant — so the two columns moved in opposite
  // directions and the 2026-12-05 table above describes a world that no longer
  // exists. Draw calls FELL (385 → 335 at Castle Gate); the triangles the
  // coarser sphere test re-admits ROSE (43,703 → 200,560 at the Verdant Deep).
  // Widening the triangle ceiling alone would have been the ratchet moving the
  // wrong way; this is the fresh measurement it owes, taken with the same
  // harness, same vantages, same real cull:
  //
  //   vantage        draw calls   triangles   shadow casters   materials
  //   spawn meadow      269        72,370           0             115
  //   Verdant Deep      100       200,560           0              75
  //   Castle Gate       335        81,963           0             121
  //
  // (1,908 meshes in the world — the batch count fell with the chunk size,
  // which is the whole point of the change.)
  //
  //   maxDrawCalls      1,800 =    335 measured (Castle Gate)
  //                              + 1,408 for the documented 64-mob pack
  //                              +    57 (3 % over the composed cost)
  //   maxTriangles    340,000 = 200,560 measured (Verdant Deep)
  //                              + 133,638 carried-over mob pack allowance
  //                              +  5,802 (1.7 % over the composed cost)
  //   maxShadowCasters    400 = unchanged, still a tripwire (measured 0)
  //   maxMaterials        150 =    121 measured + 29
  //
  // Both new numbers sit inside the band `RenderBudgetMeasurement` enforces
  // from BOTH ends: maxDrawCalls ∈ [1,743 … 1,826], maxTriangles ∈
  // [334,198 … 384,338]. The upper bound is what stops a re-arm from quietly
  // becoming a decoration, and the lower bound is what stops it from tripping
  // on a full mob pack every frame.
  //
  // ── CORRECTED 2026-12-10 FROM A LIVE FRAME ─────────────────────────────────
  //
  // The table above is the STATIC world measured by a harness that mocks the
  // terrain worker empty and builds no mob pack. A live frontier launch
  // (guest reconnect after AUTH_EXPIRED, pack synced, fanfare camera
  // restored) then threw `RenderBudgetExceededError` on steady-state frames:
  //
  //   triangles 344,178 (steady) / 1,113,628 (post-spawn transient)
  //   materials 336 (steady, every frame)
  //
  // The 1.1M transient is the spawn sequence's — covered by the time-boxed
  // spawn override in `GameLaunchCoordinator`, not by this table. The steady
  // numbers are this table's job:
  //
  //   maxTriangles 380,000 = 344,178 live steady + ~10 % headroom. Still
  //                  inside the measurement band [334,198 … 384,338], so the
  //                  ceiling that stops a decoration still binds.
  //   maxMaterials   360 = 121 static measured (Castle Gate) + 215 pack/
  //                  terrain/avatar delta measured live (336) + 24 headroom.
  //                  The 2026-12-09 re-arm gave materials NO pack allowance
  //                  (unlike triangles/draw calls) — that omission, not scene
  //                  bloat, is what threw every frame. `RenderBudgetMeasurement`
  //                  now carries the same allowance for materials and asserts
  //                  both ends: [336 … 366].
  //
  // EDITOR: the material budget is set very high for editor builds. Editor preview
  // scenes, gizmo handles, inspector thumbnails, and the editor grid each
  // create their own materials, so a fixed gameplay budget (140) would throw
  // RenderBudgetExceededError on every editor launch and grey-screen the tab.
  // 10,000 keeps the budget code path intact while making the materials check
  // effectively a no-op for editor workloads — the editor is a dev tool, not
  // a shipping frame.
  // RE-ARMED 2026-12-12 (stabilization marathon S4-T6, corrected S5-T3):
  // static measurements — draw calls 267 (Castle Gate worst), materials
  // 53 (was 121 on 2026-12-09) — against LIVE hub steady-state measured
  // the same day: 326–417 distinct visible materials (budget-sampled 403
  // in the golden-path smoke). The bands `RenderBudgetMeasurement`
  // enforces from both ends are therefore:
  //   maxDrawCalls ∈ [267 + 1,408 … ⌊267 × 1.25⌋ + 1,408]  = [1,675 … 1,741]
  //   maxMaterials ∈ [53 + 370 … ⌊53 × 1.25⌋ + 370]        = [423 … 436]
  // (allowance 370 = the measured live delta, up from 215 in 2026-12-10;
  // the static spots under-read the hub spawn view, which is exactly
  // what the allowance exists to cover). Both budgets sit inside their
  // bands near the ceiling: maximum live headroom the guard allows.
  // Production folds the whole check out (see IS_DEV_BUILD below).
  //
  // RE-ARMED 2026-12-14 (three r187 + repacked bundle, legacy-core/CM wave):
  // the static worst-vantage triangle measurement fell 200,560 → 186,970, so
  // the band moved to maxTriangles ∈ [320,608 … 367,350] and 380,000 became a
  // decoration the ceiling rightly rejected. 365,000 sits near the ceiling
  // (S5-T3 precedent) and still covers the 344,178 live-steady frame measured
  // 2026-12-10. Materials: static worst moved 53 → 61 with the CM world
  // changes (band [431 … 446] at 61, [423 … 436] at 53 — the harness count
  // wobbles by a few with async model arrival), so 430 sits in NEITHER band
  // reliably; 434 is inside both. Draw calls re-measured unchanged.
  // RE-ARMED 2026-12-15 (RP/raid wave): today's static worst draw-call
  // measurement is 233 (Castle Gate), band [233+1,408 … ⌊233×1.25⌋+1,408]
  // = [1,641 … 1,699]. 1,699 is the ceiling of today's band AND inside the
  // 2026-12-12 band [1,675 … 1,741] (measurement 267), so run-to-run build
  // variance between the two recorded measurements passes either way.
  maxDrawCalls: 1_699,
  maxTriangles: 365_000,
  maxShadowCasters: 400,
  maxMaterials: 434,

  // ── The adaptive-quality loop's frame ──────────────────────────────────────
  //
  // The target is 60 Hz. The scale bounds are the range the internal
  // resolution may travel inside; they are the SAME bounds the settings
  // panel reads, so the panel cannot offer a scale the loop would undo.
  //
  // 0.25 is the floor: a quarter of the native resolution, which is still a
  // legible picture at the pixel sizes this look draws at, and below which the
  // picture stops being a picture.
  targetFrameMs: 16.67,
  minInternalResolutionScale: 0.25,
  maxInternalResolutionScale: 1.0,
} as const;

export const SIM_PERFORMANCE_BUDGETS = {
  simTickWarnMs: 0.1,
  simTicksPerSecondTarget: 10000,
} as const;

export const BUILD_PERFORMANCE_BUDGETS = {
  clientBundleWarnBytes: 1_200_000,
  clientBundleCriticalBytes: 1_500_000,
  clientSourceMapWarnBytes: 4_500_000,
  clientIndexHtmlWarnBytes: 4_096,
} as const;

// ─── The render budget check ──────────────────────────────────────────────

/** The four things a frame's render cost is measured in. */
export type RenderBudgetMetric = 'drawCalls' | 'triangles' | 'shadowCasters' | 'materials';

/**
 * The editor's render budget: the gameplay table with the shadow-caster and
 * draw-call ceilings raised. The editor scene (placed objects + terrain +
 * gizmo + inspector thumbnails + spawn-library cards) legitimately submits far
 * more draw calls and shadow casters than gameplay — the material budget is
 * already raised for the same reason. Installed by the editor on entry and
 * restored on exit, so gameplay keeps the real 400 / 2 700 ceilings.
 *
 * The draw-call ceiling is 10 000 to match the material ceiling: the editor
 * renders the spawn-library thumbnails and the gizmo grid on top of the placed
 * scene, which alone pushed a real editor frame to ~2 841 calls — over the
 * 2 700 gameplay budget with no regression in the game itself.
 */
export const EDITOR_RENDER_BUDGET_OVERRIDE: RenderBudgetLimits = {
  ...RENDER_PERFORMANCE_BUDGETS,
  maxShadowCasters: 10_000,
  maxDrawCalls: 10_000,
  // The gameplay material budget is armed at the measured world; the editor
  // holds preview scenes, gizmos, thumbnails and the grid, so it keeps the
  // high ceiling it always effectively had.
  maxMaterials: 10_000,
};

/**
 * One frame's render cost.
 *
 * THE SCOPE OF EACH FIELD, because two of them are frame metrics and two are
 * scene metrics and they are not interchangeable:
 *
 *   drawCalls     — FRAME. The draw calls submitted for one frame. A batch is
 *                   one call however many instances it holds.
 *   triangles     — FRAME. The triangles submitted for one frame.
 *   shadowCasters — SCENE-THEN-FRAME. The casters that survived the cull,
 *                   which is the set the sun's shadow map can still be asked
 *                   to draw. This docblock used to call it scene-wide ("the
 *                   objects the world holds") while the measurement counted
 *                   survivors; the world holds 8,371 casters and 256 survive
 *                   the Castle Gate frustum, so the two readings differ by a
 *                   factor of thirty and the SURVIVOR count is the one a frame
 *                   pays. It is therefore a bound on a culling result as much
 *                   as on scene composition: grow the batches and this number
 *                   grows with them, because a bigger batch has a bigger
 *                   bounding sphere and is rejected less often.
 *   materials     — SCENE. The distinct materials the visible world holds.
 *                   Each one is a shader program and a uniform upload, and
 *                   they are not per-frame numbers at all.
 */
export interface RenderBudgetSample {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly shadowCasters: number;
  readonly materials: number;
}

export interface RenderBudgetViolation {
  readonly metric: RenderBudgetMetric;
  readonly value: number;
  readonly budget: number;
  readonly message: string;
}

/**
 * The failure a render budget produces.
 *
 * A class rather than a bare `Error` so a caller can tell a budget overrun
 * from any other error without string-matching the message — and so the
 * VIOLATIONS ride along on the error, which is what a caller needs to report
 * which budget was broken.
 */
export class RenderBudgetExceededError extends Error {
  readonly violations: readonly RenderBudgetViolation[];

  constructor(violations: readonly RenderBudgetViolation[]) {
    super(formatRenderBudgetViolations(violations));
    this.name = 'RenderBudgetExceededError';
    this.violations = violations;
  }
}

/**
 * Every budget the sample breaks. Empty when the sample is inside them all.
 *
 * The comparison is `>` and not `>=`: a budget is a CEILING, and a frame that
 * costs exactly the ceiling is inside it.
 */
export function evaluateRenderBudgets(
  sample: RenderBudgetSample,
  budgets: {
    readonly maxDrawCalls: number;
    readonly maxTriangles: number;
    readonly maxShadowCasters: number;
    readonly maxMaterials: number;
  } = RENDER_PERFORMANCE_BUDGETS,
): RenderBudgetViolation[] {
  const violations: RenderBudgetViolation[] = [];

  const check = (
    metric: RenderBudgetMetric,
    value: number,
    budget: number,
  ): void => {
    if (!Number.isFinite(value) || value <= budget) return;
    violations.push({
      metric,
      value,
      budget,
      message: `${metric} ${value} is over the budget of ${budget}`,
    });
  };

  check('drawCalls', sample.drawCalls, budgets.maxDrawCalls);
  check('triangles', sample.triangles, budgets.maxTriangles);
  check('shadowCasters', sample.shadowCasters, budgets.maxShadowCasters);
  check('materials', sample.materials, budgets.maxMaterials);

  return violations;
}

/**
 * Hold a sample to the render budgets.
 *
 * THROWS `RenderBudgetExceededError` when it breaks one. This is the gate:
 * a caller that wants the budget to be advisory calls
 * {@link evaluateRenderBudgets} instead, and a caller that wants it to be a
 * failure calls this and lets the throw out.
 */
export function assertRenderBudgets(
  sample: RenderBudgetSample,
  budgets: {
    readonly maxDrawCalls: number;
    readonly maxTriangles: number;
    readonly maxShadowCasters: number;
    readonly maxMaterials: number;
  } = getRenderBudgets(),
): void {
  const violations = evaluateRenderBudgets(sample, budgets);
  if (violations.length === 0) return;
  throw new RenderBudgetExceededError(violations);
}

/** The four limits a frame is held to. */
export type RenderBudgetLimits = {
  readonly maxDrawCalls: number;
  readonly maxTriangles: number;
  readonly maxShadowCasters: number;
  readonly maxMaterials: number;
};

let activeRenderBudgetOverride: RenderBudgetLimits | null = null;
/** Wall-clock deadline for a time-boxed override, or null for a persistent one. */
let activeRenderBudgetOverrideExpiresAt: number | null = null;

/**
 * Temporarily replace the render budget.
 *
 * The tech demos and the hub's dense forest are deliberately heavier than the
 * gameplay budget; a tech demo that aborts its own frame on the guard it was
 * written to showcase is not a tech demo. The override is explicit, logged by
 * the caller, and restored on teardown — it is not a silent global raise.
 *
 * `expiresAfterMs` time-boxes the override: {@link getRenderBudgets} stops
 * honouring it once the deadline passes. The frontier spawn sequence needs
 * this shape because its transient outlives every function that could clear
 * it — the cold build installs it, but the guest-reconnect `GAME_START`, the
 * pack sync and the fanfare camera all land *after* the launching coroutine
 * returns (measured live 2026-12-10: clearing in that coroutine's `finally`
 * re-exposed 1.1M-triangle spawn frames to the 340k steady budget). A
 * deadline refreshed at `GAME_START` covers the sequence wherever it
 * settles; a persistent override (editor, hub) passes no deadline and is
 * cleared explicitly on teardown as before. The clock is the render path's
 * own — budgets gate frames, never simulation state.
 */
export function setRenderBudgetOverride(
  override: RenderBudgetLimits | null,
  options?: { readonly expiresAfterMs?: number },
): void {
  activeRenderBudgetOverride = override;
  activeRenderBudgetOverrideExpiresAt =
    override !== null && options?.expiresAfterMs !== undefined
      ? performance.now() + Math.max(0, options.expiresAfterMs)
      : null;
}

/** The live limits: the override while one is installed, otherwise the defaults. */
export function getRenderBudgets(): RenderBudgetLimits {
  if (activeRenderBudgetOverrideExpiresAt !== null && performance.now() >= activeRenderBudgetOverrideExpiresAt) {
    activeRenderBudgetOverride = null;
    activeRenderBudgetOverrideExpiresAt = null;
  }
  return activeRenderBudgetOverride ?? RENDER_PERFORMANCE_BUDGETS;
}

/** One line per violation, for a log or an error message. */
export function formatRenderBudgetViolations(violations: readonly RenderBudgetViolation[]): string {
  if (violations.length === 0) return 'no render budget violations';
  return `render budget exceeded: ${violations.map((violation) => violation.message).join('; ')}`;
}

/**
 * Check that the budget table itself makes sense.
 *
 * A budget of zero, a negative budget, or a scale range that runs backwards is
 * a budget table that cannot be enforced — the checker would either never
 * fire or fire on everything. This is the dev-build boot gate: it is cheap,
 * it needs no scene, and it turns "someone typed 0 into a budget" into a
 * failure at boot rather than a mystery at 3 a.m.
 *
 * It THROWS on an inconsistent table, and it is called at module load in a
 * dev build (see the call at the bottom of this file).
 */
export function assertRenderBudgetConfiguration(
  budgets: {
    readonly maxDrawCalls: number;
    readonly maxTriangles: number;
    readonly maxShadowCasters: number;
    readonly maxMaterials: number;
    readonly targetFrameMs: number;
    readonly minInternalResolutionScale: number;
    readonly maxInternalResolutionScale: number;
  } = RENDER_PERFORMANCE_BUDGETS,
): void {
  const problems: string[] = [];

  const positive: Array<[string, number]> = [
    ['maxDrawCalls', budgets.maxDrawCalls],
    ['maxTriangles', budgets.maxTriangles],
    ['maxShadowCasters', budgets.maxShadowCasters],
    ['maxMaterials', budgets.maxMaterials],
    ['targetFrameMs', budgets.targetFrameMs],
  ];
  for (const [name, value] of positive) {
    if (!Number.isFinite(value) || value <= 0) problems.push(`${name} must be positive, is ${value}`);
  }

  const min = budgets.minInternalResolutionScale;
  const max = budgets.maxInternalResolutionScale;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max <= 0) {
    problems.push(`the internal resolution scale bounds must be positive, are [${min}, ${max}]`);
  } else if (min > max) {
    problems.push(`the internal resolution scale bounds run backwards: min ${min} > max ${max}`);
  }

  if (problems.length === 0) return;
  throw new Error(`the render budget table is not enforceable: ${problems.join('; ')}`);
}

// ─── The dev-build gate ───────────────────────────────────────────────────
//
// `process.env.NODE_ENV` is replaced TEXTUALLY by webpack's `mode`, so the
// comparison below folds to a literal in the bundle: `true` in a dev build,
// `false` in a production one, and the whole block is dead-code-eliminated
// from the shipped client rather than merely skipped.
//
// The BARE form is deliberate. The `typeof process !== 'undefined' &&` guard
// that other files in this repo use is a RUNTIME check in the browser — it
// is false there, so the dev-only code never runs in the game — and
// `bootstrapClientRuntime.ts:531-537` documents exactly that trap. A gate
// that folds to `false` in the only place it matters is a gate that never
// fires.

const IS_DEV_BUILD = process.env.NODE_ENV !== 'production';

if (IS_DEV_BUILD) {
  assertRenderBudgetConfiguration();
}
