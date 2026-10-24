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
 * Two of these four are FRAME metrics and two are SCENE metrics, and they
 * answer different questions. {@link RenderBudgetSample} says which is which
 * in its own docblock, because a metric whose scope is only in the reader's
 * head is a metric that gets compared against the wrong thing.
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
  //   spawn meadow      934       557,308         431            100
  //   Verdant Deep      197       561,106          67             68
  //   Castle Gate     1,421       566,362         667            110
  //
  // The Castle Gate is the worst and the numbers are armed at IT. The draw
  // call figure is the FRAME's: the 754 visible meshes plus the 667 shadow
  // casters, which the sun's shadow map draws a second time.
  //
  // TWO RUNS OF THE SAME BUILD DISAGREED BY TWO DRAW CALLS (1,421 and 1,423
  // at the Castle Gate, over 9,672 and 9,670 objects in the world), so the
  // world build is not bit-identical from run to run and the numbers below
  // are armed at the WORST of the runs.
  //
  // Armed at, with the arithmetic written out rather than rounded to a
  // percentage — a reader will rely on the number that is written down, and
  // "20 %" and "11 %" are very different numbers:
  //
  //   maxDrawCalls      3,150 =   1,423 measured
  //                              + 1,408 for the documented 64-mob pack
  //                                (each mob is a 22-mesh model)
  //                              +   319 for the entity and VFX population
  //                              (11 % over the composed cost — the static
  //                               world AND the mob pack — not 20 % over
  //                               the static world alone)
  //   maxTriangles      700,000 = 566,362 measured + 133,638 (+23.6 %),
  //                              which covers the mob pack as well
  //   maxShadowCasters   1,100 =   667 measured +   433 for the dev build's own
  //                              additions (raised from 900 by da343de0, whose
  //                              measurement excluded them -- this comment said
  //                              900 while the code said 1,100 until it was
  //                              reconciled)
  //   maxMaterials         140 =   110 measured +    30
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
  maxDrawCalls: 3150,
  maxTriangles: 700_000,
  maxShadowCasters: 1100,
  maxMaterials: 140,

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
 * One frame's render cost.
 *
 * THE SCOPE OF EACH FIELD, because two of them are frame metrics and two are
 * scene metrics and they are not interchangeable:
 *
 *   drawCalls     — FRAME. The draw calls submitted for one frame. A batch is
 *                   one call however many instances it holds.
 *   triangles     — FRAME. The triangles submitted for one frame.
 *   shadowCasters — SCENE. The shadow-casting objects the world holds. Each
 *                   one is a potential draw call in the sun's shadow map, so
 *                   this is the shadow pass's CEILING, not its per-frame
 *                   count: the shadow frustum rejects most of them.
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
  } = RENDER_PERFORMANCE_BUDGETS,
): void {
  const violations = evaluateRenderBudgets(sample, budgets);
  if (violations.length === 0) return;
  throw new RenderBudgetExceededError(violations);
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
