// File: client/src/2-systems/render/cinematic/FlythroughSweep.ts
//
// THE BENCHMARK
// -------------
// A ladder of load configurations, walked automatically, each one measured on
// the GPU rather than on the frame counter, with the results printed at the end.
//
// WHY IT EXISTS
// -------------
// `scripts/stress-test.mjs` does not measure anything — it sleeps for two
// seconds and prints a fabricated result with a 95% pass rate. Whatever the
// engine's real limits are, that script has never found them.
//
// And the obvious replacement is not available: the browser's only clock for
// frame throughput is `requestAnimationFrame`, which is pinned to vsync. A scene
// that could run at 200 fps presents at 30 and reports 30, and "30 fps" is
// therefore indistinguishable between three completely different worlds:
//
//   * GPU-bound    — the GPU is the wall, and it is the only thing worth fixing
//   * CPU-bound    — our own update/render callbacks are the wall
//   * vsync-bound   — the machine is idle and the display is the limit
//
// Those three demand opposite responses, and a frame counter alone cannot tell
// them apart. So the sweep does not measure frames per second. It measures GPU
// milliseconds per frame with `EXT_disjoint_timer_query_webgl2` (see GpuTimer),
// and reports the ceiling that cost implies: `1000 / gpuMs`. That number is
// independent of the display, which is the property the sweep needs and the
// frame counter does not have.
//
// WHAT IT PROVES (AND WHAT IT CANNOT)
// -----------------------------------
// It measures ONE draw call holding a very large mesh, because that is what the
// showcase landscape is. So the sweep answers "how much geometry can the GPU
// swallow in a single submission", and the `draws` column stays at 6 no matter
// how far the ladder is pushed.
//
// That is not the large-world question. The large-world question is about
// streaming, LOD and residency, and it belongs to the terrain chunk pipeline —
// which is built and not yet wired. The sweep is the instrument that will
// measure that work when it lands, and until then its honest secondary finding is
// the `draws` column: a single mesh buys triangle count at a cost the streaming
// path exists to avoid.
//
// MEDIAN, NOT MEAN
// ----------------
// One in-flight timer query means readings arrive a few frames late and are
// correlated with each other. The median is taken over the sample window because
// a mean would be dragged around by the frame where the browser did something
// else entirely — and a benchmark that reports the disturbed frame as the
// result is worse than one that reports nothing.

import {
  MAX_VERTEX_BYTES,
  metresPerVertex,
  type ShowcaseLoadConfig,
} from './ShowcaseLoad';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** Frames to let a configuration settle before sampling. */
const WARMUP_FRAMES = 45;

/** Frames actually sampled per configuration. */
const SAMPLE_FRAMES = 150;

export interface SweepSample {
  readonly triangleCount: number;
  readonly drawCallCount: number;
  /** GPU ms per frame, or -1 when the timer is unavailable. */
  readonly gpuMs: number;
  readonly gpuSupported: boolean;
  readonly gpuReason: string;
  /** Frames per second the GPU cost implies, ignoring vsync. */
  readonly impliedFps: number;
  /** Frames observed during the sample window — the vsync-bound number. */
  readonly observedFps: number;
  /** CPU ms per frame over the same window. */
  readonly cpuMs: number;
  /** `performance.memory` in MB, or -1 where unavailable. */
  readonly heapMB: number;
}

/**
 * A measured rung.
 *
 * The configuration is a NESTED FIELD rather than spread into the result. Two
 * reasons, and the first one is a compiler error: `interface SweepResult<TConfig>
 * extends TConfig` is rejected outright with TS2312 — an interface can only
 * extend a type whose members are statically known, and a type parameter is not
 * one. A type alias with an intersection would compile, but then
 * `console.table` on the results would print a spliced-together shape that no
 * longer corresponds to anything, and a spread of a generic does not prove its
 * members to the compiler anyway.
 *
 * Nesting also keeps `label` unambiguous: the geometry ladder's config has no
 * `label` today, and if it ever grew one, a spread would have two.
 */
export interface SweepResult<TConfig extends object> {
  readonly config: TConfig;
  readonly label: string;
  /**
   * Carried from the RUNG rather than from the config, and normalised to a
   * boolean so the summary does not have to cast.
   *
   * `Shipped` is a property of the rung, not of the settings it applies — a
   * pipeline config has no opinion about whether it is the one the game ships
   * with. Reading it back off the result is also the only way the summary can
   * report headroom for the configuration the player actually runs.
   */
  readonly shipped: boolean;
  readonly triangleCount: number;
  readonly drawCallCount: number;
  readonly medianGpuMs: number;
  readonly impliedFps: number;
  readonly medianCpuMs: number;
  readonly observedFps: number;
  readonly heapMB: number;
  /** Disjointed samples discarded while measuring this rung. */
  readonly discarded: number;
  /** Estimated GPU bytes for this rung's geometry. 0 when not applicable. */
  readonly vertexBytes: number;
  /** Non-empty when the rung was skipped instead of measured. */
  readonly skippedReason: string;
}

/** One rung of a ladder, plus a label to report it under. */
export interface SweepRung<TConfig> {
  readonly label: string;
  readonly config: TConfig;
  /**
   * Refuse the rung if the host's byte estimate exceeds this.
   *
   * Zero means "no limit", which is what every non-geometry ladder wants: the
   * budget exists because a geometry rung can take the GPU out, and a pipeline
   * preset cannot allocate anything the scene did not already own.
   */
  readonly maxBytes?: number;
  /** Marks the configuration the engine actually ships with. */
  readonly shipped?: boolean;
}

export interface FlythroughSweepHost<TConfig> {
  /**
   * Apply this rung's configuration.
   *
   * Synchronous and possibly slow: the geometry ladder rebuilds the heightfield,
   * the mesh and every shot track, and the pipeline ladder rebuilds the offscreen
   * render targets when resolution scaling moves. Both are bracketed by the
   * warmup window so neither is measured.
   */
  applyRung(config: TConfig): void;
  /**
   * Estimated GPU bytes the configuration would allocate, or 0 when that is not
   * meaningful for it.
   */
  estimateRungBytes?(config: TConfig): number;
  /** One reading of the current state. */
  sample(): SweepSample;
}

/**
 * The ladder.
 *
 * Built around the default 12 km field, and the question it is built to answer
 * is "how big can this map actually get" rather than the narrower "how much
 * geometry fits in one mesh". So field size and detail are varied INDEPENDENTLY,
 * and the labels carry metres-per-vertex — that figure, not the triangle count on
 * its own, is what decides whether a large world is affordable.
 *
 * The sequence of rungs is deliberate:
 *
 *   1. empty          — the fixed cost of the pipeline, which nothing else moves
 *   2. the default    — 12 km at 20.5 m/vertex, what the fly-through ships with
 *   3-5. finer detail — same field, more subdivisions: what quality costs
 *   6. instances only — the same triangle count via instancing instead of a mesh
 *   7-8. bigger fields — 24 km at two detail levels: what size costs
 *   9. 49 km held    — the field that does not fit, skipped and reported
 */
const LADDER: ReadonlyArray<Omit<SweepRung<ShowcaseLoadConfig>, 'maxBytes'>> = [
  {
    label: 'floor (near-empty scene)',
    config: { sizeMetres: 12288, segments: 8, rockCount: 0, treeCount: 0, peakMetres: 907 },
  },
  {
    label: '12 km default (20.5 m/vertex)',
    config: { sizeMetres: 12288, segments: 600, rockCount: 9000, treeCount: 2600, peakMetres: 907 },
  },
  {
    label: '12 km, 1.5x detail (13.7 m/vertex)',
    config: { sizeMetres: 12288, segments: 900, rockCount: 9000, treeCount: 2600, peakMetres: 907 },
  },
  {
    label: '12 km, 2x detail (10.2 m/vertex)',
    config: { sizeMetres: 12288, segments: 1200, rockCount: 9000, treeCount: 2600, peakMetres: 907 },
  },
  {
    label: '12 km, 3x detail (6.8 m/vertex)',
    // 6.5 M triangles in ONE draw call. This is the rung the ladder exists to
    // reach: the heaviest configuration that still fits the single-mesh budget,
    // and therefore the closest measurement to "what is this GPU actually worth".
    //
    // It was unreachable before the height field was cached. Generation sampled
    // the noise field five times per vertex, so this rung needed 16 million noise
    // evaluations and the ladder appeared to stop short of the limit rather than
    // declaring it.
    config: { sizeMetres: 12288, segments: 1800, rockCount: 9000, treeCount: 2600, peakMetres: 907 },
  },
  {
    label: 'instances only (60k)',
    config: { sizeMetres: 12288, segments: 600, rockCount: 30000, treeCount: 30000, peakMetres: 907 },
  },
  {
    label: '24 km coarse (41 m/vertex)',
    config: { sizeMetres: 24576, segments: 600, rockCount: 36000, treeCount: 10400, peakMetres: 1814 },
  },
  {
    label: '24 km default detail (20.5 m/vertex)',
    config: { sizeMetres: 24576, segments: 1200, rockCount: 36000, treeCount: 10400, peakMetres: 1814 },
  },
  {
    label: '49 km default detail (20.5 m/vertex)',
    config: { sizeMetres: 49152, segments: 2400, rockCount: 144000, treeCount: 41600, peakMetres: 3628 },
  },
];

/**
 * The geometry ladder, with the byte budget attached.
 *
 * Mapped rather than hand-written onto each rung so the budget is stated in
 * exactly one place. Without a `maxBytes` the sweep skips nothing — which is
 * correct for a ladder that cannot allocate, and fatal for this one.
 */
export const GEOMETRY_RUNGS: ReadonlyArray<SweepRung<ShowcaseLoadConfig>> =
  LADDER.map((rung) => ({ ...rung, maxBytes: MAX_VERTEX_BYTES }));

/**
 * Substitutions applied while a geometry rung is being measured.
 *
 * The "everything off" rung has to measure the pipeline's floor cost, not the
 * floor cost of a 128-triangle plane stretched across twelve kilometres. Run as
 * written, the camera ends up inside a single enormous interpolated triangle and
 * the frame shows bands of stretched vertex colour — which is unreadable as a
 * measurement and looks like a rendering bug rather than a benchmark.
 *
 * A modest grid is substituted so the rung still measures "draw almost nothing",
 * which is the question it exists to answer, without putting the camera inside a
 * quad the size of a county.
 */
export const GEOMETRY_FLOOR_SUBSTITUTE: Partial<ShowcaseLoadConfig> = {
  segments: 128,
};

/** How a geometry rung describes itself in the per-rung log line. */
export function describeGeometryRung(
  config: ShowcaseLoadConfig,
  result: SweepResult<ShowcaseLoadConfig>,
): string {
  return `${(config.sizeMetres / 1000).toFixed(1)} km · ` +
    `${metresPerVertex(config.sizeMetres, config.segments).toFixed(1)} m/vertex · ` +
    `${formatCount(result.triangleCount)} tris · ${result.drawCallCount} draws`;
}

export class FlythroughSweep<TConfig extends object> {
  private readonly host: FlythroughSweepHost<TConfig>;
  private readonly ladder: ReadonlyArray<SweepRung<TConfig>>;
  private readonly describeRung: (config: TConfig, result: SweepResult<TConfig>) => string;

  private running = false;
  private rungIndex = 0;
  private framesInRung = 0;
  private gpuSamples: number[] = [];
  private cpuSamples: number[] = [];
  private framesInWindow = 0;
  private windowStartedAtMs = 0;
  private discardedHere = 0;
  /** Index of the rung currently skipped for exceeding the byte budget, or -1. */
  private skippedIndex = -1;
  private readonly results: SweepResult<TConfig>[] = [];

  constructor(
    host: FlythroughSweepHost<TConfig>,
    ladder: ReadonlyArray<SweepRung<TConfig>>,
    /**
     * How a rung describes itself in its log line.
     *
     * Required rather than defaulted: a generic function as a default value for a
     * type-parameterised parameter is exactly the kind of inference the compiler
     * gets wrong in a way that only shows up at the call site, and every caller
     * knows what its ladder holds anyway.
     */
    describeRung: (config: TConfig, result: SweepResult<TConfig>) => string,
  ) {
    this.host = host;
    this.ladder = ladder;
    this.describeRung = describeRung;
  }

  isRunning(): boolean {
    return this.running;
  }

  getResults(): readonly SweepResult<TConfig>[] {
    return this.results;
  }

  /** Progress through the ladder, 0..1. */
  get progress(): number {
    if (this.ladder.length === 0) return 1;
    return Math.min(1, this.rungIndex / this.ladder.length);
  }

  /** Label of the rung currently being measured, or the last one when done. */
  get currentLabel(): string {
    const rung = this.ladder[Math.min(this.rungIndex, this.ladder.length - 1)];
    return rung === undefined ? 'done' : rung.label;
  }

  /** 1-based index of the rung being measured. */
  get currentRung(): number {
    return Math.min(this.rungIndex + 1, this.ladder.length);
  }

  /** Total rungs in the ladder. */
  get totalRungs(): number {
    return this.ladder.length;
  }

  start(): void {
    this.running = true;
    this.rungIndex = 0;
    this.results.length = 0;
    this.beginRung();

    // Print the whole plan UP FRONT, with what each rung will cost and whether
    // it will run.
    //
    // A benchmark that reveals its plan one rung at a time is indistinguishable
    // from one that has stalled: the heavy rungs take seconds to rebuild, during
    // which nothing is printed. Knowing in advance that four rungs will run and
    // one will be skipped turns a wait into an expectation.
    const skipped: string[] = [];
    const planned: string[] = [];
    for (const rung of this.ladder) {
      const estimate = this.estimateBytes(rung.config);
      const limit = rung.maxBytes ?? 0;
      const willSkip = limit > 0 && estimate > limit;
      if (willSkip) skipped.push(rung.label);
      else planned.push(rung.label);
    }
    getEngineLogger().info('Sweep', `${this.ladder.length} rungs · ${WARMUP_FRAMES} warmup + ${SAMPLE_FRAMES} sampled frames each. ` +
        'GPU timing comes from EXT_disjoint_timer_query_webgl2; without it the sweep still runs ' +
        'but reports a ceiling of -1 and says why.', );
    getEngineLogger().info('Sweep', `will run (${planned.length}): ${planned.join(' → ')}`);
    if (skipped.length > 0) {
      getEngineLogger().warn('Sweep', `will SKIP (${skipped.length}): ${skipped.join(', ')}`);
    }
  }

  cancel(): void {
    if (!this.running) return;
    this.running = false;
    this.gpuSamples = [];
    this.cpuSamples = [];
    getEngineLogger().info('Sweep', 'Cancelled.');
  }

  /**
   * Advance one frame.
   *
   * Called from the camera system's update, so a configuration change and the
   * frame that measures it are separated by exactly the warmup window — no
   * separate timer, no ordering question about when the rebuild landed.
   */
  update(): void {
    if (!this.running) return;

    const rung = this.ladder[this.rungIndex];
    if (rung === undefined) {
      this.finish();
      return;
    }

    this.framesInRung += 1;
    // A skipped rung has no configuration applied and nothing to measure; move
    // straight to the next one rather than burning a warmup window on it.
    if (this.skippedIndex === this.rungIndex) {
      this.recordSkipped(rung);
      this.advance();
      return;
    }
    if (this.framesInRung <= WARMUP_FRAMES) return;

    if (this.framesInRung === WARMUP_FRAMES + 1) {
      this.gpuSamples = [];
      this.cpuSamples = [];
      this.framesInWindow = 0;
      this.discardedHere = 0;
      this.windowStartedAtMs = this.now();
      getEngineLogger().info('Sweep', `${rung.label} — sampling ${SAMPLE_FRAMES} frames`);
    }

    const reading = this.host.sample();
    if (reading.gpuMs > 0) {
      this.gpuSamples.push(reading.gpuMs);
    } else if (reading.gpuSupported) {
      this.discardedHere += 1;
    }
    if (reading.cpuMs > 0) this.cpuSamples.push(reading.cpuMs);
    this.framesInWindow += 1;

    if (this.framesInWindow < SAMPLE_FRAMES) return;
    this.recordRung(rung, reading);
    this.advance();
  }

  /** Move to the next rung, or finish. Both call sites share this. */
  private advance(): void {
    this.rungIndex += 1;
    if (this.rungIndex >= this.ladder.length) {
      this.finish();
      return;
    }
    this.beginRung();
  }

  /**
   * A rung the budget rejected, recorded so the table has no silent gaps.
   *
   * The config is spread onto the result rather than picked apart: the result
   * type extends the rung's own config type, so this works for any ladder and the
   * two shapes cannot drift.
   */
  private recordSkipped(rung: SweepRung<TConfig>): void {
    const bytes = this.estimateBytes(rung.config);
    this.results.push({
      config: rung.config,
      label: rung.label,
      shipped: rung.shipped === true,
      triangleCount: 0,
      drawCallCount: -1,
      medianGpuMs: -1,
      impliedFps: -1,
      medianCpuMs: -1,
      observedFps: -1,
      heapMB: -1,
      discarded: 0,
      vertexBytes: bytes,
      skippedReason: `${(bytes / (1024 * 1024)).toFixed(0)} MB exceeds the budget`,
    });
  }

  private estimateBytes(config: TConfig): number {
    const estimate = this.host.estimateRungBytes?.(config);
    return typeof estimate === 'number' && Number.isFinite(estimate) ? estimate : 0;
  }

  private beginRung(): void {
    const rung = this.ladder[this.rungIndex];
    if (rung === undefined) return;
    this.framesInRung = 0;

    // Pre-flight. Checked before the rebuild, not after, because the failure mode
    // this guards against is an allocation large enough that there is no "after"
    // to observe. A ladder that does not own GPU allocations passes `maxBytes: 0`
    // and is never skipped.
    const limit = rung.maxBytes ?? 0;
    const estimate = this.estimateBytes(rung.config);
    if (limit > 0 && estimate > limit) {
      this.skippedIndex = this.rungIndex;
      getEngineLogger().warn('Sweep', `SKIPPING "${rung.label}": ~${(estimate / (1024 * 1024)).toFixed(0)} MB exceeds the ` +
          `${(limit / (1024 * 1024)).toFixed(0)} MB budget. This is a finding, not an error: a field this ` +
          'size cannot be one draw call, which is what the terrain chunk pipeline exists for.', );
      return;
    }

    this.skippedIndex = -1;
    this.host.applyRung(rung.config);
    // The window clock is opened on the first sampled frame, not here: the rebuild
    // itself costs a few hundred milliseconds and must not be counted as frames.
  }

  private recordRung(rung: SweepRung<TConfig>, last: SweepSample): void {
    const medianGpu = median(this.gpuSamples);
    const elapsedSeconds = Math.max(1e-6, (this.now() - this.windowStartedAtMs) / 1000);
    const result: SweepResult<TConfig> = {
      config: rung.config,
      label: rung.label,
      shipped: rung.shipped === true,
      triangleCount: last.triangleCount,
      drawCallCount: last.drawCallCount,
      medianGpuMs: medianGpu,
      impliedFps: medianGpu > 0 ? 1000 / medianGpu : -1,
      medianCpuMs: median(this.cpuSamples),
      observedFps: this.framesInWindow / elapsedSeconds,
      heapMB: last.heapMB,
      discarded: this.discardedHere,
      vertexBytes: this.estimateBytes(rung.config),
      skippedReason: '',
    };
    this.results.push(result);
    getEngineLogger().info('Sweep', `${rung.label}: ${this.describeRung(rung.config, result)} · ` +
        `GPU ${medianGpu > 0 ? medianGpu.toFixed(2) + ' ms' : 'n/a'} · ` +
        `ceiling ${result.impliedFps > 0 ? result.impliedFps.toFixed(0) + ' fps' : 'n/a'} · ` +
        `CPU ${result.medianCpuMs.toFixed(2)} ms`, );
  }

  private finish(): void {
    if (!this.running) return;
    this.running = false;
    getEngineLogger().info('Sweep', `complete — ${this.results.length} rungs`);
    getEngineLogger().debug('Sweep', 'Rung results', this.results);
    getEngineLogger().info('Sweep', this.summarise());
  }

  /**
   * What the numbers say, in words.
   *
   * Reports DIFFERENCES against the cheapest measured rung rather than
   * absolutes, because every ladder here holds one thing constant on purpose:
   * in the geometry ladder that is the scene, in the pipeline ladder it is the
   * scene AND the effects around it. A cost is only attributable as a delta, and
   * an absolute column invites reading "12 ms" as "this effect costs 12 ms".
   *
   * When no GPU timing landed at all, this says so and stops. Reporting a knee
   * derived from nothing is worse than reporting nothing.
   */
  summarise(): string {
    const measured = this.results.filter((result) => result.medianGpuMs > 0);
    const skipped = this.results.filter((result) => result.skippedReason !== '');

    if (measured.length === 0) {
      return 'No rung produced a GPU timing, so nothing here is a measurement of the engine. ' +
        'The frame counter alone cannot attribute cost — it is pinned to vsync and reports the same ' +
        'number for an empty scene and a loaded one. Check the HUD for why the timer is unavailable.';
    }

    const parts: string[] = [];
    // Cheapest measured rung is the baseline for deltas.
    const baseline = measured.reduce((best, result) => (result.medianGpuMs < best.medianGpuMs ? result : best));
    parts.push(`Cheapest rung: "${baseline.label}" at ${baseline.medianGpuMs.toFixed(2)} ms.`);

    const deltas = measured
      .filter((result) => result !== baseline)
      .map((result) => ({
        result,
        delta: result.medianGpuMs - baseline.medianGpuMs,
      }))
      .sort((a, b) => b.delta - a.delta);
    if (deltas.length > 0) {
      parts.push(
        `Biggest cost against it: ${deltas
          .slice(0, 3)
          .map((entry) => `"${entry.result.label}" +${entry.delta.toFixed(2)} ms`)
          .join(', ')}.`,
      );
    }

    const knee60 = measured.find((result) => result.medianGpuMs > 16.67);
    const knee30 = measured.find((result) => result.medianGpuMs > 33.33);
    parts.push(
      `Knee at ${knee60 ? knee60.label : 'none of these rungs'} for 60 fps; ` +
        `${knee30 ? knee30.label : 'none of these rungs'} for 30 fps.`,
    );

    const shipped = measured.find((result) => result.shipped);
    if (shipped !== undefined) {
      const headroom = 16.67 - shipped.medianGpuMs;
      parts.push(
        headroom > 0
          ? `The shipped configuration has ${headroom.toFixed(2)} ms of headroom inside 60 fps.`
          : `The shipped configuration is ${(-headroom).toFixed(2)} ms OVER the 60 fps budget.`,
      );
    }

    for (const result of skipped) {
      parts.push(`"${result.label}" was NOT measured: ${result.skippedReason}.`);
    }
    return parts.join(' ');
  }

  private now(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }
}

/** Median of a numeric array; -1 when empty. Sorts a copy — never the input. */
function median(values: readonly number[]): number {
  if (values.length === 0) return -1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Thousands-and-millions formatting, shared by the per-rung log line. */
function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(0)}k`;
  return String(Math.round(value));
}